/**
 * Bureaubladwidgets: welke er zijn, waar hun data vandaan komt, en de kleine
 * rekenregels die ze delen.
 *
 * De lijst hier en CATALOGUS in src-tauri/src/widgets.rs horen dezelfde ids te
 * hebben; de test naast dit bestand leest het Rust-bestand en controleert dat.
 * Rust houdt de maten (een venster moet weten hoe groot het is vóór de pagina
 * laadt), dit bestand de betekenis.
 *
 * `bron` is geen marketingtekst: het is de echte aanroep. Staat er een widget
 * zonder bron in `ZONDER_BRON`, dan is dat omdat er vandaag niets is om te
 * lezen -- en dan bouwen we hem niet met verzonnen cijfers.
 */

export type WidgetApp = 'AXE Core' | 'AXE Companion' | 'AXON Memory';

export interface WidgetDef {
  id: string;
  app: WidgetApp;
  titel: string;
  wat: string;
  bron: string;
}

export const WIDGETS: readonly WidgetDef[] = [
  { id: 'status', app: 'AXE Core', titel: 'System', wat: 'Mac mini, iMac, VPS and MT5 bridge: CPU, memory, disk; and every service light.', bron: 'VPS GET /lockscreen/snapshot' },
  { id: 'aandacht', app: 'AXE Core', titel: 'Needs you', wat: 'Open approvals, failed planner tasks and the newest alerts, most urgent first.', bron: 'VPS GET /lockscreen/snapshot (attention)' },
  { id: 'abonnementen', app: 'AXE Core', titel: 'Subscriptions', wat: 'Per Claude / Codex account: session and week used, as the provider measures it.', bron: 'Agent host GET /claude/subscriptions/usage' },
  { id: 'trading', app: 'AXE Companion', titel: 'Trading accounts', wat: 'Your own accounts: balance, equity, floating P&L and open positions.', bron: 'AXE Core account list (cfg:trading_accounts) → MetaApi account-information + positions' },
  { id: 'markten', app: 'AXE Companion', titel: 'Markets', wat: 'BTC, gold, SPY, QQQ with day change; marked stale when the source is old.', bron: 'VPS GET /lockscreen/snapshot (markets)' },
  { id: 'axon', app: 'AXON Memory', titel: 'AXON Memory', wat: 'What AXON knows right now, and a box to save a new memory.', bron: 'VPS POST /proxy/axon (context-pack, remember)' },
] as const;

/** Gevraagd, en eerlijk nog niet te bouwen: er is geen bron om te lezen. */
export const ZONDER_BRON: readonly { titel: string; waarom: string }[] = [
  { titel: 'Mail waiting on you', waarom: 'No inbox source in AXE Core. Gmail is only wired into the Review Desk source worker, which counts messages, not who waits.' },
  { titel: 'Calendar (your appointments)', waarom: 'GET /calendar/jobs is the planner’s schedule, not your calendar. There is no Google/Apple Calendar connection.' },
  { titel: 'Bank balances / bills', waarom: 'No bank or invoice source anywhere in the three apps. Only broker accounts (MetaApi) have real money figures.' },
  { titel: 'Apple Notes', waarom: 'AXE Core has its own notes (Notities tab), but no API outside the app window to read them from.' },
  { titel: 'AXON recent list', waarom: 'AXON exposes only context-pack and remember through /proxy/axon: no "newest N" list. The widget shows the context pack instead.' },
  { titel: 'Upcomers 1-Step 10K Perpetuals', waarom: 'Not in the AXE Core account list, not in the broker hub (user_broker_accounts), no MT5 snapshot. Add it in AXE Core › Trading accounts and it shows up with real numbers.' },
];

/**
 * Accounts die Luka heeft maar die nergens als bron bestaan (3 dec, Luka: "de
 * enige die ik heb is upcomers 50k instant en 5k instant en 1step 10k
 * perpetuals"). De widget toont ze als regel zonder cijfers, in plaats van ze
 * weg te laten alsof ze niet bestaan. Komt er een bron, dan staat hij in de
 * AXE Core-lijst en valt hij hier vanzelf weg (zelfde naam, `accountZonderBron`).
 */
export const ACCOUNTS_ZONDER_BRON: readonly string[] = ['Upcomers 1-Step 10K Perpetuals'];

/** Welke van die accounts nog niet in de echte lijst staan. Naam los van hoofdletters, spaties en streepjes. */
export function accountZonderBron(echteLabels: readonly string[]): string[] {
  const vorm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
  const echt = echteLabels.map(vorm);
  return ACCOUNTS_ZONDER_BRON.filter((naam) => !echt.some((e) => e.includes(vorm(naam).replace(/^upcomers/, ''))));
}

/**
 * Wat een mislukte AXON-aanroep betekent, in Luka's woorden. 401 is geen
 * storing maar een sleutel die AXON niet (meer) kent: dat is iets wat alleen
 * hij kan oplossen, dus zeg precies waar.
 */
export function axonFoutUitleg(fout: string | undefined): string {
  const f = (fout ?? '').trim();
  if (/unauthori[sz]ed|\b401\b|invalid.*key/i.test(f)) {
    return 'AXON rejects the saved key. Make a new key at app.axon-memory.com (Settings › API keys) and paste it in AXE Core › Settings › Providers › AXON Memory.';
  }
  return f || 'AXON did not answer';
}

export function widgetDef(id: string): WidgetDef | undefined {
  return WIDGETS.find((w) => w.id === id);
}

/** "12s", "4m", "3h", "2d" -- hoe oud een meting is, kort genoeg voor een widget. */
export function ouderdom(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '—';
  if (sec < 60) return `${Math.round(sec)}s`;
  const min = sec / 60;
  if (min < 60) return `${Math.round(min)}m`;
  const uur = min / 60;
  if (uur < 48) return `${Math.round(uur)}h`;
  return `${Math.round(uur / 24)}d`;
}

/** Geld zonder valuta-symbool-gok: "103,145.40 USD". Null wordt een streepje. */
export function geld(n: number | null | undefined, valuta?: string | null): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const s = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return valuta ? `${s} ${valuta}` : s;
}

/** Met teken, voor P&L: "+12.30" / "-4.00". Nul is "0.00" zonder teken. */
export function metTeken(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+${s}`;
  if (n < 0) return `-${s}`;
  return s;
}

export type Betekenis = 'happened' | 'budget' | 'broken' | 'idle';

/** Kleur van een P&L-getal: groen gewonnen, rood verloren, grijs plat. */
export function plKleur(n: number | null | undefined): Betekenis {
  if (n == null || !Number.isFinite(n) || n === 0) return 'idle';
  return n > 0 ? 'happened' : 'broken';
}

/** Kleur van een belasting (CPU/geheugen/schijf/abonnement): pas oranje bij 80, rood bij 95. */
export function lastKleur(pct: number | null | undefined): Betekenis {
  if (pct == null || !Number.isFinite(pct)) return 'idle';
  if (pct >= 95) return 'broken';
  if (pct >= 80) return 'budget';
  return 'happened';
}

/** Open posities samenvatten: aantal, totale zwevende winst, en de slechtste eerst. */
export function positieSamenvatting(posities: readonly { symbol?: string; profit?: number; type?: string }[]): {
  aantal: number;
  totaal: number;
  slechtste: { symbol: string; profit: number; richting: string }[];
} {
  const rijen = posities.map((p) => ({
    symbol: String(p.symbol ?? '?'),
    profit: typeof p.profit === 'number' && Number.isFinite(p.profit) ? p.profit : 0,
    richting: String(p.type ?? '').replace('POSITION_TYPE_', ''),
  }));
  const totaal = rijen.reduce((s, r) => s + r.profit, 0);
  return { aantal: rijen.length, totaal, slechtste: [...rijen].sort((a, b) => a.profit - b.profit).slice(0, 3) };
}
