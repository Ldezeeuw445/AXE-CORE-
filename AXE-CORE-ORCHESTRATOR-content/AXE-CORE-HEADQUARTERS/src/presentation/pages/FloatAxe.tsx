/** Always-on floating AXE notch — Mochi-style, flush top of main display. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AxeOverlayNotch } from '@/presentation/components/overlay/AxeOverlayNotch';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { notchMaten, type NotchMaten } from '@/domain/overlay/notchMaten';
import { groeit, notchStand, notchVenster, PIL_VEER_MS, type NotchStand } from '@/domain/overlay/notchStand';

/**
 * De maten komen uit `domain/overlay/notchMaten`, niet uit dit bestand.
 *
 * Hier stond `COLLAPSED_H = 44` met een eigen breedte-formule, en deze pagina
 * is de laatste die aan het woord is: hij overschrijft bij elke start de
 * CSS-variabele én de vensterhoogte. Het venster en de CSS stonden al op 80,
 * maar dit zette hem terug naar 44 — dus de notch bleef te laag en niemand
 * kon zien waarom.
 *
 * `uiScale` is om dezelfde reden weg. Die rekende `44 / 54 = 0,81` en kromp
 * daarmee alles tot onder zijn eigen ontwerp. De CSS is getekend op
 * NOTCH_HOOGTE bij schaal 1, en die 1 is de standaard in de CSS zelf.
 */
function metricsForScreen(screenW: number, screenH: number): NotchMaten {
  return notchMaten(screenW, screenH);
}

const FALLBACK: NotchMaten = metricsForScreen(1920, 1080);

let cached: NotchMaten = FALLBACK;

function applyCssVars(m: NotchMaten) {
  // Alleen de hoogte. `--axe-notch-w` werd hier gezet en door geen enkele
  // regel CSS gelezen, en radius/scale zijn gelijk aan hun eigen standaard.
  document.documentElement.style.setProperty('--axe-notch-h', `${m.inklapH}px`);
  /* De twee breedtes waartussen de schil schuift, beide in px.
     Niet `width: 100%` voor de strook: het venster verandert op hetzelfde
     moment van maat, en een overgang van 190px naar een percentage van een
     container die zelf meegroeit is geen overgang maar een sprong. Twee vaste
     px-waarden interpoleren wel. */
  document.documentElement.style.setProperty('--axe-notch-pil-b', `${m.pilB}px`);
  document.documentElement.style.setProperty('--axe-notch-pil-h', `${m.pilH}px`);
  document.documentElement.style.setProperty('--axe-notch-b', `${m.b}px`);
}

/**
 * Het scherm waar je zit, niet het scherm dat toevallig "primair" heet.
 *
 * Andersom stond de notch op de ene monitor terwijl Luka op de andere werkte,
 * en dan is een altijd-aanwezige balk juist altijd afwezig.
 */
async function huidigeMonitor() {
  const { primaryMonitor, currentMonitor } = await import('@tauri-apps/api/window');
  return (await currentMonitor()) || (await primaryMonitor());
}

async function readMetrics(): Promise<NotchMaten> {
  if (!isTauriRuntime()) {
    const w = typeof window !== 'undefined' ? window.screen.width : 1920;
    const h = typeof window !== 'undefined' ? window.screen.height : 1080;
    cached = metricsForScreen(w, h);
    applyCssVars(cached);
    return cached;
  }
  try {
    const mon = await huidigeMonitor();
    if (!mon) return cached;
    const scale = mon.scaleFactor || 1;
    cached = metricsForScreen(mon.size.width / scale, mon.size.height / scale);
    applyCssVars(cached);
    return cached;
  } catch {
    return cached;
  }
}

/**
 * Zet het venster bovenaan het scherm waar je zit, horizontaal gecentreerd.
 *
 * LET OP — half af, en dat is geen slordigheid maar een grens: de native kant
 * (`dock_notch_frame` in src-tauri/src/lib.rs) kiest zélf het scherm met de
 * oorsprong dichtst bij (0,0), dus het primaire, en klemt de x die hier
 * berekend wordt dáárin vast. Werk je op je tweede scherm, dan landt de notch
 * nog steeds op je eerste. Deze kant is nu goed; die Rust-regel moet mee, en
 * gaat in een eigen commit omdat een Tauri-build hier niet te verifiëren is.
 */
/** Ingeklapt tot handvat: onthouden over herstarts, per Mac. */
const HANDVAT_SLEUTEL = 'axe_notch_handvat';
function leesHandvat(): boolean {
  try { return localStorage.getItem(HANDVAT_SLEUTEL) === '1'; } catch { return false; }
}
function bewaarHandvat(aan: boolean) {
  try { localStorage.setItem(HANDVAT_SLEUTEL, aan ? '1' : '0'); } catch { /* alleen niet onthouden */ }
}
let handvat = leesHandvat();

/** Alleen een open notch (door Luka zelf opengeklikt) mag het toetsenbord
 *  krijgen; dicht nooit. Zie zwevendeVensters.ts (18 nov). */
async function zetFocusbaar(aan: boolean) {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setFocusable(aan);
  } catch { /* oudere build zonder het recht: dan blijft het zoals het was */ }
}

/* De peek-hoogte stond hier als enige maat die niet uit notchMaten kwam; hij
   staat nu bij de stand waar hij bij hoort (domain/overlay/notchStand.ts). */
let peekAan = false;
/** Open: compact (standaard) of groot. AxeOverlayNotch beslist, dit volgt. */
let groot = false;
/** De muis is op de notch. */
let hover = false;
/** Zo lang blijft de strook staan nadat de muis eraf is. Zie `zetHover`. */
const HOVER_UIT_MS = 500;
/** De stand van nu, zodat we weten of de volgende groeit of krimpt. */
let stand: NotchStand = 'pil';

/**
 * Welke vorm de schil moet aannemen, voor de CSS.
 *
 * Staat op `documentElement` en niet op de component, omdat de pil ook de
 * paginaklip (`html[data-axe-notch]`) kleiner maakt: in de pil horen de
 * onderhoeken ronder te zijn dan in de strook, anders ziet een pil van 34px
 * hoog eruit als een afgesneden balk.
 */
function zetStandOpHtml(s: NotchStand) {
  document.documentElement.dataset.axeNotchStand = s;
}

async function dockTop(open: boolean) {
  const naar = notchStand({ handvat, open, groot, peek: peekAan, hover });
  const vorige = stand;
  stand = naar;
  /* Krimpt hij, dan gaat de schil éérst naar binnen en pas daarna het
     venster: anders staat er een frame lang een pil-groot venster met een
     strook-brede schil erin, en dat ziet eruit als knippen. Groeit hij, dan
     precies andersom -- het venster moet al ruim zijn voordat de schil
     uitrekt, anders loopt hij tegen een rand van 190px aan. Zie `groeit()`. */
  const wordtGroter = groeit(vorige, naar);
  if (!wordtGroter) zetStandOpHtml(naar);
  if (!isTauriRuntime()) {
    // In een browser (ontwerpmodus, Playwright) is er geen venster om te
    // verzetten, maar de schil hoort wel de juiste vorm te hebben.
    zetStandOpHtml(naar);
    return;
  }
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const { LogicalSize } = await import('@tauri-apps/api/dpi');
    const { invoke } = await import('@tauri-apps/api/core');
    const m = await readMetrics();
    const w = getCurrentWindow();
    if (!wordtGroter && vorige !== naar) {
      // Wachten tot de schil klaar is met krimpen. Hetzelfde getal als de
      // CSS-overgang; `notchVeerKlopt.test.ts` houdt ze gelijk.
      await new Promise<void>((r) => window.setTimeout(r, PIL_VEER_MS));
    }
    const { b: width, h: height } = notchVenster(naar, m, peekAan);
    const mon = await huidigeMonitor();
    if (!mon) {
      await w.setSize(new LogicalSize(width, height));
      if (wordtGroter) zetStandOpHtml(naar);
      return;
    }
    const scale = mon.scaleFactor || 1;
    const screenW = mon.size.width / scale;
    const screenX = mon.position.x / scale;
    const screenY = mon.position.y / scale;
    const nx = screenX + (screenW - width) / 2;
    /* Vlak tegen de bovenrand, dus óver de menubalk heen.
       Hier stond `screenY + 30`: ruimte vrijlaten voor de menubalk, waardoor
       de notch eronder hing en als een los paneel aanvoelde. Luka op 5 nov:
       hij heeft aan de bovenkant de vorm van iets dat tegen de rand aan zit,
       dus dáár hoort hij ook. Het venster staat al op NSStatusWindowLevel
       (25), het enige niveau waarop dat mag; de native kant moet dan wel de
       hele `frame` nemen in plaats van de `visibleFrame` die onder de
       menubalk begint — zie dock_notch_frame in src-tauri/src/lib.rs. */
    const ny = screenY;
    try {
      /* Geen setAlwaysOnTop hierna. Die zet het venster op niveau 3, en
         daarop klemt macOS de notch onder de menubalk — het niveau 25 dat
         dock_notch_frame zet is al hoger dan "altijd bovenop". Zie de
         notitie onderaan dock_notch_frame_inner in lib.rs. */
      await invoke('dock_notch_frame', { x: nx, y: ny, w: width, h: height });
    } catch {
      await w.setSize(new LogicalSize(width, height));
      const { PhysicalPosition } = await import('@tauri-apps/api/dpi');
      const physW = width * scale;
      await w.setPosition(new PhysicalPosition(
        mon.position.x + (mon.size.width - physW) / 2,
        mon.position.y,
      ));
      await w.setAlwaysOnTop(true);
    }
    /* Pas nu. Het venster is ruim, dus de schil kan ernaartoe schuiven
       zonder tegen zijn eigen rand te lopen. */
    if (wordtGroter) zetStandOpHtml(naar);
  } catch {
    /* Preview-browser of een mislukte invoke: dan is de vorm het enige dat we
       nog goed kunnen zetten. Zonder dit bleef de schil in de pil-vorm staan
       terwijl het venster wél al strook-breed was. */
    zetStandOpHtml(naar);
  }
}


/** Poll Hammerspoon IPC (~/.axe/overlay.cmd) → CustomEvent for AxeOverlayNotch. */
function useOverlayCmdBridge() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let stopped = false;
    const vaultRoot = '/Users/luka/.axe';
    const tick = async () => {
      if (stopped) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const raw = await invoke<string>('read_vault_file', {
          vaultRoot,
          relativePath: 'overlay.cmd',
        }).catch(() => '');
        if (!raw || !raw.trim()) return;
        await invoke('write_vault_file', {
          vaultRoot,
          relativePath: 'overlay.cmd',
          content: '',
        }).catch(() => undefined);
        for (const line of raw.split('\n')) {
          const cmd = line.trim();
          if (!cmd) continue;
          if (cmd === 'collapse') void dockTop(false);
          else if (cmd === 'expand' || cmd === 'chat' || cmd === 'approvals') {
            /* AXE wil iets laten zien: dan komt de strook terug uit het handvat. */
            handvat = false;
            bewaarHandvat(false);
            window.dispatchEvent(new CustomEvent('axe-notch-handvat', { detail: false }));
            void dockTop(true);
          }
          window.dispatchEvent(new CustomEvent('axe-overlay-cmd', { detail: cmd }));
        }
      } catch { /* ignore */ }
    };
    const id = window.setInterval(() => { void tick(); }, 300);
    void tick();
    return () => { stopped = true; window.clearInterval(id); };
  }, []);
}

export default function FloatAxe() {
  useOverlayCmdBridge();
  // De open-stand leeft in AxeOverlayNotch; hier is alleen nodig wat het
  // venster moet worden als hij opnieuw aandokt.
  const openRef = useRef(false);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.axeNotch = '1';
    return () => { delete root.dataset.axeNotch; };
  }, []);

  useEffect(() => {
    const prev = [document.documentElement.style.background, document.body.style.background];
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.documentElement.style.height = '100%';
    document.body.style.height = '100%';
    document.body.style.margin = '0';
    void (async () => {
      await readMetrics();
      // Always start collapsed. Inferring from innerHeight re-opens a stale
      // expanded frame (870×720) and leaves the notch "big in the screen".
      void dockTop(false);
      void zetFocusbaar(false);
    })();
    return () => {
      document.documentElement.style.background = prev[0];
      document.body.style.background = prev[1];
    };
  }, []);

  /**
   * Terug naar het midden zodra hij weer tevoorschijn komt.
   *
   * Eén keer aandokken bij het laden is niet genoeg: het venster blijft
   * bestaan terwijl je het verbergt en weer opent, en een scherm erbij of
   * eraf verandert waar "midden boven" is zonder dat deze pagina herlaadt.
   * Dit zet hem bij elke keer dat hij zichtbaar of actief wordt terug —
   * en dus ook op het scherm waar je dan zit.
   */
  useEffect(() => {
    const opnieuw = () => {
      // Mét de stand van nu: `dockTop(false)` zou een open paneel dichtklappen
      // zodra je het aanklikt, en dan lijkt de notch zichzelf te sluiten.
      if (document.visibilityState === 'hidden') return;
      void dockTop(openRef.current);
    };
    window.addEventListener('focus', opnieuw);
    document.addEventListener('visibilitychange', opnieuw);
    return () => {
      window.removeEventListener('focus', opnieuw);
      document.removeEventListener('visibilitychange', opnieuw);
    };
  }, []);

  /**
   * 'axe-notch:open' vraagt de notch open te gaan op een tab. Twee afzenders:
   * de pet (FloatPet, bij een klik) en de globale goedkeur-toets
   * (useGoedkeurSneltoets, ⌃⌥Y). De notch heeft het gesprek al, dus die gaat
   * open op de gevraagde tab — hetzelfde als de overlay.cmd-codes 'chat' en
   * 'approvals', maar dan over een echt event: het commandobestand werkt
   * alleen op de Mac waar /Users/luka bestaat, en dit werkt overal.
   */
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let un: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<string>('axe-notch:open', (e) => {
        const cmd = e.payload === 'approvals' ? 'approvals' : 'chat';
        handvat = false;
        bewaarHandvat(false);
        window.dispatchEvent(new CustomEvent('axe-notch-handvat', { detail: false }));
        void dockTop(true);
        window.dispatchEvent(new CustomEvent('axe-overlay-cmd', { detail: cmd }));
      }).then((u) => { un = u; }),
    ).catch(() => { /* oudere host zonder events: dan doet de klik niets */ });
    return () => un?.();
  }, []);

  const [alleenHandvat, zetAlleenHandvat] = useState(handvat);
  useEffect(() => {
    const op = (e: Event) => zetAlleenHandvat(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener('axe-notch-handvat', op);
    return () => window.removeEventListener('axe-notch-handvat', op);
  }, []);
  /**
   * Hover: direct uitrekken, met vertraging terugkrimpen.
   *
   * Zonder die vertraging flikkert hij. De notch groeit van 190 naar 900+ px,
   * en bij die sprong kan de cursor net buiten de nieuwe rand vallen of over
   * een kind-element gaan dat even geen hover doorgeeft — dan krimpt hij
   * meteen weer, en dan groeit hij weer. Een halve seconde geduld bij het
   * weggaan is genoeg; bij het aankomen moet het juist níet wachten, anders
   * voelt de notch traag.
   */
  const hoverTimer = useRef<number | null>(null);
  const zetHover = (aan: boolean) => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    if (aan) {
      hover = true;
      if (!openRef.current) void dockTop(false);
      return;
    }
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null;
      hover = false;
      if (!openRef.current) void dockTop(false);
    }, HOVER_UIT_MS);
  };

  const kiesHandvat = (aan: boolean) => {
    handvat = aan;
    bewaarHandvat(aan);
    openRef.current = false;
    zetAlleenHandvat(aan);
    void dockTop(false);
  };

  if (alleenHandvat) {
    return (
      <button
        type="button"
        className="axe-ov__handvat"
        aria-label="Show AXE strip"
        title="AXE"
        onClick={() => kiesHandvat(false)}
      >
        <span aria-hidden="true" />
      </button>
    );
  }

  return (
    <div style={{ padding: 0, background: 'transparent', height: '100vh', boxSizing: 'border-box' }}>
      <AxeOverlayNotch
        onHome={() => { openRef.current = false; void dockTop(false); }}
        onOpenChange={(open) => { openRef.current = open; void dockTop(open); void zetFocusbaar(open); }}
        onGrootteChange={(g) => { groot = g === 'groot'; if (openRef.current) void dockTop(true); }}
        onPeekChange={(aan) => { peekAan = aan; if (!openRef.current) void dockTop(false); }}
        onHoverChange={zetHover}
        onInklappen={() => kiesHandvat(true)}
      />
    </div>
  );
}
