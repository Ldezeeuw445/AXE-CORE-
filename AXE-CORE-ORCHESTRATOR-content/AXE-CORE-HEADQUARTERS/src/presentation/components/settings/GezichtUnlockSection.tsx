import { useCallback, useEffect, useRef, useState } from 'react';
import { StatusKaart } from '@/presentation/components/settings/StatusKaart';
import {
  ontgrendelNu,
  toegankelijkheidStaat,
  wachtwoordBewaren,
  wachtwoordStaat,
  wachtwoordWissen,
} from '@/infrastructure/gateways/ontgrendelen';
import { opSchermStand, schermStand } from '@/infrastructure/gateways/schermSlot';

/**
 * Settings → Unlock: het inlogwachtwoord, en de proef of het werkt.
 *
 * ## Waarom de proef hier het belangrijkste is
 *
 * Face unlock op macOS is niet wat de naam suggereert. Apple geeft geen enkele
 * app je gezicht als sleutel; Glance -- en nu AXE -- bewaart je wachtwoord en
 * typt het in zodra het gezicht klopt. Alles daarboven (camera, model,
 * drempels) is pas iets waard als dat typen het inlogvenster echt opent.
 *
 * Of dat lukt hangt af van macOS-versie, Accessibility en of het inlogvenster
 * de toetsaanslagen aanneemt, en dat is niet te weten zonder het te doen.
 * Daarom staat de proef er vóór de camera er is: mislukt dit, dan is al het
 * gezichtswerk weggegooid, en dat wil je weten op dag één.
 *
 * De proef wacht tot Luka zélf het scherm op slot zet. Een knop die direct
 * ontgrendelt kan niet bestaan -- er is dan niets vergrendeld -- en de
 * Rust-kant weigert dat ook.
 */

type Proef = 'uit' | 'wachten' | 'gelukt' | 'mislukt';

/** Zo lang wacht de proef op een vergrendeling voor hij opgeeft. */
const PROEF_VENSTER_MS = 60_000;

export function GezichtUnlockSection() {
  const [toegang, setToegang] = useState(false);
  const [heeftWw, setHeeftWw] = useState(false);
  const [invoer, setInvoer] = useState('');
  const [bezig, setBezig] = useState(false);
  const [melding, setMelding] = useState<string | null>(null);
  const [proef, setProef] = useState<Proef>('uit');
  const opruimen = useRef<(() => void) | null>(null);

  /**
   * De stand ophalen.
   *
   * `levend` is niet voor de netheid: deze sectie kan dichtklappen terwijl de
   * twee Tauri-aanroepen nog lopen, en dan zou React op een verdwenen
   * component schrijven.
   *
   * Het laden staat inline in het effect en niet in een `useCallback`
   * erbuiten. `react-hooks/set-state-in-effect` volgt een losse functie wél
   * naar binnen maar ziet de `await` ertussen niet, en meldt dan een
   * synchrone setState die er niet is. Inline is het voor de regel -- en voor
   * wie het leest -- zichtbaar dat de twee aanroepen eerst afgewacht worden.
   */
  const ververs = useCallback(async () => {
    const t = await toegankelijkheidStaat();
    const w = await wachtwoordStaat();
    setToegang(t);
    setHeeftWw(w);
  }, []);

  useEffect(() => {
    let levend = true;
    void (async () => {
      const t = await toegankelijkheidStaat();
      const w = await wachtwoordStaat();
      if (!levend) return;
      setToegang(t);
      setHeeftWw(w);
    })();
    return () => { levend = false; };
  }, []);
  useEffect(() => () => opruimen.current?.(), []);

  const bewaar = async () => {
    if (!invoer) return;
    setBezig(true);
    setMelding(null);
    try {
      await wachtwoordBewaren(invoer);
      setInvoer('');
      setMelding('Saved to your Keychain.');
      await ververs();
    } catch (e) {
      setMelding(String(e));
    } finally {
      setBezig(false);
    }
  };

  const wis = async () => {
    setBezig(true);
    setMelding(null);
    try {
      await wachtwoordWissen();
      setMelding('Removed. AXE can no longer unlock this Mac.');
      await ververs();
    } catch (e) {
      setMelding(String(e));
    } finally {
      setBezig(false);
    }
  };

  /**
   * Wacht tot het scherm op slot gaat en probeer dan één keer.
   *
   * Eén keer, met opzet: mislukt het, dan hoort Luka dat te zien en niet een
   * reeks mislukte inlogpogingen te krijgen die macOS gaat vertragen.
   */
  const start = () => {
    opruimen.current?.();
    setMelding('Lock your screen now (Ctrl+Cmd+Q). AXE tries once.');
    setProef('wachten');
    const stop = window.setTimeout(() => {
      opruimen.current?.();
      setProef('uit');
      setMelding('Nothing happened within a minute — stopped waiting.');
    }, PROEF_VENSTER_MS);
    const los = opSchermStand((stand) => {
      if (stand !== 'op-slot') return;
      opruimen.current?.();
      void ontgrendelNu()
        .then(() => { setProef('gelukt'); setMelding('AXE typed your password. Did your Mac unlock?'); })
        .catch((e) => { setProef('mislukt'); setMelding(String(e)); });
    });
    opruimen.current = () => {
      window.clearTimeout(stop);
      los();
      opruimen.current = null;
    };
    // Al op slot op het moment van klikken kan niet (je klikte net), maar als
    // de stand dat tóch zegt is wachten zinloos.
    if (schermStand() === 'op-slot') {
      opruimen.current?.();
      void ontgrendelNu()
        .then(() => { setProef('gelukt'); setMelding('AXE typed your password.'); })
        .catch((e) => { setProef('mislukt'); setMelding(String(e)); });
    }
  };

  const stand = !toegang
    ? { toon: 'bad' as const, tekst: 'No permission' }
    : heeftWw
      ? { toon: 'ok' as const, tekst: 'Ready' }
      : { toon: 'muted' as const, tekst: 'No password' };

  return (
    <StatusKaart
      naam="Unlock this Mac"
      accent="var(--text-secondary)"
      rol="macOS gives no app your face as a key — Touch ID and Apple Watch are the only official ways. What this does instead is keep your login password in the Keychain and type it for you. AXE only ever types it while the screen is actually locked, so it can never land in a document or a terminal. Remove it here and AXE can no longer unlock anything."
      stand={stand}
      keuze={
        <div className="axe-agentkaart-schakel" style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'stretch' }}>
          {!heeftWw && (
            <input
              type="password"
              value={invoer}
              placeholder="Your macOS login password"
              autoComplete="off"
              onChange={(e) => setInvoer(e.target.value)}
              disabled={bezig}
            />
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!heeftWw && <button type="button" onClick={() => void bewaar()} disabled={bezig || !invoer}>Save to Keychain</button>}
            {heeftWw && <button type="button" onClick={() => void wis()} disabled={bezig}>Remove password</button>}
            <button type="button" onClick={start} disabled={bezig || !heeftWw || !toegang || proef === 'wachten'}>
              {proef === 'wachten' ? 'Waiting for lock…' : 'Test unlock'}
            </button>
            <button type="button" onClick={() => void ververs()} disabled={bezig}>Re-check permission</button>
          </div>
          {melding && <span style={{ fontSize: 12, opacity: 0.8 }}>{melding}</span>}
        </div>
      }
      stats={[
        { label: 'Password', waarde: heeftWw ? 'In Keychain' : 'Not set' },
        { label: 'Accessibility', waarde: toegang ? 'Granted' : 'Needed' },
        { label: 'Types only', waarde: 'When locked' },
      ]}
    />
  );
}
