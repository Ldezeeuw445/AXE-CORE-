/**
 * De camera en het gezichtsmodel.
 *
 * Draait `@vladmandic/human` (MIT) in de webview. Dit bestand doet precies
 * twee dingen: de camera openen, en per beeld een `Waarneming` opleveren. Of
 * die waarneming Luka is, beslist `domain/unlock/gezichtBeleid` -- hier staat
 * geen enkele drempel.
 *
 * ## Waarom de modellen lokaal staan
 *
 * `modelBasePath` wijst naar `/human-models/` in de app zelf, niet naar een
 * CDN. Dit moet werken op het inlogvenster, en daar wil je niet ontdekken dat
 * je wifi nog aan het verbinden is. Het kost ~11 MB in de bundel; dat is de
 * prijs van een slot dat ook werkt als het netwerk weg is.
 *
 * ## Welke modellen aan staan, en welke niet
 *
 * Aan: detector (waar is een gezicht), mesh (de vorm), description (de
 * embedding waarmee vergeleken wordt), antispoof (is dit een scherm of
 * papier) en liveness (beweegt dit als een mens).
 *
 * Uit: iris (2,5 MB voor oogdetail dat we niet gebruiken -- de hoofdbeweging
 * uit `rotation.angle` dekt de "blink or move your head" van de zware stand),
 * emotion, gear, body, hand, object, gesture en segmentation. Die zouden
 * alleen rekentijd en bundelgrootte kosten voor antwoorden waar niemand om
 * vroeg.
 *
 * ## Eén gezicht
 *
 * `maxDetected: 1` levert het best scorende gezicht. Loopt er iemand achter
 * Luka langs, dan wordt dat niet plots de kandidaat -- maar het betekent ook
 * dat dit bestand niet merkt dát er twee zijn. Dat is bewust: Face ID van
 * Apple doet hetzelfde, en weigeren zodra er iemand voorbijloopt maakt een
 * slot dat je uitsluit in plaats van binnenlaat.
 */
import type { Waarneming } from '@/domain/unlock/gezichtBeleid';

type Human = import('@vladmandic/human').Human;
type FaceResult = import('@vladmandic/human').FaceResult;

let mens: Human | null = null;
let laden: Promise<Human> | null = null;
let stroom: MediaStream | null = null;

/** Waar de modellen staan. Zie public/human-models. */
export const MODEL_PAD = '/human-models/';

/**
 * Het model laden. Zwaar en eenmalig, dus achter een gedeelde belofte: twee
 * aanroepen tegelijk laden niet twee keer 11 MB.
 */
export async function laadModel(): Promise<Human> {
  if (mens) return mens;
  if (laden) return laden;
  laden = (async () => {
    const { Human: Ctor } = await import('@vladmandic/human');
    const h = new Ctor({
      modelBasePath: MODEL_PAD,
      cacheSensitivity: 0,
      filter: { enabled: true, equalization: false },
      face: {
        enabled: true,
        detector: { rotation: false, maxDetected: 1, minConfidence: 0.3, return: false },
        mesh: { enabled: true },
        iris: { enabled: false },
        description: { enabled: true },
        emotion: { enabled: false },
        antispoof: { enabled: true },
        liveness: { enabled: true },
      },
      body: { enabled: false },
      hand: { enabled: false },
      object: { enabled: false },
      gesture: { enabled: false },
      segmentation: { enabled: false },
    });
    await h.load();
    await h.warmup();
    mens = h;
    return h;
  })();
  return laden;
}

/**
 * Vergelijkt twee embeddings. De drempel zit in het domein, niet hier.
 *
 * Synchroon, en dat kan: `match.similarity` rékent synchroon, alleen het
 * laden van het model is async. Wie eerst `laadModel()` afwacht, kan hierna
 * zonder belofte vergelijken -- en dat is nodig, want `beoordeelGezicht` is
 * met opzet puur en synchroon. Dat is wat het toetsbaar maakt zonder camera.
 *
 * Hier stond eerst een cache die bij de eerste aanroep 0 teruggaf en hoopte
 * dat de volgende blik het antwoord had. Dat werkte niet en kon niet werken:
 * de sleutel bevatte de embedding van het beeld, en die is elk frame anders,
 * dus de cache raakte vrijwel nooit en de herkenning zou stil nooit matchen.
 *
 * Gooit als het model nog niet geladen is. Dat is beter dan 0 teruggeven:
 * 0 betekent "dit is iemand anders", en dat is een antwoord dat je niet mag
 * verzinnen.
 */
export function gelijkenisNu(a: number[], b: number[]): number {
  if (!mens) throw new Error('gezichtsmodel nog niet geladen');
  return mens.match.similarity(a, b);
}

/**
 * De camera openen en aan een video-element hangen.
 *
 * Expres klein beeld (640x480): het model schaalt toch terug, en een kleiner
 * beeld scheelt merkbaar rekentijd op een machine die verder ook AXE draait.
 */
export async function openCamera(video: HTMLVideoElement): Promise<void> {
  if (stroom) sluitCamera();
  stroom = await navigator.mediaDevices.getUserMedia({
    video: { width: 640, height: 480, facingMode: 'user' },
    audio: false,
  });
  video.srcObject = stroom;
  await video.play();
}

export function sluitCamera(): void {
  stroom?.getTracks().forEach((t) => t.stop());
  stroom = null;
}

function hoekVan(f: FaceResult): { roll: number; yaw: number; pitch: number } | null {
  const a = f.rotation?.angle;
  return a ? { roll: a.roll, yaw: a.yaw, pitch: a.pitch } : null;
}

/**
 * Eén blik door de camera.
 *
 * `eersteHoek` komt van de aanroeper: dat is de hoekstand aan het begin van
 * deze poging, en het verschil ermee is wat "hij bewoog zijn hoofd" betekent.
 * Zou dit bestand die zelf bijhouden, dan zou één lange sessie met kleine
 * bewegingen altijd slagen.
 */
export async function kijk(
  video: HTMLVideoElement,
  eersteHoek: { roll: number; yaw: number; pitch: number } | null,
): Promise<{ waarneming: Waarneming; gezicht: FaceResult | null }> {
  const h = await laadModel();
  const r = await h.detect(video);
  const f = r.face?.[0] ?? null;
  const breedte = video.videoWidth || 640;
  if (!f) {
    return {
      waarneming: {
        embedding: null, score: 0, deelVanBeeld: 0,
        real: null, live: null, hoek: null, eersteHoek,
      },
      gezicht: null,
    };
  }
  return {
    waarneming: {
      embedding: f.embedding ?? null,
      score: f.score ?? 0,
      // box is [x, y, breedte, hoogte] in pixels van het bronbeeld.
      deelVanBeeld: breedte > 0 ? (f.box?.[2] ?? 0) / breedte : 0,
      real: typeof f.real === 'number' ? f.real : null,
      live: typeof f.live === 'number' ? f.live : null,
      hoek: hoekVan(f),
      eersteHoek,
    },
    gezicht: f,
  };
}
