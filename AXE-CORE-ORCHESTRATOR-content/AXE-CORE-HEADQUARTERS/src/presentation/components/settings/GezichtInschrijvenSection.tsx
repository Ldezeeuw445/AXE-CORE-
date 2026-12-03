import type { CSSProperties } from 'react';
import { useEffect, useRef, useState } from 'react';
import { StatusKaart } from '@/presentation/components/settings/StatusKaart';
import { loadSetting, saveSetting } from '@/infrastructure/persistence/userSettingsService';
import {
  duurKlopt,
  GEZICHT_AAN_SLEUTEL,
  GEZICHT_AFSTAND_SLEUTEL,
  GEZICHT_DUUR_SLEUTEL,
  GEZICHT_GELIJKENIS_SLEUTEL,
  GEZICHT_LEVENDHEID_SLEUTEL,
  levendheidVan,
  monsterDeugt,
  MONSTERS,
  type Inschrijving,
  type Levendheid,
} from '@/domain/unlock/gezichtBeleid';
import { gezichtBewaren, gezichtLezen, gezichtWissen } from '@/infrastructure/gateways/ontgrendelen';
import { leesPoging, pogingTekst, type Poging } from '@/domain/unlock/gezichtDagboek';
import { kijk, laadModel, openCamera, sluitCamera } from '@/infrastructure/gateways/gezichtHerkenning';

/**
 * Settings → je gezicht inschrijven, en hoe streng AXE kijkt.
 *
 * ## Waarom er vijf monsters worden opgenomen en niet één
 *
 * Eén embedding is één moment: dat licht, die bril, die hoek. Met één monster
 * moet de drempel omlaag om 's avonds nog te werken, en een lage drempel is
 * precies wat je bij een slot niet wilt. Met vijf mag hij hoog blijven, want
 * het oordeel neemt de beste overeenkomst.
 *
 * Daarom vraagt dit scherm om bewegen tijdens het opnemen. Vijf keer hetzelfde
 * plaatje is geen vijf monsters.
 *
 * ## Waarom slechte monsters geweigerd worden
 *
 * Een wazig of klein gezicht verbreedt waar "Luka" op lijkt -- en dan lijkt
 * iemand anders daar ook op. Een monster dat niet deugt maakt de inschrijving
 * dus niet completer maar zwakker. `monsterDeugt` beslist, niet dit scherm.
 */
/** Label boven de regelaar, niet ernaast: naast elkaar past niet in deze kaart. */
const LABEL: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
  fontSize: 12,
};

export function GezichtInschrijvenSection() {
  const [aan, setAan] = useState(false);
  const [ingeschreven, setIngeschreven] = useState(0);
  const [gelijkenis, setGelijkenis] = useState(50);
  const [afstand, setAfstand] = useState(50);
  const [levendheid, setLevendheid] = useState<Levendheid>('zwaar');
  const [duur, setDuur] = useState(5);
  const [opnemen, setOpnemen] = useState(false);
  const [genomen, setGenomen] = useState(0);
  const [melding, setMelding] = useState<string | null>(null);
  const [laatste, setLaatste] = useState<Poging | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stoppen = useRef(false);

  useEffect(() => {
    let levend = true;
    void (async () => {
      const [a, g, af, lv, d, inschr] = await Promise.all([
        loadSetting(GEZICHT_AAN_SLEUTEL, false),
        loadSetting(GEZICHT_GELIJKENIS_SLEUTEL, 50),
        loadSetting(GEZICHT_AFSTAND_SLEUTEL, 50),
        loadSetting(GEZICHT_LEVENDHEID_SLEUTEL, 'zwaar'),
        loadSetting(GEZICHT_DUUR_SLEUTEL, 5),
        gezichtLezen<Inschrijving>(),
      ]);
      if (!levend) return;
      setAan(a === true);
      setGelijkenis(Number(g) || 50);
      setAfstand(Number(af) || 50);
      setLevendheid(levendheidVan(lv));
      setDuur(duurKlopt(Number(d)));
      setIngeschreven(inschr?.monsters?.length ?? 0);
      setLaatste(leesPoging(typeof localStorage === 'undefined' ? null : localStorage));
    })();
    return () => { levend = false; stoppen.current = true; sluitCamera(); };
  }, []);

  const bewaarGetal = (sleutel: string, zet: (n: number) => void) => (n: number) => {
    zet(n);
    void saveSetting(sleutel, n);
  };

  /** Vijf goede monsters opnemen. Slechte tellen niet mee. */
  const neemOp = async () => {
    setMelding(null);
    setOpnemen(true);
    setGenomen(0);
    stoppen.current = false;
    const monsters: number[][] = [];
    try {
      await laadModel();
      const video = videoRef.current;
      if (!video) throw new Error('Geen videovenster');
      await openCamera(video);
      const einde = Date.now() + 30_000;
      while (!stoppen.current && monsters.length < MONSTERS && Date.now() < einde) {
        const { waarneming } = await kijk(video, null);
        if (waarneming.embedding && monsterDeugt(waarneming.score, waarneming.deelVanBeeld)) {
          monsters.push(waarneming.embedding);
          setGenomen(monsters.length);
          // Even wachten: twee monsters uit opeenvolgende frames zijn
          // hetzelfde moment, en dan heb je er één met extra stappen.
          await new Promise((r) => setTimeout(r, 700));
        } else {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      if (monsters.length < MONSTERS) {
        setMelding(`Only got ${monsters.length} of ${MONSTERS} good shots. Try again with more light, and look straight at the camera.`);
        return;
      }
      const inschrijving: Inschrijving = { monsters, op: Date.now() };
      await gezichtBewaren(inschrijving);
      setIngeschreven(monsters.length);
      setMelding('Enrolled. Your face is stored in the Keychain on this Mac only.');
    } catch (e) {
      setMelding(String(e));
    } finally {
      sluitCamera();
      setOpnemen(false);
    }
  };

  const wis = async () => {
    try {
      await gezichtWissen();
      setIngeschreven(0);
      setMelding('Removed. AXE no longer recognises your face.');
    } catch (e) {
      setMelding(String(e));
    }
  };

  const stand = ingeschreven > 0
    ? (aan ? { toon: 'ok' as const, tekst: 'On' } : { toon: 'muted' as const, tekst: 'Enrolled, off' })
    : { toon: 'muted' as const, tekst: 'Not enrolled' };

  return (
    <StatusKaart
      naam="Face unlock"
      accent="var(--text-secondary)"
      rol="Recognises you with the camera and then types the password you saved above. Runs entirely on this Mac — the camera image never leaves it, and your face is kept in the Keychain, not in any database. Needs a camera, so this does nothing on the Mac mini."
      stand={stand}
      keuze={
        /* `minWidth: 0` is de regel die telt. Een flex-kind krijgt standaard
           `min-width: auto`, en dan mag het breder worden dan zijn ouder in
           plaats van te krimpen -- daardoor liepen de schuiven buiten de
           kaart en stond de keuzelijst half afgesneden (gezien op Luka's
           iMac, 2 dec). `width: 100%` alleen lost dat niet op. */
        <div
          className="axe-agentkaart-schakel"
          style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'stretch', minWidth: 0, maxWidth: '100%' }}
        >
          <label>
            <input
              type="checkbox"
              checked={aan}
              disabled={ingeschreven === 0}
              onChange={() => { const n = !aan; setAan(n); void saveSetting(GEZICHT_AAN_SLEUTEL, n); }}
            />
            {' '}Unlock with my face {aan ? 'on' : 'off'}
          </label>

          {/* Het videovenster staat er altijd maar is alleen tijdens opnemen
              zichtbaar: een <video> dat pas bij het klikken bestaat, is er nog
              niet als openCamera hem nodig heeft. */}
          <video
            ref={videoRef}
            muted
            playsInline
            style={{ width: 240, borderRadius: 8, display: opnemen ? 'block' : 'none', transform: 'scaleX(-1)' }}
          />

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void neemOp()} disabled={opnemen}>
              {opnemen ? `Capturing ${genomen}/${MONSTERS}…` : ingeschreven > 0 ? 'Re-enrol' : 'Enrol my face'}
            </button>
            {opnemen && <button type="button" onClick={() => { stoppen.current = true; }}>Stop</button>}
            {ingeschreven > 0 && !opnemen && <button type="button" onClick={() => void wis()}>Remove my face</button>}
          </div>

          <label style={LABEL}>
            Match confidence — {gelijkenis < 34 ? 'less strict' : gelijkenis > 66 ? 'more strict' : 'default'}
            <input type="range" style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
              min={0} max={100} value={gelijkenis}
              onChange={(e) => bewaarGetal(GEZICHT_GELIJKENIS_SLEUTEL, setGelijkenis)(Number(e.target.value))} />
          </label>

          <label style={LABEL}>
            Detection distance — {afstand < 34 ? 'close' : afstand > 66 ? 'far' : 'default'}
            <input type="range" style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
              min={0} max={100} value={afstand}
              onChange={(e) => bewaarGetal(GEZICHT_AFSTAND_SLEUTEL, setAfstand)(Number(e.target.value))} />
          </label>

          <label style={LABEL}>
            Liveness
            <select style={{ width: '100%', minWidth: 0, maxWidth: '100%' }} value={levendheid} onChange={(e) => {
              const v = levendheidVan(e.target.value);
              setLevendheid(v);
              void saveSetting(GEZICHT_LEVENDHEID_SLEUTEL, v);
            }}>
              <option value="zwaar">Heavy — blink or move your head</option>
              <option value="licht">Light — basic photo check</option>
              <option value="uit">Off — a photo may work</option>
            </select>
          </label>

          <label style={LABEL}>
            Look for me for {duur}s after the screen locks
            <input type="range" style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
              min={2} max={15} value={duur}
              onChange={(e) => bewaarGetal(GEZICHT_DUUR_SLEUTEL, setDuur)(duurKlopt(Number(e.target.value)))} />
          </label>

          {melding && <span style={{ fontSize: 12, opacity: 0.8 }}>{melding}</span>}

          {/* Wat er bij de laatste poging achter het vergrendelde scherm
              gebeurde. Daar kan Luka geen melding zien, dus leest hij het
              hier. Zonder dit was een mislukking alleen "er gebeurde niets",
              en dan ga je drempels verschuiven terwijl de camera misschien
              nul beelden gaf. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 11, opacity: 0.6, minWidth: 0, flex: 1 }}>
              {pogingTekst(laatste)}
            </span>
            <button
              type="button"
              onClick={() => setLaatste(leesPoging(typeof localStorage === 'undefined' ? null : localStorage))}
            >
              Refresh
            </button>
          </div>
        </div>
      }
      stats={[
        { label: 'Enrolled', waarde: ingeschreven > 0 ? `${ingeschreven} shots` : 'No' },
        { label: 'Stored in', waarde: 'Keychain' },
        { label: 'Camera', waarde: opnemen ? 'On' : 'Only when locked' },
      ]}
    />
  );
}
