/**
 * De handen van de zijbalk. Geen nieuw systeem: elke functie hier roept iets
 * aan dat al bestond.
 *
 *  - Lokale Tauri-opdrachten van de notch (mac_knop, mac_schakelaars,
 *    mac_geluid, toon_in_finder, open_link, portal_klembord) plus drie kleine
 *    nieuwe lees-/vang-opdrachten (klembord_lees, recente_bestanden,
 *    schermafbeelding).
 *  - De computer-worker via core_tasks (computerRelay.dispatchComputerTask),
 *    dezelfde weg als AXE's [COMPUTER:] — met de tier van de ladder erop.
 *  - Een tab in het hoofdvenster openen via het bestaande axe://open-route
 *    event (installOverlayDeeplink.ts luistert).
 *
 * Bevestigen gebeurt NIET hier maar in de zijbalk zelf, met
 * domain/overlay/zijbalk.moetBevestigen — deze laag voert alleen uit.
 *
 * In ontwerpmodus (alleen `npm run dev` + ?ontwerp=1) geven de lezers
 * voorbeelddata terug, zodat het paneel in de browser te bekijken is.
 */
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { ontwerpModus } from '@/infrastructure/supabase/ontwerpModus';
import { tierFor } from '@/domain/tools/riskTiers';
import { dispatchComputerTask, onlineDevices, type ComputerResult } from '@/infrastructure/gateways/computerRelay';
import { voorkeurMachine } from '@/infrastructure/persistence/voorkeurMachineService';
import { kiesDezeMac } from '@/domain/overlay/zijbalk';
import { openZwevend } from '@/infrastructure/gateways/zwevendeVensters';

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: inv } = await import('@tauri-apps/api/core');
  return inv<T>(cmd, args);
}

export interface Schakelaars { donker: boolean; iconen: boolean; wakker: boolean }
export interface Geluid { volume: number; stil: boolean }

/* ── lezen ───────────────────────────────────────────────────────────── */

export async function leesSchakelaars(): Promise<Schakelaars | null> {
  if (ontwerpModus()) return { donker: true, iconen: false, wakker: true };
  if (!isTauriRuntime()) return null;
  try { return await invoke<Schakelaars>('mac_schakelaars', { woord: null }); } catch { return null; }
}

export async function leesGeluid(): Promise<Geluid | null> {
  if (ontwerpModus()) return { volume: 42, stil: false };
  if (!isTauriRuntime()) return null;
  try { return await invoke<Geluid>('mac_geluid', { volume: null }); } catch { return null; }
}

export async function leesKlembord(): Promise<string | null> {
  if (ontwerpModus()) return null;
  if (!isTauriRuntime()) return null;
  try { return await invoke<string>('klembord_lees'); } catch { return null; }
}

export async function leesRecent(): Promise<string> {
  if (ontwerpModus()) {
    return [
      '/Users/luka/Documents/NorthSea/offerte-december.pdf',
      '/Users/luka/Desktop/AXE-schermafbeelding-1764770000.png',
      '/Users/luka/AXE-CORE-/ECOSYSTEM.md',
      '/Users/luka/Downloads/bankafschrift-nov.csv',
      '/Users/luka/Documents/plan-q1.key',
    ].join('\n');
  }
  if (!isTauriRuntime()) return '';
  try { return await invoke<string>('recente_bestanden'); } catch { return ''; }
}

async function hostnaam(): Promise<string | null> {
  try {
    const p = await invoke<{ hostname?: string | null }>('platform_info');
    return p.hostname ?? null;
  } catch { return null; }
}

/* ── lokaal doen ─────────────────────────────────────────────────────── */

export type LokaleActie = 'mute' | 'scherm-uit' | 'donker' | 'iconen' | 'wakker' | 'schermafbeelding' | 'helder-op' | 'helder-neer';

/**
 * Voert een lokale Mac-actie uit. Voor de schakelaars is "aan of uit" de
 * huidige stand omgedraaid — de zijbalk geeft die stand mee, zodat de knop
 * nooit de verkeerde kant op schakelt als de stand intussen veranderde.
 */
export async function doeLokaal(actie: LokaleActie, stand?: Schakelaars | null): Promise<string> {
  if (ontwerpModus()) return 'Design mode: nothing ran';
  if (!isTauriRuntime()) throw new Error('Only in the desktop app');
  switch (actie) {
    case 'mute':
    case 'scherm-uit':
      await invoke('mac_knop', { actie });
      return actie === 'mute' ? 'Sound toggled' : 'Screen off';
    case 'helder-op':
    case 'helder-neer':
      await invoke('mac_knop', { actie });
      return actie === 'helder-op' ? 'Brighter' : 'Dimmer';
    case 'donker':
      await invoke('mac_schakelaars', { woord: stand?.donker ? 'licht' : 'donker' });
      return stand?.donker ? 'Light mode' : 'Dark mode';
    case 'iconen':
      await invoke('mac_schakelaars', { woord: stand?.iconen ? 'iconen-weg' : 'iconen-terug' });
      return stand?.iconen ? 'Desktop icons hidden' : 'Desktop icons back';
    case 'wakker':
      await invoke('mac_schakelaars', { woord: stand?.wakker ? 'slapen-mag' : 'wakker' });
      return stand?.wakker ? 'May sleep again' : 'Staying awake for 8 h';
    case 'schermafbeelding': {
      const pad = await invoke<string>('schermafbeelding');
      return `Saved: ${pad.split('/').pop()}`;
    }
  }
}

export async function zetVolume(volume: number): Promise<void> {
  if (ontwerpModus() || !isTauriRuntime()) return;
  await invoke('mac_geluid', { volume: Math.max(0, Math.min(100, Math.round(volume))) });
}

export async function kopieer(tekst: string): Promise<void> {
  if (ontwerpModus() || !isTauriRuntime()) return;
  await invoke('portal_klembord', { tekst });
}

export async function toonInFinder(pad: string): Promise<void> {
  if (ontwerpModus() || !isTauriRuntime()) return;
  await invoke('toon_in_finder', { pad });
}

export async function openLink(url: string): Promise<void> {
  if (ontwerpModus() || !isTauriRuntime()) { window.open(url, '_blank', 'noopener'); return; }
  await invoke('open_link', { url });
}

/** Een tab in het hoofdvenster: zelfde event als de notch. */
export async function openRoute(route: string): Promise<void> {
  if (ontwerpModus() || !isTauriRuntime()) { window.location.hash = `#${route}`; return; }
  const { emit } = await import('@tauri-apps/api/event');
  await emit('axe://open-route', route);
}

export async function openVenster(v: 'notes' | 'phone'): Promise<void> {
  if (ontwerpModus() || !isTauriRuntime()) return;
  await openZwevend(v);
}

/* ── notities en geheugen ────────────────────────────────────────────── */

export interface NotitieKort { id: string; titel: string; inhoud: string }

/** Dezelfde notities als het Notities-venster (notitiesService), niets eigens. */
export async function leesNotities(): Promise<NotitieKort[]> {
  if (ontwerpModus()) {
    return [
      { id: 'n1', titel: 'Boodschappen', inhoud: 'Melk, koffie, <b>batterijen</b> voor de muis' },
      { id: 'n2', titel: 'NorthSea — offerte', inhoud: 'Marge op diesel EN590 navragen bij Jan' },
    ];
  }
  try {
    const { laadNotities } = await import('@/infrastructure/persistence/notitiesService');
    return (await laadNotities()).notities.map((n) => ({ id: n.id, titel: n.titel, inhoud: n.inhoud }));
  } catch { return []; }
}

/** Het geheugen doorzoeken zoals de stem dat doet (pgvector, rag_memories). */
export async function zoekGeheugen(q: string): Promise<string[]> {
  if (ontwerpModus()) return [`Luka prefers short answers in Dutch (${q})`, 'NorthSea deals close via trade@ inbox'];
  const { searchRagMemories } = await import('@/infrastructure/persistence/ragMemoryService');
  return (await searchRagMemories(q, 6)).map((m) => m.content);
}

/* ── via de computer-worker ──────────────────────────────────────────── */

/**
 * Een tool van de computer-worker op DEZE Mac. Gooit niet: een mislukking is
 * een eerlijk `{ ok: false, text }` dat de zijbalk toont.
 *
 * Device-scoped tools (app.open, screen.observe, …) draaien in '@device';
 * de rest (terminal.free, files.search) in de AXE Core-werkmap van die Mac,
 * zoals bij [COMPUTER_RUN:].
 */
export async function doeViaWorker(
  tool: string,
  args: Record<string, unknown>,
  deviceScoped: boolean,
): Promise<ComputerResult> {
  if (ontwerpModus()) return { ok: true, text: `Design mode: ${tool} would run here` };
  let online;
  try {
    online = await onlineDevices();
  } catch (e) {
    return { ok: false, text: (e as Error).message };
  }
  if (!online.length) return { ok: false, text: 'No computer-worker is online. Open Device Manager to start it.' };
  const mac = kiesDezeMac(online, await hostnaam(), await voorkeurMachine().catch(() => null));
  if (!mac) return { ok: false, text: `Which Mac? Online: ${online.map((d) => d.label).join(', ')}` };
  return dispatchComputerTask({
    tool,
    tier: tierFor(tool),
    workspace: deviceScoped ? '@device' : 'AXE Core',
    device: mac.id,
    args,
  });
}
