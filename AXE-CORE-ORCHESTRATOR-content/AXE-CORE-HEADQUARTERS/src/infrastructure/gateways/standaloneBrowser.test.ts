/**
 * 4.2 (3 dec): de browser in een los venster. Hier draait geen Tauri, dus de
 * venster-API wordt nagebootst; getest wordt wat AXE eraan vraagt: welk
 * label, welke route, welk scherm, en dat een tweede klik niet een tweede
 * venster opent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gemaakt: Array<{ label: string; opties: Record<string, unknown> }> = [];
const bestaand = new Map<string, { setFocus: () => Promise<void> }>();
const focus = vi.fn(async () => {});
const opslag = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => opslag.get(k) ?? null,
  setItem: (k: string, v: string) => { opslag.set(k, v); },
  clear: () => opslag.clear(),
});

const schermen = [
  { name: 'Rechts', position: { x: 2560, y: 0 }, size: { width: 3840, height: 2160 }, scaleFactor: 2 },
  { name: 'Links', position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 }, scaleFactor: 1 },
];
let hier = schermen[0];

vi.mock('@/infrastructure/config/apiUrl', () => ({ isTauriRuntime: () => true }));
vi.mock('@tauri-apps/api/window', () => ({
  availableMonitors: async () => [...schermen],
  primaryMonitor: async () => schermen[1],
  currentMonitor: async () => hier,
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    static getByLabel = async (label: string) => bestaand.get(label) ?? null;
    constructor(label: string, opties: Record<string, unknown>) {
      gemaakt.push({ label, opties });
      bestaand.set(label, { setFocus: focus });
    }
    once(ev: string, cb: () => void) { if (ev === 'tauri://created') queueMicrotask(cb); }
  },
}));

import { openStandaloneBrowser } from './windowManagerService';

describe('browser in een los venster (4.2)', () => {
  beforeEach(() => { gemaakt.length = 0; bestaand.clear(); focus.mockClear(); localStorage.clear(); hier = schermen[0]; });

  it('opent de gewone /browser-route in een eigen venster met een axe-label', async () => {
    await openStandaloneBrowser();
    expect(gemaakt).toHaveLength(1);
    expect(gemaakt[0].label).toBe('axe-browser');          // valt onder de capability "axe-*"
    expect(gemaakt[0].opties.url).toBe('index.html#/browser');
  });

  it('zonder index: op het scherm waar je zit, niet het meest linkse', async () => {
    hier = schermen[0];                                     // rechts, retina
    await openStandaloneBrowser();
    expect(gemaakt[0].opties).toMatchObject({ x: 1280, y: 0, width: 1440, height: 900 });
  });

  it('een tweede klik haalt het bestaande venster naar voren', async () => {
    await openStandaloneBrowser();
    await openStandaloneBrowser();
    expect(gemaakt).toHaveLength(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('een expliciete index wint', async () => {
    await openStandaloneBrowser(0);                         // links
    expect(gemaakt[0].opties).toMatchObject({ x: 0, y: 0 });
  });
});
