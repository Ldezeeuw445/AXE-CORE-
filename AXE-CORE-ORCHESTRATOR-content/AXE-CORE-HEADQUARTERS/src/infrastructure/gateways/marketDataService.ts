/**
 * marketDataService — market OHLC for charts / demo marks / agent decisions.
 * Real MT5 via MetaAPI when connected (preferred — see fetchMarketSnapshot).
 * Crypto via Binance public API (no key). Equities best-effort via Stooq CSV.
 * Synthetic random-walk only as an offline-safe last resort.
 */
import { atrOf } from '@/domain/tradingIntel/strategyLab/tradePlan';
import type { MarketSnapshot, OhlcBar } from '@/domain/tradingIntel/demoTypes';
import { accountSupportsSymbol, getMetaApiConfig, toMt5Symbol } from '@/infrastructure/gateways/metaApiService';
import { metaApiGetHistoricalCandles, type KandelRekening } from '@/infrastructure/gateways/metaApiMarketData';
import { tradeableAccounts } from '@/infrastructure/persistence/tradingAccountsService';
import { lseBalken } from '@/infrastructure/gateways/lseMarketData';
import { canonicalPairId } from '@/domain/tradingIntel/pairRegistry';
import { isSubstituteFeed } from '@/domain/tradingIntel/brokerPricedCycle';

/**
 * Tries the connected real MT5 account first. This didn't exist before —
 * fetchMarketSnapshot only ever tried Binance/Stooq, both of which have no
 * coverage for indices (US30/NAS100/DJ30/...) and unreliable coverage for
 * FX/metals, silently falling through to a fake seeded-at-100 random walk.
 * The agent then sized positions off that fake price (risk budget ÷ price),
 * which for something like US30 (~40,000) vs. a fake ~100-106 price means
 * roughly 400x oversized qty going into brokerConnector's lot conversion —
 * bounded by its 1-lot cap, but still wrong risk math on a real account.
 */
/**
 * MT5 names timeframes m15/h1/h4/d1; Binance names the same things 15m/1h/4h/1d.
 * One map, so a caller can ask for a timeframe without knowing which source
 * will answer.
 */
const BINANCE_INTERVAL: Record<string, string> = {
  m5: '5m', m15: '15m', m30: '30m', h1: '1h', h4: '4h', d1: '1d',
};

function toBinanceInterval(tf: string): string {
  return BINANCE_INTERVAL[tf.toLowerCase()] ?? '1h';
}

/**
 * Bij WELK account halen we de prijs van dit symbool?
 *
 * Hier stond geen vraag maar een aanname: `getMetaApiConfig()` geeft ÉÉN
 * account, en dat prijsde elk symbool. De scanlijst bevat NAS100, US30, US500,
 * FRA40, EU50, JP225, GER40, UK100, HK50, AUS200, BTCUSD, ETHUSD, NATGAS en
 * WTIUSD -- allemaal dingen die een MT5-demo niet voert. Elke ronde leverde dat
 * een reeks NotFoundErrors op, MetaAPI telt die en knijpt de hele SUBSCRIPTIE
 * af ("too many unexisting or undeployed trading accounts"). Dat is de 429 die
 * dit project vijf keer als snelheidslimiet heeft gelezen.
 *
 * Daarna faalde ook XAUUSD -- het enige paar dat alle vijf de accounts voeren --
 * met "No broker price (got synthetic)", omdat de cascade doorviel naar Binance
 * en assertTradeable terecht weigert op een plaatsvervangende voeding te
 * beslissen. De indices sloopten dus de prijs van goud.
 *
 * De volgorde is met opzet: eerst het standaardaccount, want dat is de
 * goedkoopste en de gewone situatie. Voert die het niet, dan pas de andere
 * verbonden accounts. Voert niemand het, dan gaat er GEEN aanvraag uit en komt
 * er geen brokerprijs -- de beslissing gaat dan niet door, zichtbaar in het
 * journaal, in plaats van de subscriptie mee te slepen.
 *
 * Een mislukte catalogus-opvraging telt als "wel voeren": niet kunnen kijken is
 * geen reden om te stoppen met handelen. De controle zelf is hard gecachet (een
 * dag) en wacht nooit op het netwerk, dus hij kost niet wat hij beschermt.
 */
const REKENING_TTL_MS = 60 * 60 * 1000;
const rekeningVoorSymbool = new Map<string, { rekening: KandelRekening | null; at: number }>();

/** Alleen voor tests: de keuze per symbool vergeten. */
export function __resetPrijsRekeningCache(): void {
  rekeningVoorSymbool.clear();
}

async function prijsRekeningVoor(sym: string): Promise<KandelRekening | null> {
  // DJ30 is US30 in het register — bewezen alias, geen verzinsel.
  // Zonder deze stap zoekt de catalogus naar de string DJ30 en mist OANDA's US30.
  const vraag = canonicalPairId(sym) ?? sym;
  const onthouden = rekeningVoorSymbool.get(vraag);
  if (onthouden && Date.now() - onthouden.at < REKENING_TTL_MS) return onthouden.rekening;

  const kies = async (): Promise<KandelRekening | null> => {
    const standaard = await getMetaApiConfig();
    if (!standaard?.enabled) return null;
    const rest = await tradeableAccounts().catch(() => []);
    // Een aandeel uit de lijst van een Alpaca-account wordt door dat account
    // geprijsd, ook als het standaard-MT5-account een gelijknamig CFD voert:
    // de order gaat naar Alpaca, dus de koers moet ook van Alpaca komen.
    for (const a of rest) {
      if (a.provider !== 'alpaca') continue;
      if (await accountSupportsSymbol(a, vraag).catch(() => false)) {
        return { token: a.token, accountId: a.accountId, provider: 'alpaca', paper: a.paper };
      }
    }
    if (await accountSupportsSymbol(standaard, vraag).catch(() => true)) {
      return { token: standaard.token, accountId: standaard.accountId, region: standaard.region };
    }
    for (const a of rest) {
      if (a.accountId === standaard.accountId || a.provider === 'alpaca') continue;
      if (await accountSupportsSymbol(a, vraag).catch(() => false)) {
        return { token: a.token, accountId: a.accountId, region: a.region };
      }
    }
    return null;
  };

  const rekening = await kies();
  rekeningVoorSymbool.set(vraag, { rekening, at: Date.now() });
  return rekening;
}

async function tryMetaApiSnapshot(
  sym: string,
  timeframe: string,
  priority: 'trade' | 'background' = 'trade',
): Promise<MarketSnapshot | null> {
  const rekening = await prijsRekeningVoor(sym);
  if (!rekening) return null;

  /* ── VRAAG DIT ACCOUNT NIET NAAR WAT HET NIET VOERT ──────────────────────
   *
   * Er is hier ÉÉN config voor ELK symbool: het standaardaccount. De scanlijst
   * bevat NAS100, US30, US500, FRA40, EU50, JP225, GER40, UK100, HK50, AUS200,
   * BTCUSD, ETHUSD, NATGAS en WTIUSD — allemaal dingen die een MT5-demo niet
   * voert. Elke ronde levert dat een reeks NotFoundErrors op.
   *
   * En dat is niet gratis. MetaAPI telt ze en knijpt dan de hele SUBSCRIPTIE
   * af: "you are trying to access too many unexisting or undeployed trading
   * accounts". Dat is de 429 die dit project vijf keer als een snelheidslimiet
   * heeft gelezen (zie metaApiBudget.ts en symbolIsTradeable hierboven).
   *
   * Het gevolg is een keten die van buiten nergens op slaat: de indices halen
   * de subscriptie omlaag, en dáárna faalt XAUUSD — het enige paar dat alle
   * vijf de accounts voeren — met "No broker price (got synthetic)", omdat de
   * cascade doorvalt naar Binance en de bewaker terecht weigert op een
   * plaatsvervangende voeding te beslissen. Gemeten 9 september: 8 cycli, 0
   * orders, en goud faalde op precies die twee manieren.
   *
   * De controle is hard gecachet (een dag) en wacht nooit op het netwerk, dus
   * hij kost niet wat hij beschermt. Een MISLUKTE opvraging telt als "wel
   * voeren": niet kunnen kijken is geen reden om te stoppen met vragen.
   *
   * Wat dit NIET doet: een symbool alsnog bij een ander account halen dat het
   * wél voert. Daarvoor moet de rekening tot in metaApiGetHistoricalCandles
   * meegegeven kunnen worden, en dat is een grotere ingreep. Nu geeft zo'n
   * symbool geen brokerprijs en dus geen beslissing — zichtbaar in het
   * journaal, in plaats van stilletjes de rest meeslepen. */
  try {
    const res = await metaApiGetHistoricalCandles({
      priority, symbol: toMt5Symbol(canonicalPairId(sym) ?? sym), timeframe, limit: 120, account: rekening,
    });
    if (!res.ok || res.candles.length < 5) return null;
    const bars: OhlcBar[] = res.candles
      .map(c => ({ t: Date.parse(c.time), o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume ?? c.tickVolume }))
      .filter(b => Number.isFinite(b.t) && Number.isFinite(b.c));
    if (bars.length < 5) return null;
    const last = bars[bars.length - 1].c;
    const prev = bars[0].c;
    return {
      symbol: sym,
      source: 'metaapi',
      bars,
      last,
      changePct: prev ? ((last - prev) / prev) * 100 : undefined,
      fetchedAt: new Date().toISOString(),
    };
  } catch (e) {
    console.warn('[marketData] metaapi failed', e);
    return null;
  }
}

function toBinanceSymbol(symbol: string): string | null {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.endsWith('USDT')) return s;
  if (s.endsWith('USD')) return s.replace(/USD$/, 'USDT');
  // common crypto tickers
  if (/^(BTC|ETH|SOL|XRP|BNB|DOGE|ADA|AVAX|LINK|DOT)$/.test(s)) return `${s}USDT`;
  if (s.includes('BTC') && s.length <= 10) return s.endsWith('USDT') ? s : `${s}USDT`;
  return null;
}

async function fetchBinanceKlines(binanceSym: string, interval = '1h', limit = 120): Promise<OhlcBar[]> {
  const url = `https://api.binance.com/api/v3/klines?symbol=${binanceSym}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance ${res.status}`);
  const data = (await res.json()) as unknown[];
  if (!Array.isArray(data)) return [];
  return data.map((row) => {
    const r = row as (string | number)[];
    return {
      t: Number(r[0]),
      o: Number(r[1]),
      h: Number(r[2]),
      l: Number(r[3]),
      c: Number(r[4]),
      v: Number(r[5]),
    };
  }).filter(b => Number.isFinite(b.c));
}

/** Stooq daily CSV — works for some equities / forex pairs */
async function fetchStooqDaily(symbol: string): Promise<OhlcBar[]> {
  // Stooq wants lowercase ticker, e.g. aapl.us, btc.v
  let q = symbol.toLowerCase();
  if (!q.includes('.')) {
    if (/^[a-z]+$/.test(q) && q.length <= 5) q = `${q}.us`;
  }
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(q)}&i=d`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Stooq ${res.status}`);
  const text = await res.text();
  const lines = text.trim().split('\n').slice(1);
  const bars: OhlcBar[] = [];
  for (const line of lines.slice(-120)) {
    const [date, o, h, l, c, v] = line.split(',');
    if (!date || !c) continue;
    const t = Date.parse(date);
    if (!Number.isFinite(t)) continue;
    bars.push({
      t,
      o: Number(o),
      h: Number(h),
      l: Number(l),
      c: Number(c),
      v: v ? Number(v) : undefined,
    });
  }
  return bars.filter(b => Number.isFinite(b.c));
}

function synthBars(seedPrice: number): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let p = seedPrice;
  const now = Date.now();
  for (let i = 120; i >= 0; i--) {
    const drift = (Math.sin(i / 8) + (Math.random() - 0.5) * 0.4) * p * 0.004;
    const o = p;
    const c = Math.max(0.01, p + drift);
    const h = Math.max(o, c) * (1 + Math.random() * 0.003);
    const l = Math.min(o, c) * (1 - Math.random() * 0.003);
    bars.push({ t: now - i * 3600_000, o, h, l, c, v: 1000 + Math.random() * 500 });
    p = c;
  }
  return bars;
}

/**
 * Candles for a symbol, on a timeframe.
 *
 * The timeframe used to be fixed at h1 in three separate places — here, in the
 * MetaAPI branch and in the Binance branch — so every live decision was an h1
 * decision no matter what anything upstream believed. That made "which
 * timeframe works for this pair" a question the system could not ask, and it
 * would have quietly made the algo's new per-pair timeframe choice decorative:
 * chosen, recorded, displayed, and then ignored at the one moment it mattered.
 */
export async function fetchMarketSnapshot(
  symbol: string,
  timeframe = 'h1',
  opts: { priority?: 'trade' | 'background'; skipBroker?: boolean } = {},
): Promise<MarketSnapshot> {
  const sym = symbol.trim().toUpperCase();
  const tf = timeframe.trim().toLowerCase() || 'h1';

  if (!opts.skipBroker) {
    const metaSnap = await tryMetaApiSnapshot(sym, tf, opts.priority ?? 'trade');
    if (metaSnap) return metaSnap;
  }

  /* LSE vóór Binance, en dat is de hele reden dat deze bron er nu is.
     Binance levert voor alles behalve crypto het VERKEERDE instrument -- zijn
     AUDUSDT is niet de AUDUSD van de broker -- terwijl LSE wél XAU/USD,
     EUR/USD, NAS100/USD en US30/USD heeft: precies wat AXE handelt.
     `source: 'lse'` en niet 'metaapi', want assertTradeable moet hem kunnen
     weigeren: hierop kijken mag, hierop handelen niet. */
  try {
    const bars = await lseBalken(sym, tf);
    if (bars && bars.length > 5) {
      const last = bars[bars.length - 1].c;
      const prev = bars[0].c;
      return {
        symbol: sym,
        source: 'lse',
        bars,
        last,
        changePct: prev ? ((last - prev) / prev) * 100 : undefined,
        fetchedAt: new Date().toISOString(),
      };
    }
  } catch (e) {
    console.warn('[marketData] lse failed', e);
  }

  const binance = toBinanceSymbol(sym);

  if (binance) {
    try {
      const bars = await fetchBinanceKlines(binance, toBinanceInterval(tf));
      if (bars.length > 5) {
        const last = bars[bars.length - 1].c;
        const prev = bars[0].c;
        return {
          symbol: sym,
          source: `binance:${binance}`,
          bars,
          last,
          changePct: prev ? ((last - prev) / prev) * 100 : undefined,
          fetchedAt: new Date().toISOString(),
        };
      }
    } catch (e) {
      console.warn('[marketData] binance failed', e);
    }
  }

  try {
    const bars = await fetchStooqDaily(sym);
    if (bars.length > 5) {
      const last = bars[bars.length - 1].c;
      const prev = bars[0].c;
      return {
        symbol: sym,
        source: 'stooq',
        bars,
        last,
        changePct: prev ? ((last - prev) / prev) * 100 : undefined,
        fetchedAt: new Date().toISOString(),
      };
    }
  } catch (e) {
    console.warn('[marketData] stooq failed', e);
  }

  // Deterministic fallback so chart UI always works offline.
  // THIS PRICE IS INVENTED. Anything that risks money must call
  // fetchTradeableSnapshot instead, which refuses it — see the note there.
  const seed = /BTC/i.test(sym) ? 65000 : /ETH/i.test(sym) ? 3200 : 100;
  const bars = synthBars(seed);
  return {
    symbol: sym,
    source: 'synthetic',
    bars,
    last: bars[bars.length - 1].c,
    changePct: ((bars[bars.length - 1].c - bars[0].c) / bars[0].c) * 100,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Alleen de brokerprijs, of niets.
 *
 * `fetchMarketSnapshot` loopt door naar LSE / Binance / synthetic zodat de
 * grafiek blijft tekenen. Dat pad is precies de storing van 23 september:
 * MetaAPI gaf geen kandels, LSE wel, `assertTradeable` weigerde — maar pas
 * nadat research en de account-uitwaaiering al betaald waren.
 *
 * Hier wordt LSE nooit aangeroepen. Geen snapshot van een plaatsvervanger
 * kan deze functie verlaten, dus execution kan er geen fill op vragen.
 */
export async function probeerBrokerPrijs(
  symbol: string,
  timeframe = 'h1',
  opts: { priority?: 'trade' | 'background' } = {},
): Promise<MarketSnapshot | null> {
  const sym = symbol.trim().toUpperCase();
  const tf = timeframe.trim().toLowerCase() || 'h1';
  return tryMetaApiSnapshot(sym, tf, opts.priority ?? 'trade');
}

export async function fetchTradeableSnapshot(
  symbol: string,
  timeframe = 'h1',
  opts: { priority?: 'trade' | 'background' } = {},
): Promise<MarketSnapshot> {
  const snap = await probeerBrokerPrijs(symbol, timeframe, opts);
  if (!snap) {
    throw new Error(
      `No broker price for ${symbol} (got none). ` +
      `A trade is priced by the account that fills it — refusing to decide on a substitute feed.`,
    );
  }
  return assertTradeable(snap, symbol);
}

/**
 * The guard itself, kept pure and separate so it can be tested for what it
 * actually promises. Spying on the fetch does not prove anything here — the
 * fetch is called through a module-local binding — and a test that mocks it
 * passes whether or not the check exists.
 */
export function assertTradeable(snap: MarketSnapshot, symbol = snap.symbol): MarketSnapshot {
  // A TRADE IS PRICED BY THE BROKER THAT WILL FILL IT. NOTHING ELSE.
  //
  // This first refused only 'synthetic', which left the fallbacks in play, and
  // the fallbacks are a subtler version of the same mistake. Measured
  // 2026-08-21, live on the desk:
  //
  //   AUDUSD @ 0.7252  (binance:AUDUSDT)
  //   EURUSD @ 1.1683  (binance:EURUSDT)
  //   BTCUSD @ 77572   (binance:BTCUSDT)
  //
  // Binance's AUDUSDT is not the broker's AUDUSD. Different instrument,
  // different book, different price — and the order goes to MT5 regardless. A
  // stop computed off a Binance candle sits at a level the broker never
  // printed. It is less obviously wrong than gold at $105, which is exactly
  // what makes it worse: nothing on the desk looks unusual.
  //
  // Binance, Stooq and the synthetic series stay available to the CHART, where
  // drawing something through an outage is the point. The decision path takes
  // the broker's own quote or it does not decide.
  if (isSubstituteFeed(snap.source) || snap.source !== 'metaapi') {
    throw new Error(
      `No broker price for ${symbol} (got "${snap.source}"). ` +
      `A trade is priced by the account that fills it — refusing to decide on a substitute feed.`,
    );
  }
  return snap;
}

/** Simple indicator helpers for the dashboard */
export function sma(bars: OhlcBar[], period: number): number | null {
  if (bars.length < period) return null;
  const slice = bars.slice(-period);
  return slice.reduce((s, b) => s + b.c, 0) / period;
}

export function rsi(bars: OhlcBar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const d = bars[i].c - bars[i - 1].c;
    if (d >= 0) gains += d;
    else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

/** Average true range — used by tradingAgentEngine to size stop-loss/take-
 *  profit distance off actual recent volatility instead of a fixed %. */
/** De live motor en de Strategy Lab gebruiken dezelfde ATR (strategyLab/tradePlan). */
export function atr(bars: OhlcBar[], period = 14): number | null {
  return atrOf(bars, period);
}
