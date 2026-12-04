/**
 * Gratis kandels van Yahoo's chart-JSON — de laatste bron van de verbeterlus.
 *
 * Waarom: de lus vroeg MetaAPI en TwelveData. Sinds november gaf MetaAPI geen
 * prijzen (geen ingeschakeld account) en weigert TwelveData de sleutel, dus de
 * lus kreeg nooit één kandel. Yahoo vraagt geen sleutel. Werkt vanaf Node (de
 * runner op de Mac mini); in een browser kan CORS het tegenhouden, en dan zegt
 * de fout dat gewoon.
 *
 * Eerlijk over wat het is: goud en zilver zijn hier de FUTURES (GC=F, SI=F),
 * indices zijn de cash-index (^NDX, ^DJI…), olie is de future. Dicht bij de CFD
 * van de broker, niet dezelfde koers. Daarom alleen voor de verbeterlus (die
 * simuleert) en nooit voor een orderprijs: de bron heet 'yahoo' in het scherm.
 */

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean; status: number; json: () => Promise<unknown>;
}>;

let fetchImpl: FetchLike | null = null;
/** Alleen voor tests. */
export function __setYahooFetch(f: FetchLike | null): void { fetchImpl = f; }

const VALUTA = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD', 'SEK', 'NOK', 'DKK', 'SGD', 'HKD', 'MXN', 'ZAR', 'TRY', 'PLN', 'CNH']);

const VAST: Record<string, string> = {
  XAUUSD: 'GC=F', XAGUSD: 'SI=F',
  BTCUSD: 'BTC-USD', ETHUSD: 'ETH-USD',
  NAS100: '^NDX', US30: '^DJI', US500: '^GSPC', US2000: '^RUT',
  GER40: '^GDAXI', UK100: '^FTSE', FRA40: '^FCHI', EU50: '^STOXX50E',
  JP225: '^N225', HK50: '^HSI', AUS200: '^AXJO',
  WTIUSD: 'CL=F', BCOUSD: 'BZ=F', NATGAS: 'NG=F',
};

/** AXE-paar → Yahoo-ticker. null = niet bekend; dan niet gokken. */
export function yahooSymbol(symbol: string): string | null {
  const s = symbol.trim().toUpperCase();
  if (VAST[s]) return VAST[s];
  if (/^[A-Z]{6}$/.test(s) && VALUTA.has(s.slice(0, 3)) && VALUTA.has(s.slice(3))) return `${s}=X`;
  // Aandelen en ETF's (Alpaca-universum): de ticker zelf. BRK.B → BRK-B.
  if (/^[A-Z]{1,5}([.-][A-Z])?$/.test(s)) return s.replace('.', '-');
  return null;
}

/** Interval en bereik per AXE-timeframe. h4 bestaat niet bij Yahoo: uit 60m samengesteld. */
const TF: Record<string, { interval: string; range: string; groep: number }> = {
  m1: { interval: '1m', range: '7d', groep: 1 },
  m5: { interval: '5m', range: '60d', groep: 1 },
  m15: { interval: '15m', range: '60d', groep: 1 },
  m30: { interval: '30m', range: '60d', groep: 1 },
  h1: { interval: '60m', range: '180d', groep: 1 },
  h4: { interval: '60m', range: '730d', groep: 4 },
  d1: { interval: '1d', range: '5y', groep: 1 },
  w1: { interval: '1wk', range: '10y', groep: 1 },
};

export interface YahooCandle { time: string; open: number; high: number; low: number; close: number; volume?: number }

interface ChartJson {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }> };
    }> | null;
    error?: { code?: string; description?: string } | null;
  };
}

/** Pure parser: Yahoo's kolommen → kandels; gaten (null) vallen weg. */
export function parseYahooChart(json: unknown): YahooCandle[] {
  const r = (json as ChartJson)?.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const q = r?.indicators?.quote?.[0] ?? {};
  const out: YahooCandle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    const v = q.volume?.[i];
    out.push({ time: new Date(ts[i] * 1000).toISOString(), open: o, high: h, low: l, close: c, ...(v != null ? { volume: v } : {}) });
  }
  return out;
}

/** n opeenvolgende uurbars → één bar, op UTC-blokken van n uur. */
export function groupBars(bars: readonly YahooCandle[], n: number): YahooCandle[] {
  if (n <= 1) return [...bars];
  const out: YahooCandle[] = [];
  let cur: YahooCandle | null = null;
  let blok = -1;
  for (const b of bars) {
    const t = Date.parse(b.time);
    const k = Math.floor(t / (n * 3_600_000));
    if (!cur || k !== blok) {
      if (cur) out.push(cur);
      cur = { time: new Date(k * n * 3_600_000).toISOString(), open: b.open, high: b.high, low: b.low, close: b.close, ...(b.volume != null ? { volume: b.volume } : {}) };
      blok = k;
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      if (b.volume != null) cur.volume = (cur.volume ?? 0) + b.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export async function yahooCandles(symbol: string, timeframe: string): Promise<
  { ok: true; candles: YahooCandle[]; ticker: string } | { ok: false; error: string }
> {
  const ticker = yahooSymbol(symbol);
  if (!ticker) return { ok: false, error: `no Yahoo ticker for ${symbol}` };
  const tf = TF[timeframe.toLowerCase()];
  if (!tf) return { ok: false, error: `timeframe ${timeframe} not supported by Yahoo` };
  const f: FetchLike = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${tf.interval}&range=${tf.range}&includePrePost=false`;
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 15_000) : null;
    const res = await f(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, ...(ctrl ? { signal: ctrl.signal } : {}) })
      .finally(() => { if (timer) clearTimeout(timer); });
    if (!res.ok) return { ok: false, error: `Yahoo HTTP ${res.status} for ${ticker}` };
    const json = await res.json();
    const err = (json as ChartJson)?.chart?.error;
    if (err) return { ok: false, error: `Yahoo: ${err.description ?? err.code ?? 'error'} (${ticker})` };
    const candles = groupBars(parseYahooChart(json), tf.groep);
    if (!candles.length) return { ok: false, error: `Yahoo returned no bars for ${ticker}` };
    return { ok: true, candles, ticker };
  } catch (e) {
    return { ok: false, error: `Yahoo ${ticker}: ${e instanceof Error ? e.message : String(e)}` };
  }
}
