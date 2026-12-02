/**
 * Ontgrendelen met je gezicht, zodra het scherm op slot gaat.
 *
 * Dit is waar alles samenkomt: de slotmeting (`schermSlot`), het oordeel
 * (`gezichtBeleid`), de camera (`gezichtHerkenning`) en het typen
 * (`ontgrendelen.rs`). Zelf beslist deze hook niets over gezichten -- hij
 * regelt alleen wanneer er gekeken wordt, en hoe lang.
 *
 * ## De vorm van de lus, en waarom
 *
 * Het scherm gaat op slot → camera open → elke paar honderd ms één blik →
 * bij een match één keer ontgrendelen → camera dicht. Gaat het scherm open
 * zonder match (Luka typte zelf), dan ook camera dicht.
 *
 * Er zit een harde klok omheen (`duur`, standaard 5 s, net als bij Glance).
 * Zonder die klok staat de camera aan zolang de Mac op slot staat, en dat is
 * 's nachts acht uur lang -- met het groene lampje aan, en met een model dat
 * elke 300 ms rekent op een machine die verder niets te doen heeft.
 *
 * ## Waarom de camera dichtgaat en niet aanblijft
 *
 * Het groene cameralampje is geen detail. Een lampje dat uren brandt terwijl
 * er niemand is, is precies het soort ding waarvan je 's nachts wakker wordt
 * en denkt dat er iets meekijkt. Hij gaat dus aan bij het vergrendelen, kijkt
 * `duur` seconden, en gaat uit. Komt Luka later terug, dan is er een tweede
 * kans nodig -- die komt van de hover-trigger op de notch (Glance doet dat
 * net zo) of gewoon van zijn wachtwoord.
 */
import { useEffect, useRef, useState } from 'react';
import { loadSetting } from '@/infrastructure/persistence/userSettingsService';
import { opSchermStand } from '@/infrastructure/gateways/schermSlot';
import {
  beoordeelGezicht,
  duurKlopt,
  GEZICHT_AAN_SLEUTEL,
  GEZICHT_AFSTAND_SLEUTEL,
  GEZICHT_DUUR_SLEUTEL,
  GEZICHT_GELIJKENIS_SLEUTEL,
  GEZICHT_LEVENDHEID_SLEUTEL,
  levendheidVan,
  type Inschrijving,
  type Instellingen,
} from '@/domain/unlock/gezichtBeleid';
import {
  magProberen,
  naPoging,
  type OntgrendelStand,
} from '@/domain/unlock/ontgrendelBeleid';
import {
  gezichtLezen,
  ontgrendelNu,
  toegankelijkheidStaat,
  wachtwoordStaat,
} from '@/infrastructure/gateways/ontgrendelen';
import {
  gelijkenisNu,
  kijk,
  laadModel,
  openCamera,
  sluitCamera,
} from '@/infrastructure/gateways/gezichtHerkenning';

/** Tijd tussen twee blikken. Vaker kijken levert niets op: het model is traag genoeg. */
const BLIK_MS = 300;

/** Alleen het hoofdvenster kijkt. Twee vensters = twee camera's = niets werkt. */
function isHoofdvenster(): boolean {
  const w = typeof window === 'undefined' ? undefined : (window as unknown as Record<string, unknown>);
  const meta = (w as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } } | undefined)
    ?.__TAURI_INTERNALS__?.metadata;
  if (!meta) return true;
  return (meta.currentWindow?.label ?? 'main') === 'main';
}

export function useGezichtUnlock() {
  const [aan, setAan] = useState(false);
  const bezig = useRef(false);

  useEffect(() => {
    let levend = true;
    void (async () => {
      const v = await loadSetting(GEZICHT_AAN_SLEUTEL, false);
      if (levend) setAan(v === true);
    })();
    return () => { levend = false; };
  }, []);

  useEffect(() => {
    if (!aan || !isHoofdvenster()) return;
    let gestopt = false;

    const ronde = async () => {
      if (bezig.current) return;
      bezig.current = true;
      let video: HTMLVideoElement | null = null;
      try {
        // Eerst de goedkope controles: heeft het überhaupt zin de camera te
        // openen? Het groene lampje aanzetten om daarna te ontdekken dat er
        // geen wachtwoord staat, is de verkeerde volgorde.
        const stand: OntgrendelStand = {
          opSlot: true,
          wachtwoord: await wachtwoordStaat(),
          toegankelijkheid: await toegankelijkheidStaat(),
          pogingen: 0,
          laatstePoging: 0,
        };
        if (magProberen(stand) !== null) return;

        const inschrijving = await gezichtLezen<Inschrijving>();
        if (!inschrijving) return;

        const instellingen: Instellingen = {
          gelijkenis: Number(await loadSetting(GEZICHT_GELIJKENIS_SLEUTEL, 50)) || 50,
          afstand: Number(await loadSetting(GEZICHT_AFSTAND_SLEUTEL, 50)) || 50,
          levendheid: levendheidVan(await loadSetting(GEZICHT_LEVENDHEID_SLEUTEL, 'zwaar')),
        };
        const duurS = duurKlopt(Number(await loadSetting(GEZICHT_DUUR_SLEUTEL, 5)));

        // Het model vóór de camera: laden duurt even, en je wilt niet dat
        // het groene lampje aangaat terwijl er nog 11 MB ingelezen wordt.
        await laadModel();

        video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        await openCamera(video);

        const einde = Date.now() + duurS * 1000;
        let eersteHoek: { roll: number; yaw: number; pitch: number } | null = null;
        let s = stand;
        while (!gestopt && Date.now() < einde) {
          const { waarneming } = await kijk(video, eersteHoek);
          if (!eersteHoek && waarneming.hoek) eersteHoek = waarneming.hoek;
          const oordeel = beoordeelGezicht(
            waarneming,
            inschrijving,
            instellingen,
            gelijkenisNu,
          );
          if (oordeel.match) {
            if (magProberen(s) === null) {
              try {
                await ontgrendelNu();
                s = naPoging(s, true);
              } catch {
                s = naPoging(s, false);
              }
            }
            break;
          }
          await new Promise((r) => setTimeout(r, BLIK_MS));
        }
      } catch {
        /* geen camera, geen rechten, geen model: dan gebeurt er niets, en
           Luka typt zijn wachtwoord zoals altijd. Geen melding achter een
           vergrendeld scherm -- die ziet hij toch niet. */
      } finally {
        sluitCamera();
        if (video) video.srcObject = null;
        bezig.current = false;
      }
    };

    const los = opSchermStand((schermstand) => {
      if (schermstand === 'op-slot') void ronde();
      else { gestopt = true; sluitCamera(); }
    });

    return () => {
      gestopt = true;
      los();
      sluitCamera();
    };
  }, [aan]);
}
