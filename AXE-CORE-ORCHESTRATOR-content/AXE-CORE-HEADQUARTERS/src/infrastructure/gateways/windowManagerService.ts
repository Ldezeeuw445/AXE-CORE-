/**
 * Multi-monitor window management — Tauri only. Lets AXE (or the user) open
 * any app route in its own OS window, positioned on a specific connected
 * display. A plain web page can never enumerate monitors or place a window
 * on one (browser sandboxing); Tauri's window/monitor API can, so this
 * module only does anything inside a packaged/dev Tauri shell.
 *
 * See NEXT_LEVEL_PLAN.md section 7 for the design this implements.
 */
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { routeVanPagina } from '@/domain/navRegistry';

export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  isPrimary: boolean;
}

const LAYOUT_KEY = 'axe_window_layout_v1';

interface SavedLayoutEntry { page: string; monitorIndex: number }

function loadLayout(): SavedLayoutEntry[] {
  try { return JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '[]'); } catch { return []; }
}

function saveLayoutEntry(page: string, monitorIndex: number): void {
  const layout = loadLayout().filter(e => e.page !== page);
  layout.push({ page, monitorIndex });
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
}

export function multiMonitorAvailable(): boolean {
  return isTauriRuntime();
}

/** Lists every connected display, in a stable left-to-right order (by x
 *  position) so "second screen" means the same thing call to call. */
export async function listMonitors(): Promise<MonitorInfo[]> {
  if (!isTauriRuntime()) return [];
  const { availableMonitors, primaryMonitor } = await import('@tauri-apps/api/window');
  const [monitors, primary] = await Promise.all([availableMonitors(), primaryMonitor()]);
  return monitors
    .map(m => ({ m, x: m.position.x }))
    .sort((a, b) => a.x - b.x)
    .map(({ m }, i) => ({
      index: i,
      name: m.name ?? `Display ${i + 1}`,
      width: m.size.width,
      height: m.size.height,
      isPrimary: primary != null && m.position.x === primary.position.x && m.position.y === primary.position.y,
    }));
}

/**
 * De index (zoals listMonitors ze nummert) van het scherm waar je zit.
 *
 * `openPageOnMonitor` wil een index, en wie die niet weet vult 0 in — het
 * meest linkse scherm. Dat is dezelfde fout als de notch die altijd op het
 * primaire scherm opende: je drukt op "open groot" en het venster verschijnt
 * op een monitor waar je niet naar kijkt. Bij twijfel 0, want een venster op
 * het verkeerde scherm is nog altijd beter dan geen venster.
 */
export async function huidigeMonitorIndex(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  try {
    const { availableMonitors, currentMonitor } = await import('@tauri-apps/api/window');
    const hier = await currentMonitor();
    if (!hier) return 0;
    const gesorteerd = (await availableMonitors()).sort((a, b) => a.position.x - b.position.x);
    const i = gesorteerd.findIndex(
      (m) => m.position.x === hier.position.x && m.position.y === hier.position.y,
    );
    return i < 0 ? 0 : i;
  } catch {
    return 0;
  }
}

/** Known app routes AXE is allowed to open in a new window — mirrors the
 *  <Route path="..."> list in src/app/App.tsx. Keeping an explicit allowlist
 *  (rather than accepting any string) means a malformed/hallucinated page
 *  name fails loudly instead of opening a blank or wrong window. */
export const OPENABLE_PAGES = [
  'home', 'ai-core', 'apps', 'agents', 'tasks', 'brief', 'calendar', 'memory', 'obsidian', 'knowledge',
  // 'command' stond hier en is weg: die route bestaat niet meer, dus
  // openPageOnMonitor('command') opende een VENSTER op een lege pagina --
  // erger dan niets, want het ziet eruit alsof het werkte.
  'trading', 'trading-intel', 'finance', 'mcp', 'infrastructure', 'terminal', 'settings',
  'table-editor', 'cron-manager', 'control-plane', 'maps-3d', 'crewai', 'developer',
  'code-editor', 'eve', 'browser', 'browser-desktop', 'organization',
] as const;
export type OpenablePage = typeof OPENABLE_PAGES[number];

/** Opens (or refocuses, if already open) `page` in its own OS window on the
 *  given monitor index (from listMonitors()). Remembers the choice so the
 *  next app launch can restore it (see restoreWindowLayout()). */
export async function openPageOnMonitor(page: string, monitorIndex: number): Promise<{ monitor: MonitorInfo }> {
  if (!isTauriRuntime()) throw new Error('Multi-window is only available in the AXE CORE desktop app, not the web version.');
  if (!(OPENABLE_PAGES as readonly string[]).includes(page)) {
    throw new Error(`Unknown page "${page}". Valid pages: ${OPENABLE_PAGES.join(', ')}`);
  }
  const monitors = await listMonitors();
  const monitor = monitors[monitorIndex];
  if (!monitor) throw new Error(`No monitor at index ${monitorIndex}. ${monitors.length} connected (0-${monitors.length - 1}).`);

  const { availableMonitors } = await import('@tauri-apps/api/window');
  const rawMonitors = await availableMonitors();
  const rawSorted = rawMonitors.map(m => m).sort((a, b) => a.position.x - b.position.x);
  const raw = rawSorted[monitorIndex];
  const scale = raw.scaleFactor;

  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const label = `axe-${page}`;
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus();
    saveLayoutEntry(page, monitorIndex);
    return { monitor };
  }

  // HashRouter (see src/app/main.tsx) — routes live at #/page, not /page.
  // De afbeelding pagina -> route staat in domain/navRegistry (routeVanPagina),
  // zodat een knop die buiten Tauri naar diezelfde pagina navigeert niet zijn
  // eigen kopie van die regel hoeft te maken.
  const win = new WebviewWindow(label, {
    url: `index.html#${routeVanPagina(page)}`,
    title: `AXE CORE — ${page}`,
    x: raw.position.x / scale,
    y: raw.position.y / scale,
    width: Math.min(1440, raw.size.width / scale),
    height: Math.min(900, raw.size.height / scale),
    theme: 'dark',
  });
  await new Promise<void>((resolve, reject) => {
    win.once('tauri://created', () => resolve());
    win.once('tauri://error', (e) => reject(new Error(String(e.payload))));
  });
  saveLayoutEntry(page, monitorIndex);
  return { monitor };
}

/** Reopens every window from the last saved layout — call once on app
 *  startup (main window only, guarded by isTauriRuntime internally). */
export async function restoreWindowLayout(): Promise<void> {
  if (!isTauriRuntime()) return;
  const layout = loadLayout();
  for (const entry of layout) {
    try { await openPageOnMonitor(entry.page, entry.monitorIndex); } catch { /* stale monitor index — skip */ }
  }
}

/** Open the AXE Browser in its own OS window — Arc-style standalone desktop browser.
 *  Uses the `browser-desktop` route which renders without AppShell chrome. */
export async function openPersonalComputerUse(): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(`${window.location.origin}${window.location.pathname}#/computer-use-overlay`, '_blank', 'width=780,height=360');
    return;
  }
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const label = 'axe-personal-computer';
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.show();
    await existing.setFocus();
  } else {
    const win = new WebviewWindow(label, {
      url: 'index.html#/computer-use-overlay',
      title: 'AXE Personal Computer Use',
      width: 780,
      height: 360,
      minWidth: 620,
      minHeight: 220,
      decorations: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: true,
      center: true,
      /* Een doorzichtig venster met afgeronde hoeken in CSS krijgt van het
         OS alsnog een rechthoekige schaduw. Die tekent een donkere omtrek
         rondom het paneel, los van de inhoud — precies wat Luka op 5 nov op
         Computer Use zag. Dezelfde bug stond eerder in de notch; zie de
         notitie bij `shadow` in zwevendeVensters.ts. */
      shadow: false,
    });
    await new Promise<void>((resolve, reject) => {
      win.once('tauri://created', () => resolve());
      win.once('tauri://error', e => reject(new Error(String(e.payload))));
    });
  }
  // By label, not getCurrentWindow().label === 'main': this always runs from
  // the main window's own UI (AppShell's corner button, ComputerUse.tsx), so
  // both should be equivalent — but a check keyed to that exact identity is
  // one silent label drift away from never minimizing anything, with no error
  // to say why. Going by label makes the intent ("hide the main window,
  // whichever object represents it") unambiguous either way.
  const main = await WebviewWindow.getByLabel('main');
  if (main) await main.minimize();
}

export async function restoreMainWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const main = await WebviewWindow.getByLabel('main');
  if (!main) return;
  await main.unminimize();
  await main.show();
  await main.setFocus();
}

/** Close the current auxiliary window through Tauri itself.
 * window.close() is only a browser hint and is unreliable for WebviewWindow. */
export async function closeCurrentAuxWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().close();
}

export async function openStandaloneNorthsea(monitorIndex = 0): Promise<void> {
  // Use the exact same AppShell route as the main app. The previous
  // /northsea-desktop route maintained its own shell/chrome and drifted from
  // dark/light/glass settings. One route, one shell.
  await openPageOnMonitor('maps-3d', monitorIndex);
}

export async function openStandaloneBrowser(monitorIndex?: number): Promise<void> {
  // Standalone means a separate Tauri window, not a separate visual system.
  // Opening the normal /browser route gives it the same AXE shell, glass
  // material, dark/light mode, composer and radial navigation as everywhere else.
  // 4.2 (3 dec): zonder index op het scherm waar je zit, niet altijd het
  // meest linkse -- de fout die huidigeMonitorIndex() hierboven beschrijft.
  await openPageOnMonitor('browser', monitorIndex ?? await huidigeMonitorIndex());
}

