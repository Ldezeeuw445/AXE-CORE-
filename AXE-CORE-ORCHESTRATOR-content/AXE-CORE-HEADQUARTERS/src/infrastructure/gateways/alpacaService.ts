/**
 * alpacaService — Alpaca (Amerikaanse aandelen) achter dezelfde accountlaag als MetaAPI.
 *
 * WAAROM HIER EN NIET ALS TWEEDE MOTOR
 *
 * Alles wat AXE Algo veilig maakt — de pre-trade poort, sizing op geld bij de
 * stop, de daglimiet uit de broker-historie, de kill switch, de reconciler die
 * uit echte deals leert, de VPS-runner — praat met één laag: de
 * `metaApi…For(cfg)`-functies. Een account met `provider: 'alpaca'` wordt daar
 * hierheen gestuurd, en dit bestand geeft precies dezelfde vormen terug als
 * MetaAPI. Zo krijgt Alpaca elke rem die MT5 al heeft, zonder dat er één
 * aanroeper anders hoeft te worden. Een losse Alpaca-bot ernaast zou die
 * remmen opnieuw moeten bouwen, en de eerste die vergeten wordt is de daglimiet.
 *
 * VERTALING NAAR MT5-TAAL
 *
 * - Volume is aandelen, niet lots: de specificatie zegt contractgrootte 1,
 *   tick 0,01 en tickwaarde 0,01, dus positionSizing rekent
 *   risico / stopafstand = aantal aandelen. Stap 1, minimum 1: een bracket bij
 *   Alpaca kan alleen hele aandelen.
 * - Positie-id is het symbool. Alpaca heeft per symbool één netto positie,
 *   dus sluiten "per id" is sluiten per symbool — dezelfde semantiek.
 * - Deals worden opgebouwd uit gevulde orders (met hun bracket-poten). Alpaca
 *   geeft geen in/uit of winst per vulling, dus die worden hier uit de lopende
 *   positie per symbool berekend (gemiddelde kostprijs).
 * - Het strategielabel ("AXE <strategie> <tf>") reist mee in
 *   `client_order_id`, zoals bij MT5 in het commentaar.
 *
 * SLEUTELS
 *
 * `accountId` is de API key id, `token` de secret. Ze gaan alleen naar
 * Alpaca's eigen hosts, in de headers die Alpaca voorschrijft.
 */

export const ALPACA_TRADING_HOST = {
  paper: 'https://paper-api.alpaca.markets',
  live: 'https://api.alpaca.markets',
} as const;

export const ALPACA_DATA_HOST = 'https://data.alpaca.markets';

/** Wat een Alpaca-account aan deze laag moet meegeven. */
export interface AlpacaAccountRef {
  /** API key id. */
  accountId: string;
  /** API secret. */
  token: string;
  /** false = live geld. Ontbreekt = paper: wie het niet zegt, krijgt papier. */
  paper?: boolean;
}

/**
 * Het standaarduniversum voor een Alpaca-account: liquide grote namen en de
 * twee index-ETF's. Bewust klein — de scan doet per symbool een koersaanvraag
 * en Alpaca's gratis datavoeding is 200 aanvragen per minuut. Te overschrijven
 * per account (`stockUniverse`).
 */
export const DEFAULT_STOCK_UNIVERSE: readonly string[] = [
  'SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'TSLA', 'AMD',
];

/** De aandelen die een Alpaca-account scant: zijn eigen lijst, anders de standaard. */
export function alpacaUniverse(cfg: { stockUniverse?: string[] }): string[] {
  const own = (cfg.stockUniverse ?? []).map(s => s.trim().toUpperCase()).filter(Boolean);
  return own.length ? own : [...DEFAULT_STOCK_UNIVERSE];
}

/**
 * Hoort dit symbool bij Alpaca, zodat een MT5-account er af moet blijven?
 *
 * MetaQuotes-Demo voert 12.524 instrumenten, waaronder kale tickers als TSLA
 * en AAPL. Zodra een Alpaca-account die in de scan zet, zou elk MT5-account
 * er volgens accountSupportsSymbol óók op mogen handelen — als CFD, op een
 * ander boek, met een andere koers. Dat is een gedragsverandering op accounts
 * die niemand gevraagd heeft. Dus: staat een symbool in de lijst van een
 * Alpaca-account en kent het paarregister het niet (geen FX, metaal of
 * index), dan is het van Alpaca. Puur, zodat het te toetsen is.
 */
export function ownedByAlpaca(
  symbol: string,
  accounts: readonly { provider?: string; stockUniverse?: string[] }[],
  inRegistry: (symbol: string) => boolean,
): boolean {
  const sym = symbol.toUpperCase();
  if (inRegistry(sym)) return false;
  return accounts.some(a => a.provider === 'alpaca' && alpacaUniverse(a).includes(sym));
}

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...args) => fetch(...args);

/** Alleen voor tests. */
export function __setAlpacaFetch(f: FetchLike | null): void {
  fetchImpl = f ?? ((...args) => fetch(...args));
  assetCache.clear();
}

function tradingBase(ref: AlpacaAccountRef): string {
  return ref.paper === false ? ALPACA_TRADING_HOST.live : ALPACA_TRADING_HOST.paper;
}

function headers(ref: AlpacaAccountRef): Record<string, string> {
  return {
    'APCA-API-KEY-ID': ref.accountId,
    'APCA-API-SECRET-KEY': ref.token,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

async function call<T>(
  ref: AlpacaAccountRef,
  path: string,
  init?: RequestInit & { base?: string },
): Promise<{ ok: true; data: T; status: number } | { ok: false; error: string; status: number }> {
  const base = init?.base ?? tradingBase(ref);
  try {
    const res = await fetchImpl(`${base}${path}`, { ...init, headers: { ...headers(ref), ...(init?.headers || {}) } });
    const text = await res.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = (data as { message?: string } | null)?.message ?? (typeof data === 'string' ? data : JSON.stringify(data));
      return { ok: false, status: res.status, error: `Alpaca ${res.status}: ${String(msg).slice(0, 200)}` };
    }
    return { ok: true, data: data as T, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Alpaca weigert prijzen met meer dan 2 decimalen boven $1 en 4 eronder. */
export function alpacaPrice(p: number): string {
  return p >= 1 ? (Math.round(p * 100) / 100).toFixed(2) : (Math.round(p * 10000) / 10000).toFixed(4);
}

/** AXE-symbool → Alpaca-ticker. BRK.B blijft BRK.B; "TSLA.US" of "TSLA_CFD" wordt TSLA. */
export function toAlpacaSymbol(symbol: string): string {
  return symbol.toUpperCase().replace(/(_CFD)?\.US$|_CFD$/, '').replace(/[^A-Z0-9.]/g, '');
}

/* ───────────────────────────────────────────── account */

interface AlpacaAccountRaw {
  status?: string;
  currency?: string;
  equity?: string;
  last_equity?: string;
  cash?: string;
  buying_power?: string;
  initial_margin?: string;
  trading_blocked?: boolean;
  account_blocked?: boolean;
}

export async function alpacaAccountInfo(ref: AlpacaAccountRef): Promise<
  | { ok: true; info: { balance: number | null; equity: number | null; margin: number | null; freeMargin: number | null; currency: string | null; tradeMode: string | null } }
  | { ok: false; error: string }
> {
  const r = await call<AlpacaAccountRaw>(ref, '/v2/account');
  if (!r.ok) return { ok: false, error: r.error };
  const a = r.data ?? {};
  const equity = num(a.equity);
  return {
    ok: true,
    info: {
      // Alpaca kent geen MT5-"balance" (saldo zonder open winst). Equity is
      // het eerlijkste getal: de dagverliesgrens rekent zijn dagstart toch uit
      // de deals van vandaag, niet uit dit veld.
      balance: equity,
      equity,
      margin: num(a.initial_margin),
      freeMargin: num(a.buying_power),
      currency: a.currency ?? 'USD',
      // De papier/live-vlag komt van de host die we aanspreken, niet van een
      // veld dat Alpaca zou kunnen vergeten: een paper-sleutel werkt niet op
      // de live-host, dus een antwoord van de paper-host IS papier.
      tradeMode: ref.paper === false ? 'ACCOUNT_TRADE_MODE_REAL' : 'ACCOUNT_TRADE_MODE_DEMO',
    },
  };
}

/** Kan dit account nu een order vullen? Alleen een duidelijk nee blokkeert. */
export async function alpacaAccountTradeable(ref: AlpacaAccountRef): Promise<{ tradeable: boolean; reason: string }> {
  const r = await call<AlpacaAccountRaw>(ref, '/v2/account');
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) return { tradeable: false, reason: 'Alpaca refused the API key — check key id and secret, and paper vs live' };
    return { tradeable: true, reason: `account state unreadable (${r.error})` };
  }
  const a = r.data ?? {};
  if (a.trading_blocked || a.account_blocked) return { tradeable: false, reason: 'Alpaca has trading blocked on this account' };
  if (a.status && a.status !== 'ACTIVE') return { tradeable: false, reason: `Alpaca account status is ${a.status}` };
  return { tradeable: true, reason: 'ACTIVE' };
}

/* ───────────────────────────────────────────── orders en posities */

interface AlpacaOrderRaw {
  id: string;
  client_order_id?: string;
  symbol: string;
  side: 'buy' | 'sell';
  type?: string;
  order_class?: string;
  status?: string;
  qty?: string | null;
  filled_qty?: string | null;
  filled_avg_price?: string | null;
  filled_at?: string | null;
  submitted_at?: string | null;
  stop_price?: string | null;
  limit_price?: string | null;
  legs?: AlpacaOrderRaw[] | null;
}

interface AlpacaPositionRaw {
  symbol: string;
  side?: 'long' | 'short';
  qty?: string;
  avg_entry_price?: string;
  current_price?: string;
  unrealized_pl?: string;
}

async function openOrders(ref: AlpacaAccountRef, symbol?: string) {
  const q = `status=open&nested=true&limit=500${symbol ? `&symbols=${encodeURIComponent(symbol)}` : ''}`;
  return call<AlpacaOrderRaw[]>(ref, `/v2/orders?${q}`);
}

/** Open orders plat, poten inbegrepen: een bracket-stop is een poot van de instaporder. */
function flatten(orders: AlpacaOrderRaw[]): AlpacaOrderRaw[] {
  const out: AlpacaOrderRaw[] = [];
  for (const o of orders) {
    out.push(o);
    for (const leg of o.legs ?? []) out.push({ ...leg, client_order_id: leg.client_order_id || o.client_order_id });
  }
  return out;
}

/**
 * Posities in MT5-vorm: id, symbol, type, volume, openPrice, currentPrice,
 * profit, stopLoss, takeProfit.
 *
 * De stop komt uit de openstaande orders, niet uit de positie: Alpaca bewaart
 * hem als aparte order. Zonder dit veld telt accountRules een positie als
 * "zonder stop = onbegrensd risico" en blokkeert de poort elke nieuwe order —
 * terecht, maar dan om de verkeerde reden.
 */
export async function alpacaPositions(ref: AlpacaAccountRef): Promise<
  | { ok: true; positions: Record<string, unknown>[] }
  | { ok: false; error: string }
> {
  const pos = await call<AlpacaPositionRaw[]>(ref, '/v2/positions');
  if (!pos.ok) return { ok: false, error: pos.error };
  const orders = await openOrders(ref);
  const legs = orders.ok ? flatten(orders.data ?? []) : [];
  const positions = (pos.data ?? []).map(p => {
    const qty = num(p.qty) ?? 0;
    const long = p.side ? p.side === 'long' : qty >= 0;
    const exitSide = long ? 'sell' : 'buy';
    const mine = legs.filter(o => o.symbol === p.symbol && o.side === exitSide);
    const stop = mine.find(o => /stop/.test(String(o.type)) && o.stop_price != null);
    const target = mine.find(o => o.type === 'limit' && o.limit_price != null);
    return {
      id: p.symbol,
      positionId: p.symbol,
      symbol: p.symbol,
      type: long ? 'POSITION_TYPE_BUY' : 'POSITION_TYPE_SELL',
      volume: Math.abs(qty),
      openPrice: num(p.avg_entry_price),
      currentPrice: num(p.current_price),
      profit: num(p.unrealized_pl),
      stopLoss: stop ? num(stop.stop_price) : null,
      takeProfit: target ? num(target.limit_price) : null,
      venue: 'alpaca',
    };
  });
  return { ok: true, positions };
}

/** client_order_id: het AXE-label plus een uniek staartje (Alpaca eist uniek, max 128). */
function clientOrderId(comment: string | undefined, now = Date.now()): string {
  const tag = (comment || 'AXE').replace(/[^A-Za-z0-9 ._:-]/g, '').slice(0, 60);
  return `${tag}|${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Het AXE-label terug uit een client_order_id. */
export function commentFromClientOrderId(id: string | undefined | null): string | undefined {
  if (!id) return undefined;
  const bar = id.lastIndexOf('|');
  const tag = bar >= 0 ? id.slice(0, bar) : id;
  return tag.startsWith('AXE') ? tag : undefined;
}

export interface AlpacaMarketOrderInput {
  symbol: string;
  side: 'buy' | 'sell';
  /** Aandelen. Wordt naar beneden afgerond op hele stuks. */
  volume: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  comment?: string;
}

/** De orderbody, los zodat hij te toetsen is zonder netwerk. */
export function alpacaOrderBody(input: AlpacaMarketOrderInput, now = Date.now()): Record<string, unknown> | { error: string } {
  const qty = Math.floor(input.volume);
  if (!(qty >= 1)) return { error: `Volume ${input.volume} is less than one whole share` };
  const body: Record<string, unknown> = {
    symbol: toAlpacaSymbol(input.symbol),
    qty: String(qty),
    side: input.side,
    type: 'market',
    time_in_force: 'day',
    client_order_id: clientOrderId(input.comment, now),
  };
  const sl = input.stopLoss != null && input.stopLoss > 0 ? input.stopLoss : null;
  const tp = input.takeProfit != null && input.takeProfit > 0 ? input.takeProfit : null;
  // bracket = stop én doel bij de broker; oto = één van de twee. Zonder
  // beide gaat hij kaal: de poort heeft dan al besloten dat dat mag.
  if (sl != null && tp != null) {
    body.order_class = 'bracket';
    body.stop_loss = { stop_price: alpacaPrice(sl) };
    body.take_profit = { limit_price: alpacaPrice(tp) };
  } else if (sl != null) {
    body.order_class = 'oto';
    body.stop_loss = { stop_price: alpacaPrice(sl) };
  } else if (tp != null) {
    body.order_class = 'oto';
    body.take_profit = { limit_price: alpacaPrice(tp) };
  }
  return body;
}

export async function alpacaMarketOrder(
  ref: AlpacaAccountRef,
  input: AlpacaMarketOrderInput,
): Promise<{ ok: true; orderId?: string; raw?: unknown } | { ok: false; error: string }> {
  const body = alpacaOrderBody(input);
  if ('error' in body) return { ok: false, error: String(body.error) };
  const state = await alpacaAccountTradeable(ref);
  if (!state.tradeable) return { ok: false, error: `Not sent — ${state.reason}` };
  // Buiten beurstijd zet Alpaca een marktorder met time_in_force 'day' in de
  // wachtrij tot de volgende opening. Dan vult een beslissing van gisteravond
  // op de openingskoers van vanochtend, door een gap heen, met een stop die op
  // een andere koers berekend is. Geen order is dan beter dan die order.
  const clock = await call<{ is_open?: boolean; next_open?: string }>(ref, '/v2/clock');
  if (clock.ok && clock.data?.is_open === false) {
    return { ok: false, error: `Not sent — US market is closed${clock.data.next_open ? ` (opens ${clock.data.next_open})` : ''}` };
  }
  const r = await call<AlpacaOrderRaw>(ref, '/v2/orders', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) return { ok: false, error: r.error };
  // HTTP 200 met status "rejected" is geen vulling — zelfde les als readTradeResult bij MetaAPI.
  if (r.data?.status === 'rejected' || r.data?.status === 'canceled') {
    return { ok: false, error: `Alpaca ${r.data.status} the order` };
  }
  if (!r.data?.id) return { ok: false, error: 'Alpaca returned no order id' };
  return { ok: true, orderId: r.data.id, raw: r.data };
}

/**
 * Sluit de positie in `symbol` (id = symbool).
 *
 * Eerst de openstaande orders op dat symbool weg: de stop en het doel van een
 * bracket houden de aandelen vast, en zolang ze er staan weigert Alpaca een
 * verkoop met "insufficient qty available". De kill switch moet in één keer
 * werken, niet pas na een tweede druk.
 */
export async function alpacaClosePosition(ref: AlpacaAccountRef, positionId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const symbol = toAlpacaSymbol(positionId);
  const orders = await openOrders(ref, symbol);
  if (orders.ok) {
    for (const o of orders.data ?? []) {
      const c = await call<unknown>(ref, `/v2/orders/${encodeURIComponent(o.id)}`, { method: 'DELETE' });
      // 422 = al gevuld of al weg: dat is precies wat we wilden.
      if (!c.ok && c.status !== 404 && c.status !== 422) return { ok: false, error: `cancel ${o.id}: ${c.error}` };
    }
  }
  const r = await call<unknown>(ref, `/v2/positions/${encodeURIComponent(symbol)}`, { method: 'DELETE' });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true };
}

/* ───────────────────────────────────────────── deals */

export interface AlpacaDeal {
  id: string;
  type: 'DEAL_TYPE_BUY' | 'DEAL_TYPE_SELL';
  entryType: 'DEAL_ENTRY_IN' | 'DEAL_ENTRY_OUT' | 'DEAL_ENTRY_INOUT';
  symbol: string;
  time: string;
  volume: number;
  price: number;
  commission: number;
  swap: number;
  profit: number;
  positionId: string;
  comment?: string;
}

interface Fill { id: string; symbol: string; side: 'buy' | 'sell'; qty: number; price: number; time: string; comment?: string }

/**
 * Gevulde orders → MT5-deals, met in/uit, positie-id en gerealiseerde winst.
 *
 * Puur, zodat de boekhouding te toetsen is. De positie-id is symbool + de id
 * van de vulling die hem opende: zo groepeert metaApiDealsToJournalTrades één
 * rondreis als één trade, zoals een MT5-positie-id dat doet.
 */
export function fillsToDeals(fills: Fill[]): AlpacaDeal[] {
  const sorted = [...fills].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const book = new Map<string, { qty: number; avg: number; positionId: string }>();
  const deals: AlpacaDeal[] = [];
  for (const f of sorted) {
    const signed = f.side === 'buy' ? f.qty : -f.qty;
    const pos = book.get(f.symbol) ?? { qty: 0, avg: 0, positionId: '' };
    const type = f.side === 'buy' ? 'DEAL_TYPE_BUY' : 'DEAL_TYPE_SELL';
    if (pos.qty === 0 || Math.sign(pos.qty) === Math.sign(signed)) {
      // Openen of bijkopen.
      const positionId = pos.qty === 0 ? `${f.symbol}:${f.id}` : pos.positionId;
      const total = Math.abs(pos.qty) + f.qty;
      pos.avg = (pos.avg * Math.abs(pos.qty) + f.price * f.qty) / total;
      pos.qty += signed;
      pos.positionId = positionId;
      deals.push({ id: f.id, type, entryType: 'DEAL_ENTRY_IN', symbol: f.symbol, time: f.time, volume: f.qty, price: f.price, commission: 0, swap: 0, profit: 0, positionId, comment: f.comment });
    } else {
      // Afbouwen of sluiten, eventueel doorslaan naar de andere kant.
      const closing = Math.min(Math.abs(pos.qty), f.qty);
      const dir = pos.qty > 0 ? 1 : -1;
      const profit = Math.round((f.price - pos.avg) * closing * dir * 100) / 100;
      deals.push({ id: f.id, type, entryType: 'DEAL_ENTRY_OUT', symbol: f.symbol, time: f.time, volume: closing, price: f.price, commission: 0, swap: 0, profit, positionId: pos.positionId, comment: f.comment });
      pos.qty += dir === 1 ? -closing : closing;
      const rest = f.qty - closing;
      if (rest > 0) {
        const positionId = `${f.symbol}:${f.id}`;
        pos.qty = f.side === 'buy' ? rest : -rest;
        pos.avg = f.price;
        pos.positionId = positionId;
        deals.push({ id: `${f.id}:in`, type, entryType: 'DEAL_ENTRY_IN', symbol: f.symbol, time: f.time, volume: rest, price: f.price, commission: 0, swap: 0, profit: 0, positionId, comment: f.comment });
      } else if (pos.qty === 0) {
        pos.avg = 0;
      }
    }
    book.set(f.symbol, pos);
  }
  return deals;
}

/** Hoe ver terug de opbouw begint, zodat een uitstap vandaag zijn instap van eerder kent. */
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

export async function alpacaHistoryDeals(
  ref: AlpacaAccountRef,
  startIso: string,
  endIso: string,
): Promise<{ ok: true; deals: AlpacaDeal[] } | { ok: false; error: string }> {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, error: 'bad time range' };
  let after = new Date(start - LOOKBACK_MS).toISOString();
  const fills: Fill[] = [];
  for (let page = 0; page < 20; page++) {
    const q = `status=closed&nested=true&direction=asc&limit=500&after=${encodeURIComponent(after)}&until=${encodeURIComponent(endIso)}`;
    const r = await call<AlpacaOrderRaw[]>(ref, `/v2/orders?${q}`);
    if (!r.ok) return { ok: false, error: r.error };
    const chunk = r.data ?? [];
    for (const o of chunk) {
      const comment = commentFromClientOrderId(o.client_order_id);
      for (const x of [o, ...(o.legs ?? [])]) {
        const qty = num(x.filled_qty);
        const price = num(x.filled_avg_price);
        if (!qty || !price || !x.filled_at) continue;
        fills.push({ id: x.id, symbol: x.symbol, side: x.side, qty, price, time: x.filled_at, comment });
      }
    }
    if (chunk.length < 500) break;
    const last = chunk[chunk.length - 1]?.submitted_at;
    if (!last || last === after) break;
    after = last;
  }
  const deals = fillsToDeals(fills).filter(d => {
    const t = Date.parse(d.time);
    return t >= start && t <= end;
  });
  return { ok: true, deals };
}

/* ───────────────────────────────────────────── instrumenten */

const assetCache = new Map<string, { at: number; tradable: boolean; shortable: boolean }>();
const ASSET_TTL_MS = 24 * 60 * 60 * 1000;

export async function alpacaAsset(ref: AlpacaAccountRef, symbol: string): Promise<{ tradable: boolean; shortable: boolean } | null> {
  const sym = toAlpacaSymbol(symbol);
  const key = `${ref.accountId}:${sym}`;
  const hit = assetCache.get(key);
  if (hit && Date.now() - hit.at < ASSET_TTL_MS) return hit;
  const r = await call<{ tradable?: boolean; shortable?: boolean; easy_to_borrow?: boolean }>(ref, `/v2/assets/${encodeURIComponent(sym)}`);
  if (!r.ok) {
    if (r.status === 404) {
      const no = { at: Date.now(), tradable: false, shortable: false };
      assetCache.set(key, no);
      return no;
    }
    return null;
  }
  const fact = { at: Date.now(), tradable: !!r.data?.tradable, shortable: !!(r.data?.shortable && r.data?.easy_to_borrow) };
  assetCache.set(key, fact);
  return fact;
}

/** Aandelen: hele stuks, cent-ticks, $0,01 per aandeel per tick. */
export function alpacaInstrumentSpec(symbol: string) {
  const sym = toAlpacaSymbol(symbol);
  return {
    symbol: symbol.toUpperCase(),
    brokerSymbol: sym,
    tickSize: 0.01,
    lossTickValue: 0.01,
    contractSize: 1,
    minVolume: 1,
    maxVolume: 100_000,
    volumeStep: 1,
  };
}

/* ───────────────────────────────────────────── koersen */

const TF: Record<string, string> = {
  '1m': '1Min', m1: '1Min', '5m': '5Min', m5: '5Min', '15m': '15Min', m15: '15Min', '30m': '30Min', m30: '30Min',
  '1h': '1Hour', h1: '1Hour', '4h': '4Hour', h4: '4Hour', '1d': '1Day', d1: '1Day', '1w': '1Week', w1: '1Week',
};

const TF_MS: Record<string, number> = {
  '1Min': 60_000, '5Min': 300_000, '15Min': 900_000, '30Min': 1_800_000,
  '1Hour': 3_600_000, '4Hour': 14_400_000, '1Day': 86_400_000, '1Week': 604_800_000,
};

/**
 * Kandels van Alpaca zelf. Een order bij Alpaca wordt geprijsd door Alpaca —
 * dezelfde regel als assertTradeable voor MT5.
 *
 * Feed 'iex' werkt met elk gratis account; SIP vraagt een abonnement. Het
 * venster wordt ruim genomen (kalender-dagen, geen handelsuren) en daarna op
 * `limit` ingekort, want Alpaca telt `limit` vanaf het begin van het venster.
 */
export async function alpacaBars(
  ref: AlpacaAccountRef,
  input: { symbol: string; timeframe?: string; limit?: number; endIso?: string },
): Promise<{ ok: true; candles: { time: string; open: number; high: number; low: number; close: number; volume?: number }[] } | { ok: false; error: string }> {
  const tf = TF[(input.timeframe || '1h').toLowerCase()] ?? '1Hour';
  const limit = Math.min(Math.max(1, input.limit ?? 300), 1000);
  const end = input.endIso ? Date.parse(input.endIso) : Date.now();
  // Beurs open ~6,5 van 24 uur, 5 van 7 dagen: ×6 venster dekt intraday ruim.
  const span = (TF_MS[tf] ?? 3_600_000) * limit * (TF_MS[tf] >= 86_400_000 ? 1.6 : 6);
  const start = new Date(end - span).toISOString();
  const sym = toAlpacaSymbol(input.symbol);
  const out: { time: string; open: number; high: number; low: number; close: number; volume?: number }[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const q = `timeframe=${tf}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(new Date(end).toISOString())}&limit=10000&adjustment=raw&feed=iex${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`;
    const r = await call<{ bars?: { t: string; o: number; h: number; l: number; c: number; v?: number }[]; next_page_token?: string | null }>(
      ref, `/v2/stocks/${encodeURIComponent(sym)}/bars?${q}`, { base: ALPACA_DATA_HOST },
    );
    if (!r.ok) return { ok: false, error: r.error };
    for (const b of r.data?.bars ?? []) out.push({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
    pageToken = r.data?.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return { ok: true, candles: out.slice(-limit) };
}
