/**
 * Notities en telefoon als eigen vensters boven het hele bureaublad (Tauri).
 *
 * Een ding in de DOM van het hoofdvenster blijft in dat venster: je kunt het niet buiten de app slepen
 * en het ligt in de weg zodra je iets anders doet. Een eigen, randloos venster dat altijd bovenaan blijft
 * en op elke Space en elk scherm zichtbaar is, kan dat wel -- hetzelfde als het Computer Use-venster
 * (windowManagerService.openPersonalComputerUse). Slepen en vergroten doet de OS-vensterbeheerder
 * (startDragging / startResizeDragging), dus het gedraagt zich als elk ander venster op de Mac.
 *
 * Plek en maat worden onthouden (localStorage is gedeeld tussen de vensters van dezelfde app) en bij het
 * volgende openen teruggezet -- ook op het tweede scherm.
 */
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { HANDVAT_BREEDTE, HANDVAT_HOOGTE, NOTCH_HOOGTE, NOTCH_MIN_BREEDTE, notchMaten } from '@/domain/overlay/notchMaten';
import { PET_VENSTER_B, PET_VENSTER_H, bewaarPetAan, petPlek } from '@/domain/overlay/petVenster';
import { PANEEL_H_MAX, PANEEL_STRIP_B } from '@/domain/overlay/randPaneel';

export type ZwevendType = 'notes' | 'phone' | 'axe' | 'pet' | 'paneel';

interface Ontwerp { label: string; route: string; titel: string; b: number; h: number; minB: number; minH: number }

export const ZWEVENDE_VENSTERS: Record<ZwevendType, Ontwerp> = {
  notes: { label: 'axe-float-notes', route: '/float/notes', titel: 'AXE Notes', b: 780, h: 540, minB: 360, minH: 300 },
  phone: { label: 'axe-float-phone', route: '/float/phone', titel: 'AXE Phone', b: 420, h: 860, minB: 300, minH: 560 },
  /* Luka okt 2026: always-on AXE notch — lightweight, buiten de shell-flow; aparte
     apps/axe-overlay voor login-launch. Start collapsed (notch), expand in-UI. */
  // Hoogte en breedte komen uit domain/overlay/notchMaten — hetzelfde getal
  // dat de CSS en FloatAxe gebruiken. Stond hier eerst los op 44 en 40: het
  // venster was bijna half zo hoog als wat erin moet, dus de icoontjes werden
  // tegen de onderrand geknipt. Dat ziet eruit als een ontwerpkeuze en is het
  // niet. `notchHoogteKlopt.test.ts` houdt alle plekken gelijk.
  axe: {
    label: 'axe-float-axe',
    route: '/float/axe',
    titel: 'AXE',
    b: notchMaten(1920, 1080).b,
    h: NOTCH_HOOGTE,
    minB: NOTCH_MIN_BREEDTE,
    minH: NOTCH_HOOGTE,
  },
  /* De desktop-pet (Luka, 1 dec 2026): het AXE-driehoekje los op het
     bureaublad. Maat komt uit domain/overlay/petVenster, niet hier los —
     de pagina tekent op diezelfde maat. */
  pet: {
    label: 'axe-float-pet',
    route: '/float/pet',
    titel: 'AXE Pet',
    b: PET_VENSTER_B,
    h: PET_VENSTER_H,
    minB: PET_VENSTER_B,
    minH: PET_VENSTER_H,
  },
  /* Het rand-paneel (2 dec): een strook aan de rechterrand die bij hover
     uitklapt — Claude live, git-stand van zijn projectmap, en een veld om
     AXE bij te sturen. De pagina (FloatPaneel) beheert zelf breedte en plek. */
  paneel: {
    label: 'axe-float-paneel',
    route: '/float/paneel',
    titel: 'AXE Panel',
    b: PANEEL_STRIP_B,
    h: PANEEL_H_MAX,
    minB: PANEEL_STRIP_B,
    minH: 200,
  },
};

export interface Frame { x: number; y: number; b: number; h: number }
const sleutel = (t: ZwevendType) => `axe_float_frame_${t}`;

function leesFrame(t: ZwevendType): Frame | null {
  try {
    const f = JSON.parse(localStorage.getItem(sleutel(t)) ?? 'null') as Frame | null;
    return f && [f.x, f.y, f.b, f.h].every(Number.isFinite) && f.b > 100 && f.h > 40 ? f : null;
  } catch { return null; }
}
export function bewaarFrame(t: ZwevendType, f: Frame): void {
  try { localStorage.setItem(sleutel(t), JSON.stringify(f)); } catch { /* alleen niet onthouden */ }
}

/** Past een bewaarde plek nog op een aangesloten scherm? Anders begint hij in het midden (scherm weg of kleiner). */
export function frameOpSchermen(f: Frame, schermen: ReadonlyArray<{ x: number; y: number; b: number; h: number }>): boolean {
  return schermen.some(s => f.x + 60 < s.x + s.b && f.x + f.b - 60 > s.x && f.y + 20 < s.y + s.h && f.y + 40 > s.y);
}

/** Open het venster, of haal het naar voren als het er al is. */
export async function openZwevend(type: ZwevendType): Promise<void> {
  const o = ZWEVENDE_VENSTERS[type];
  if (!isTauriRuntime()) {
    window.open(`${window.location.origin}${window.location.pathname}#${o.route}`, '_blank', `width=${o.b},height=${o.h}`);
    return;
  }
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const bestaand = await WebviewWindow.getByLabel(o.label);
  if (bestaand) {
    await bestaand.show();
    /* Niet voor de notch en de pet. Die komen ook vanzelf op
       (useNotchBijMinimaliseren, usePetBijStart), en setFocus is in tao
       `activateIgnoringOtherApps` — dan springt je toetsenbord weg uit wat
       je op je andere scherm aan het typen was. Klik je erin, dan krijgen ze
       de aandacht vanzelf. */
    if (type !== 'axe' && type !== 'pet') await bestaand.setFocus();
    return;
  }
  const opgeslagen = leesFrame(type);
  let plek: { x?: number; y?: number; center?: boolean } = { center: true };
  if (opgeslagen) {
    try {
      const { availableMonitors } = await import('@tauri-apps/api/window');
      const monitors = await availableMonitors();
      const schermen = monitors.map(m => ({ x: m.position.x / m.scaleFactor, y: m.position.y / m.scaleFactor, b: m.size.width / m.scaleFactor, h: m.size.height / m.scaleFactor }));
      if (schermen.length === 0 || frameOpSchermen(opgeslagen, schermen)) plek = { x: opgeslagen.x, y: opgeslagen.y };
    } catch { plek = { x: opgeslagen.x, y: opgeslagen.y }; }
  }
  // Mochi notch: always flush top-center on the primary display (ignore saved y=72 frames).
  let axeW = o.b;
  let axeH = o.h;
  if (type === 'axe') {
    try {
      const { primaryMonitor, currentMonitor } = await import('@tauri-apps/api/window');
      // Het scherm waar je zit, niet het scherm dat toevallig "primair" heet.
      // Andersom stond de notch op de ene monitor terwijl Luka op de andere
      // werkte, en dan is een altijd-aanwezige balk juist altijd afwezig.
      // primaryMonitor blijft de terugval voor als het actieve scherm niet
      // te bepalen is.
      const mon = (await currentMonitor()) || (await primaryMonitor());
      if (mon) {
        const scale = mon.scaleFactor || 1;
        const screenW = mon.size.width / scale;
        const screenH = mon.size.height / scale;
        const screenX = mon.position.x / scale;
        const screenY = mon.position.y / scale;
        const maten = notchMaten(screenW, screenH);
        axeW = maten.b;
        axeH = maten.inklapH;
        plek = { x: screenX + (screenW - axeW) / 2, y: screenY };
      }
    } catch { /* fall through */ }
  }
  /* De pet hoort de eerste keer rechtsonder, boven het Dock — niet in het
     midden van het scherm waar je net iets aan het lezen was. Daarna wint de
     bewaarde plek (hierboven al verwerkt in `plek`). */
  if (type === 'pet' && !opgeslagen) {
    try {
      const { primaryMonitor, currentMonitor } = await import('@tauri-apps/api/window');
      const mon = (await currentMonitor()) || (await primaryMonitor());
      if (mon) {
        const scale = mon.scaleFactor || 1;
        plek = petPlek({
          x: mon.position.x / scale,
          y: mon.position.y / scale,
          b: mon.size.width / scale,
          h: mon.size.height / scale,
        });
      }
    } catch { /* blijft gecentreerd */ }
  }
  /* Het paneel hoort rechts, verticaal gecentreerd (2 dec) — een bewaarde
     plek niet: de strip is maar 46 px breed en leesFrame zou hem weggooien,
     en een rand-paneel dat midden op het scherm opent is geen rand-paneel. */
  let paneelH = o.h;
  if (type === 'paneel') {
    try {
      const { primaryMonitor, currentMonitor } = await import('@tauri-apps/api/window');
      const mon = (await currentMonitor()) || (await primaryMonitor());
      if (mon) {
        const scale = mon.scaleFactor || 1;
        const schermB = mon.size.width / scale;
        const schermH = mon.size.height / scale;
        paneelH = Math.min(PANEEL_H_MAX, Math.round(schermH * 0.6));
        plek = {
          x: mon.position.x / scale + schermB - PANEEL_STRIP_B,
          y: mon.position.y / scale + (schermH - paneelH) / 2,
        };
      }
    } catch { /* blijft gecentreerd */ }
  }
  /* De pet deelt met de notch: nooit zelf toetsenbordfocus, vaste maat, geen
     rechthoekige OS-schaduw om een transparante vorm. De tests op die regels
     pinnen de `type !== 'axe'`-uitdrukkingen hieronder letterlijk — daarom
     staan ze er als `&& type !== 'pet'` bij, in plaats van samengevoegd in
     een hulpvariabele die de tests dan niet meer herkennen. */
  const win = new WebviewWindow(o.label, {
    url: `index.html#${o.route}`,
    title: o.titel,
    width: type === 'axe' ? axeW : type === 'paneel' ? PANEEL_STRIP_B : (opgeslagen?.b ?? o.b),
    height: type === 'axe' ? axeH : type === 'paneel' ? paneelH : (opgeslagen?.h ?? o.h),
    /* De notch mag kleiner dan zijn strook: ingeklapt is hij een handvat van
       180x16, en met de strook-minimum (900x80) zou macOS dat weigeren. */
    minWidth: type === 'axe' ? HANDVAT_BREEDTE : o.minB,
    minHeight: type === 'axe' ? HANDVAT_HOOGTE : o.minH,
    decorations: false,
    transparent: true,
    /* De notch niet: tao zet "altijd bovenop" asynchroon op niveau 3, en als
       dat ná dock_notch_frame landt (niveau 25) klemt macOS hem weer onder de
       menubalk. Het dokken zet zelf het juiste niveau. */
    alwaysOnTop: type !== 'axe',
    /* Verschijnen zonder het toetsenbord over te nemen. */
    focus: type !== 'axe' && type !== 'pet',
    /* 18 nov (Mac mini, focus.log: elke ~10 s 'focus axe-float-axe', ook na de
       wekwoord-fix): de notch mag de toetsenbordfocus NOOIT vanzelf krijgen.
       Niet-focusable = macOS maakt hem nooit 'key'; klikken werkt gewoon.
       Pas als Luka de notch zelf openklikt om te typen, zet FloatAxe dit aan.
       Hetzelfde geldt voor de pet: aanklikken mag, typen hoeft nooit. */
    focusable: type !== 'axe' && type !== 'pet',
    visibleOnAllWorkspaces: true,
    resizable: type !== 'axe' && type !== 'pet',
    /* Notch: OS-schaduw op een transparent rechthoek + CSS-radius = donkere
       diagonale streepjes in de onderste hoeken (Luka 5 nov). */
    shadow: type !== 'axe' && type !== 'pet',
    theme: 'dark',
    ...plek,
  });
  await new Promise<void>((resolve, reject) => {
    win.once('tauri://created', () => resolve());
    win.once('tauri://error', e => reject(new Error(String(e.payload))));
  });
}

async function zwevendOpen(type: ZwevendType): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  return (await WebviewWindow.getByLabel(ZWEVENDE_VENSTERS[type].label)) !== null;
}

/** Sluit het venster als het er is; doet niets als het er niet is. */
export async function sluitZwevend(type: ZwevendType): Promise<void> {
  if (!(await zwevendOpen(type))) return;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  await (await WebviewWindow.getByLabel(ZWEVENDE_VENSTERS[type].label))?.close();
}

/** Open als hij dicht is, sluit als hij open is (voor de knop in het radiaal dok). */
export async function wisselZwevend(type: ZwevendType): Promise<void> {
  if (await zwevendOpen(type)) {
    await sluitZwevend(type);
  } else {
    await openZwevend(type);
  }
}

/** Pet aan/uit, mét geheugen: stond hij aan bij het afsluiten, dan komt hij
 *  bij de volgende start vanzelf terug (usePetBijStart). Sluiten via de knop
 *  én via het venster zelf (FloatPet vangt onCloseRequested) zetten dezelfde
 *  vlag uit, dus de twee lopen nooit uit elkaar. */
export async function wisselPet(): Promise<void> {
  const wasOpen = await zwevendOpen('pet');
  await wisselZwevend('pet');
  bewaarPetAan(!wasOpen);
}
