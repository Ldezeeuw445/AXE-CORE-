/**
 * agentAutopilot — the 24/7 trading loop.
 *
 * This app has no server-side scheduler for the trading agent (Vercel is
 * paused; the VPS's self-hosted cron only drives the CrewAI research crew
 * and other core_schedules jobs). Instead the Mac mini keeps the AXE CORE
 * Tauri app open around the clock, so "24/7" here means: for as long as the
 * app window is running, check every minute whether a cycle is due — same
 * interval-gate idiom axeBootstrap.ts already uses for maybeSelfHealCheck.
 *
 * One cycle = fresh CrewAI research, then one runTradingAgent() decision
 * (which itself writes memory/journal/learning — see tradingAgentEngine.ts).
 * Off by default; the user arms it from the Agent tab.
 */
import { ALL_EVIDENCE, evidencePolicyFor, type EvidencePolicy } from '@/domain/tradingIntel/evidence';
import { listWatchlist } from '@/infrastructure/persistence/tradingIntelService';
import { LEASE_TTL_S, cycleSlot, recoverySlot } from '@/domain/tradingIntel/autopilotLease';
import {
  myHolderId, readAutopilotLease, readDeskRunnerHealth, releaseAutopilotLease, tryAcquireAutopilotLease, type LeaseRow, type DeskRunnerHealth,
} from '@/infrastructure/persistence/autopilotLeaseStore';
import { loadSetting, saveSetting } from '@/infrastructure/persistence/userSettingsService';
import { accountSupportsSymbol, isAlpaca } from '@/infrastructure/gateways/metaApiService';
import { ownedByAlpaca } from '@/infrastructure/gateways/alpacaService';
import { tradablePairsForAccount } from '@/infrastructure/gateways/metaApiSymbolResolver';
import { runTradingResearch, buildCallLlmFromSlots, buildBeslissingCallLlm } from '@/application/tradingIntel/runTradingResearch';
import { abonnementVan } from '@/domain/agentMotoren';
import { leesToewijzing } from '@/infrastructure/persistence/agentMotorenOpslag';
import { buildResearchCascade } from '@/application/tradingIntel/tradingAgentChat';
import { runDeskIntel, runDeskCompanion, type UpstreamContext } from '@/application/tradingIntel/deskAgents';
import { leesDeskFeiten, deskFeitenBlok } from '@/infrastructure/persistence/deskFeitenService';
import { DESK_AGENT_MODELS, slotsPreferring } from '@/application/tradingIntel/deskAgentModels';
import { callProvider } from '@/infrastructure/gateways/llmGateway';
import { runTradingAgent, recordUnconfirmedDecision, buildStrategySeries } from '@/application/tradingIntel/tradingAgentEngine';
import { schrijfAlgoVolgendeDag } from '@/application/obsidian/agentLes';
import { fetchTradeableSnapshot, probeerBrokerPrijs } from '@/infrastructure/gateways/marketDataService';
import { magDureCyclus } from '@/domain/tradingIntel/brokerPricedCycle';
import { computeStrategySignal, DISTINCT_STRATEGIES, type StrategyId } from '@/application/tradingIntel/strategySignals';
import { manageOpenPositions } from '@/application/tradingIntel/positionManager';
import { rankStrategiesForPair, recordLedgerBacktest } from '@/infrastructure/persistence/tradingLedgerService';
import { reconcileLiveTrades } from '@/application/tradingIntel/liveTradeReconciler';
import { runBacktest } from '@/application/tradingIntel/backtestEngine';
import { backtestVectorbt, vectorbtSignal, backtestNautilus, nautilusSignal, backtestTradingAgents, tradingAgentsSignal, backtestKronos, kronosSignal, frameworksStatus } from '@/infrastructure/gateways/axeCoreApiService';
import { frameworkOf } from '@/domain/tradingIntel/strategyColors';
import type { MetaApiConfig } from '@/infrastructure/gateways/metaApiService';
import { toEngineInterval } from '@/domain/tradingIntel/timeframes';
import { accountlessFallbackAllowed, autopilotAccountRefusal, NO_ACCOUNT_ENABLED, UPCOMERS_INSTANT_REFUSAL } from '@/domain/tradingIntel/autopilotAccountGuard';
import { accountConfig, tradeableAccounts, accountLabel, accountRun, getAccounts, accountEnvironment, accountFrameworkSettings } from '@/infrastructure/persistence/tradingAccountsService';
import { STRATEGY_CAPABILITIES, selectLiveStrategy, type AssetKind } from '@/domain/tradingIntel/frameworkEligibility';
import { canonicalPairId, pairSpec } from '@/domain/tradingIntel/pairRegistry';
import type { FrameworkId } from '@/domain/tradingIntel/strategyColors';
import { runDecisionFunnel, loadLastFunnelRun, type FunnelVote } from '@/application/tradingIntel/runDecisionFunnel';
import { listIntelReports } from '@/infrastructure/persistence/tradingIntelService';
import { moetResearchDraaien } from '@/domain/tradingIntel/researchVers';
import {
  emptyCycle, withStage, type CycleRecord,
} from '@/domain/tradingIntel/cycleJournal';
import { saveCycleRecord } from '@/application/tradingIntel/cycleJournalService';
import { maybeRunAlgoLoop, recordCycleRoles } from '@/application/tradingIntel/algoLoopService';
import type { RoleInputs } from '@/domain/tradingIntel/algoLoop/roles';
import { opDekkingGesorteerd } from '@/domain/tradingIntel/scanCoverage';
import { magZelftestDraaien, volgendeZelftestStempel } from '@/domain/tradingIntel/selfTestGate';
import type { CycleAccountResult } from '@/domain/tradingIntel/cycleJournal';
import { refreshTradingAgents } from '@/infrastructure/gateways/axeCoreApiService';
import { syncTradingObsidian } from '@/infrastructure/persistence/tradingObsidianMemory';
import { meldActiviteit } from '@/shared/axeActiviteit';

const KEY_ENABLED = 'axe_trading_autopilot_enabled';
const KEY_INTERVAL_MIN = 'axe_trading_autopilot_interval_min';
const KEY_LAST_RUN = 'axe_trading_autopilot_last_run';
const KEY_LAST_RESULT = 'axe_trading_autopilot_last_result';
const KEY_ACTIVE_STRATEGY = 'axe_trading_active_strategy';
const KEY_SCAN_ALL_PAIRS = 'axe_trading_scan_all_pairs';
const KEY_LAST_SELFTEST = 'axe_trading_last_selftest';

/** Self-test cadence — backtest every watchlist pair × strategy this often so
 *  the ledger has fresh priors without hammering the data feed every cycle. */
const SELFTEST_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** Bars per self-test backtest — one page, enough for a prior, light on the feed. */
const SELFTEST_BARS = 1000;

const DEFAULT_INTERVAL_MIN = 15;
const MIN_INTERVAL_MIN = 5;
const DEFAULT_SYMBOL = 'XAUUSD';
const DEFAULT_STRATEGY: StrategyId = 'mean-reversion';

/** What the algo reaches for when the ledger has nothing at all to say.
 *  Owned by the algo, unreachable from the UI — see strategyForSymbol. */
const ALGO_FALLBACK_STRATEGY: StrategyId = 'trend-follow';

/**
 * Timeframes the algo may choose between, and its fallback.
 *
 * Everything used to run at h1 because selfTestPairs said so — one hard-coded
 * string decided the timeframe for every pair and every strategy, which meant
 * "which timeframe works here" was a question the system could not even ask.
 * Same shape of mistake as the single global strategy: a choice frozen into a
 * constant looks like a decision until you go looking for who made it.
 *
 * Kept to four. Each one multiplies the self-test matrix by its own count
 * (pairs x strategies x timeframes), and m5 on a research cycle that runs every
 * few minutes is noise rather than signal.
 */
const ALGO_TIMEFRAMES = ['m15', 'h1', 'h4', 'd1'] as const;
const ALGO_FALLBACK_TIMEFRAME = 'h1';


// Kept separate from useTradingDeskState.ts's COMMON_PAIRS (same list) —
// application/ must not import from presentation/ (no-restricted-imports).
//
// This is now only the FALLBACK. The real universe comes from the broker (see
// scanUniverse below) so AXE looks at what this account can actually trade,
// not at a list someone typed once. Silver was the tell: XAGUSD sat in here,
// was traded, and still never earned a ledger row.
const SCAN_UNIVERSE = [
  'XAUUSD', 'XAGUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'NZDUSD', 'USDCAD',
  'BTCUSD', 'ETHUSD', 'US30', 'US500', 'NAS100', 'GER40', 'UK100', 'WTIUSD',
] as const;

/** Broker symbol list, cached — see scanUniverse(). */
const KEY_BROKER_SYMBOLS = 'axe_trading_broker_symbols';
const KEY_BROKER_SYMBOLS_AT = 'axe_trading_broker_symbols_at';
const SYMBOLS_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every instrument this account can trade, refreshed daily.
 *
 * Deliberately feeds the SCREEN and not the watchlist. The watchlist gets a
 * full research + decision cycle per symbol per run; pouring a broker's entire
 * catalogue into it would mean hundreds of those back to back, which is how
 * this project spent an evening hammering its own database into the ground.
 * The screen is bars plus arithmetic — cheap enough to run over everything,
 * and MAX_SCAN_FLAGGED still caps how many earn the expensive treatment.
 *
 * Cached for a day: a broker's instrument list does not change hour to hour,
 * and this must not become another background call that never stops.
 */
async function scanUniverse(): Promise<string[]> {
  const cachedAt = await loadSetting<number>(KEY_BROKER_SYMBOLS_AT, 0);
  const cached = await loadSetting<string[]>(KEY_BROKER_SYMBOLS, []);
  if (cached.length && Date.now() - cachedAt < SYMBOLS_TTL_MS) return cached;

  // The union of what the registry can name AND some connected account can
  // actually trade — canonical AXE ids, resolved to each broker's own ticker
  // at order time.
  //
  // This used to be the broker's raw catalogue. On MetaQuotes-Demo that is
  // 12.524 entries, nearly all of them single US equity tickers (A, AA, AAA),
  // which is not a universe an FX/metals/index algo should be screening — and
  // it came from ONE account, so the list did not even describe the other one.
  // Measured 2026-08-21 the registry resolves 22 real markets across the two
  // accounts, 17 of them on both.
  // Every enabled account's catalogue, unioned. This needed its own getter
  // back when tradeableAccounts() hid single accounts behind a threshold;
  // now that the threshold is gone there is one list and one question.
  const accounts = await tradeableAccounts().catch(() => [] as MetaApiConfig[]);
  const union = new Set<string>();
  /* Per account bijhouden WAT hij voert, niet alleen dat het bestaat.
     De unie zegt "iemand kan dit"; voor de volgorde is "hoevelen" de vraag. */
  const catalogi = new Map<string, ReadonlySet<string>>();
  for (const account of accounts) {
    const pairs = await tradablePairsForAccount({
      token: account.token, accountId: account.accountId, region: account.region,
      provider: account.provider, stockUniverse: account.stockUniverse,
    }).catch(() => [] as string[]);
    for (const p of pairs) union.add(p);
    if (pairs.length) catalogi.set(account.accountId, new Set(pairs));
  }

  if (!union.size) {
    // No account answered. Keep the last good list, and the hand-written one
    // beneath it — a lookup failure must not shrink the algo's world.
    console.warn('[autopilot] no account could report a symbol list');
    return cached.length ? cached : [...SCAN_UNIVERSE];
  }

  /* BREEDST GEDRAGEN EERST.
   *
   * De cyclus doet zijn dure werk (research, desk lanes, trechter) PER SYMBOOL
   * en waaiert daarna pas uit over de accounts -- dus een symbool dat maar één
   * account voert kost een volledige ronde en levert vier keer een overslaan.
   *
   * Gemeten op het journaal van 9 september, 8 cycli over 5 accounts: van de 40
   * account-uitkomsten waren er 21 een overslaan (52%) en 0 een order. Op US30,
   * NAS100 en US2000 sloegen steeds 4 van de 5 over -- indices die alleen OANDA
   * voert.
   *
   * Dit verkleint de lijst niet en sluit niets uit; het zet alleen de paren die
   * iedereen kan verhandelen vooraan in de rotatie. Alleen symbolen die NUL
   * accounts voeren vallen weg, en daar is per definitie geen uitkomst mogelijk.
   * Antwoordde geen enkele broker, dan blijft de volgorde zoals hij was. */
  const symbols = opDekkingGesorteerd([...union], catalogi);
  await saveSetting(KEY_BROKER_SYMBOLS, symbols);
  await saveSetting(KEY_BROKER_SYMBOLS_AT, Date.now());
  console.info(`[autopilot] scan universe: ${symbols.length} pairs across ${accounts.length} account(s), breedst gedragen eerst`);
  return symbols;
}

// How many instruments the cheap screen may EXAMINE in one cycle.
//
// The universe now comes from the broker and can run to hundreds. cheapScreen
// fetches a market snapshot per symbol, so walking the whole catalogue every
// cycle would be hundreds of MetaAPI calls a run — and MetaAPI is the service
// that answers "The quota has been exceeded" when pushed. Widening the view
// must not mean recreating, against the broker, the same self-inflicted load
// that was just taken off Supabase.
//
// So each cycle examines a window and the window moves on (see scanOffset).
// Nothing is skipped, it is just spread over several cycles instead of
// demanded all at once.
const MAX_SCAN_EXAMINED = 40;
const KEY_SCAN_OFFSET = 'axe_trading_scan_offset';

// Caps how many extra (non-watchlist) pairs get the expensive research+
// decision cycle in one run, regardless of how many the screen flags.
// Was 6, sized for a screen that could only ever flag pairs matching one
// strategy. Now that every strategy gets a look, more pairs legitimately
// qualify — and the whole universe is 17, so this is a real widening without
// becoming "research everything, every cycle".
const MAX_SCAN_FLAGGED = 10;

/**
 * The flagged cap, divided by how many accounts will each be asked.
 *
 * MAX_SCAN_FLAGGED was chosen when there was one account. runOnEveryAccount
 * then made the expensive half of the cycle run once PER ACCOUNT, so enabling
 * a second and third silently turned "10 decisions a cycle" into 30 — every
 * six minutes, against the service whose refusal reads "The quota has been
 * exceeded."
 *
 * Measured 2026-08-24 with three accounts enabled: the autopilot's own stored
 * result was a row of `No broker price for X (got "synthetic")`. The price
 * lookups were being refused, and the engine correctly declined to trade on a
 * substitute feed rather than price a trade off a book that would not fill it.
 *
 * So the budget is the TOTAL, not the per-account figure. Adding an account
 * spreads the same spend instead of multiplying it. Never below 2: one
 * account should not reduce the whole cycle to a single pair.
 */
export function flaggedBudget(accountCount: number): number {
  return Math.max(2, Math.floor(MAX_SCAN_FLAGGED / Math.max(1, accountCount)));
}

export async function getScanAllPairs(): Promise<boolean> {
  return loadSetting(KEY_SCAN_ALL_PAIRS, false);
}

export async function setScanAllPairs(on: boolean): Promise<void> {
  await saveSetting(KEY_SCAN_ALL_PAIRS, on);
}

/**
 * The Chart/Strategies tab's picker used to be pure local React state —
 * autopilot runs completely outside that component tree (it fires from
 * axeBootstrap's background loop, not from anything mounted), so it never
 * knew which strategy was selected and always used the generic SMA/RSI
 * blend regardless of what the picker showed. Persisted here so both the
 * UI and this loop read the same value.
 */
export async function getActiveStrategy(): Promise<StrategyId> {
  return loadSetting<StrategyId>(KEY_ACTIVE_STRATEGY, DEFAULT_STRATEGY);
}

export async function setActiveStrategySetting(strategy: StrategyId): Promise<void> {
  await saveSetting(KEY_ACTIVE_STRATEGY, strategy);
}

export interface AutopilotStatus {
  enabled: boolean;
  intervalMin: number;
  lastRunAt: string | null;
  lastResult: string | null;
  running: boolean;
  /** Wanneer de volgende cyclus due is (laatste start + interval), of null als hij nooit liep. */
  nextDueAt: string | null;
  /** Deze instantie, zoals ze in de lease heet ('desktop:…', 'vps:…'). */
  instance: string;
  /** Wie de cyclus het laatst claimde, en tot wanneer; null = geen lease-tabel of nog nooit. */
  lease: LeaseRow | null;
  /** Waarom deze instantie de laatste tik niet draaide, als dat zo was. */
  lastSkip: string | null;
  /** De headless runner (Mac mini/VPS): zijn laatste tik, of null als die er nooit was. */
  runner: DeskRunnerHealth | null;
}

// Re-entrancy guard: a cycle across N watchlist symbols can outlast the
// 1-minute check interval, and starting a second one on top would double
// up broker calls and CrewAI runs for the same tick.
let cycleInFlight = false;
/** Waarom de laatste tik van déze instantie niets draaide (lease bezet, fout). */
let lastSkip: string | null = null;

export async function isAutopilotEnabled(): Promise<boolean> {
  return loadSetting(KEY_ENABLED, false);
}

export async function setAutopilotEnabled(enabled: boolean): Promise<void> {
  await saveSetting(KEY_ENABLED, enabled);
  if (enabled) {
    // Arm-now behavior: don't make the user wait a full interval for the
    // first cycle after flipping the switch on.
    await saveSetting(KEY_LAST_RUN, null);
  }
}

export async function getAutopilotIntervalMin(): Promise<number> {
  return loadSetting(KEY_INTERVAL_MIN, DEFAULT_INTERVAL_MIN);
}

export async function setAutopilotIntervalMin(min: number): Promise<void> {
  await saveSetting(KEY_INTERVAL_MIN, Math.max(MIN_INTERVAL_MIN, Math.round(min)));
}

export async function getAutopilotStatus(): Promise<AutopilotStatus> {
  const [enabled, intervalMin, lastRunAt, lastResult] = await Promise.all([
    isAutopilotEnabled(),
    getAutopilotIntervalMin(),
    loadSetting<string | null>(KEY_LAST_RUN, null),
    loadSetting<string | null>(KEY_LAST_RESULT, null),
  ]);
  const [lease, runner] = await Promise.all([
    readAutopilotLease().catch(() => null),
    readDeskRunnerHealth().catch(() => null),
  ]);
  const nextDueAt = lastRunAt ? new Date(Date.parse(lastRunAt) + intervalMin * 60_000).toISOString() : null;
  return {
    enabled, intervalMin, lastRunAt, lastResult, running: cycleInFlight,
    nextDueAt, instance: myHolderId(), lease, lastSkip, runner,
  };
}

/**
 * The slice of the universe this cycle looks at, and where the next cycle
 * should pick up.
 *
 * Rotates ALWAYS, not only when the universe outgrows the window. The old
 * condition was `universe.length > MAX_SCAN_EXAMINED`: with a 30-pair
 * watchlist and a window of 40 that is false, so the offset was never
 * advanced and every cycle walked the same 30 in the same order. The screen
 * stops as soon as it has filled its budget, so it always stopped on the same
 * first few — which is exactly the complaint that the same pairs get traded
 * forever while the rest are never looked at.
 *
 * The step is the budget, not the window: the budget is how many actually get
 * looked at before the loop breaks, so stepping by the window would skip the
 * pairs the last cycle never reached.
 */
export function nextScanWindow(
  universe: string[],
  storedOffset: number,
  budget: number,
): { window: string[]; nextOffset: number } {
  const len = universe.length;
  if (!len) return { window: [], nextOffset: 0 };
  // A stored offset outlives the watchlist that produced it, so it can be
  // stale, negative or missing by the time it is read back.
  const start = Number.isFinite(storedOffset) ? Math.trunc(storedOffset) : 0;
  const offset = ((start % len) + len) % len;
  const take = Math.min(MAX_SCAN_EXAMINED, len);
  const window = Array.from({ length: take }, (_, k) => universe[(offset + k) % len]);
  const step = Math.max(1, Math.trunc(budget) || 1);
  return { window, nextOffset: (offset + step) % len };
}

/**
 * Cheap technical-only screen across the full pair universe — one price
 * snapshot + one signal computation per symbol, no CrewAI research and no
 * full agent decision cycle. Deciding which pairs beyond the watchlist are
 * worth the expensive research+decision cycle this way, instead of running
 * that on all 17 pairs every single cycle, is what makes "learn from
 * everything" viable without multiplying CrewAI/VPS load 17x per tick.
 */
async function cheapScreen(exclude: Set<string>): Promise<string[]> {
  const flagged: string[] = [];
  const universe = await scanUniverse();

  const storedOffset = await loadSetting<number>(KEY_SCAN_OFFSET, 0);

  // Read once, outside the loop: the cap depends on how many accounts each
  // flagged pair will be run against, not on the pair.
  const budget = flaggedBudget(
    (await tradeableAccounts().catch(() => [] as MetaApiConfig[])).length || 1,
  );

  const { window, nextOffset } = nextScanWindow(universe, storedOffset, budget);
  if (universe.length) await saveSetting(KEY_SCAN_OFFSET, nextOffset);

  for (const symbol of window) {
    if (exclude.has(symbol)) continue;
    if (flagged.length >= budget) break;
    try {
      // BACKGROUND, because the screen is enrichment and was outbidding the
      // decisions it exists to feed.
      //
      // Measured 2026-08-21: with the universe widened to 22 pairs, one cycle
      // asked for up to 40 snapshots here at trade priority, against a window
      // of 25 calls a minute. The decisions behind it then came back "The
      // quota has been exceeded" (US30, BTCUSD) or fell all the way through to
      // synthetic and were refused (USDJPY, USDCHF, NZDUSD) — pairs both
      // brokers carry and both accounts could have traded.
      //
      // Same shape as the self-test starving the trading cycle, and the same
      // answer: work that only makes the next decision sharper must yield to
      // the decision being made now. Finding fewer candidates costs a look;
      // losing the pair's price costs the trade.
      const snap = await fetchTradeableSnapshot(symbol, 'h1', { priority: 'background' });
      if (snap.bars.length < 60) continue;
      const series = buildStrategySeries(snap.bars);
      const i = series.closes.length - 1;
      // Ask every strategy, not just the active one.
      //
      // This ran a single strategy — whatever getActiveStrategy() returned,
      // which is one global setting — across all 17 pairs. So a pair was only
      // ever noticed if THAT strategy happened to fire on it right now, and a
      // pair where something else had a clear edge stayed invisible.
      //
      // Measured 2026-08-19: the ledger holds 12 strategies per pair and
      // already knew volumetric-ob was the strongest on BTCUSD (+0.132%),
      // while the active strategy was mean-reversion (+0.018%) — and that one
      // strategy was also the only lens the screen looked through. Five pairs
      // had ever been reached. Silver was traded and never even got a row.
      //
      // Flagging on ANY strategy firing costs nothing extra: the bars are
      // already fetched, and this is arithmetic on arrays in memory. Which
      // strategy then actually trades the pair is the ledger's decision, not
      // this screen's — this only decides what is worth a closer look.
      const fires = [...DISTINCT_STRATEGIES].some(
        (candidate: StrategyId) => computeStrategySignal(candidate, series, i) !== 'hold',
      );
      if (fires) flagged.push(symbol);
    } catch (e) {
      console.warn(`[autopilot] cheap screen failed for ${symbol}:`, e);
    }
  }
  return flagged;
}


async function autopilotSymbols(): Promise<string[]> {
  // The watchlist itself must never be the thing that stops trading.
  let base: string[];
  try {
    const watch = await listWatchlist();
    const tickers = Array.from(new Set(watch.map(w => {
      const raw = w.ticker.trim().toUpperCase();
      return raw ? (canonicalPairId(raw) ?? raw) : '';
    }).filter(Boolean)));
    base = tickers.length ? tickers : [DEFAULT_SYMBOL];
  } catch (e) {
    console.warn('[autopilot] watchlist unreadable, falling back to the default symbol:', e);
    base = [DEFAULT_SYMBOL];
  }
  if (!(await getScanAllPairs().catch(() => false))) return base;
  // No strategy argument any more. cheapScreen used to be handed the globally
  // selected one and flag only pairs where THAT fired; it now asks every
  // strategy, so passing the UI's choice in here was the last thread by which
  // clicking a card could still steer the algo.
  // The screen is an ENRICHMENT, and it was able to kill the cycle.
  //
  // cheapScreen walks the broker's whole instrument list for bars, which is
  // exactly the call MetaAPI rate-limits. When it threw "The quota has been
  // exceeded", runAutopilotCycle died here -- before a single symbol was
  // considered, before manageOpenPositions' results were used, and before
  // KEY_LAST_RESULT was written. Measured 2026-08-20: last_run advancing every
  // cycle (13:38 today) while last_result sat frozen at 2026-08-19 18:14 with
  // "cycle error - The quota has been exceeded", and no trade opened for a day
  // while the desk still read "Autopilot ON, next in ~14m".
  //
  // Finding fewer candidates is a smaller loss than trading nothing, so a
  // failed screen now degrades to the watchlist instead of taking the cycle
  // down with it.
  try {
    const flagged = await cheapScreen(new Set(base));
    return prioritiseByFunnel([...base, ...flagged]);
  } catch (e) {
    console.warn('[autopilot] pair screen failed, trading the watchlist only:', e);
    return prioritiseByFunnel(base);
  }
}

/**
 * Put the funnel's finalists first, without dropping anything.
 *
 * The six-phase funnel ranks the whole board down to the two or three pairs
 * worth the risk (domain/tradingIntel/decisionFunnel.ts). Its answer belongs
 * at the front of the queue: with a scan budget that only reaches part of the
 * universe each cycle, order IS selection — whatever is late in the list may
 * never be looked at.
 *
 * It reorders and never filters. A funnel that has not run yet, or that ran
 * badly, must not be able to stop the desk trading; the worst case here is the
 * order the cycle would have used anyway.
 *
 * Reads the PREVIOUS run rather than awaiting a new one, for the same reason
 * the trade-mode lookup is non-blocking: a ranking that delays the trade it is
 * ranking has cost more than it saved. The fresh run is kicked off by the
 * cycle itself and lands in time for the next one.
 */
async function prioritiseByFunnel(symbols: string[]): Promise<string[]> {
  try {
    const run = await loadLastFunnelRun();
    if (!run?.finalists?.length) return symbols;
    const finalists = run.finalists.filter((f: string) => symbols.includes(f));
    if (!finalists.length) return symbols;
    const rest = symbols.filter(s => !finalists.includes(s));
    return [...finalists, ...rest];
  } catch {
    return symbols;
  }
}


const KEY_TA_LAST_REFRESH = 'axe_trading_ta_last_refresh';
/** A full multi-agent debate is expensive; once every two hours is plenty for
 *  an engine whose cache lives a day. */
const TA_REFRESH_INTERVAL_MS = 2 * 60 * 60 * 1000;

/**
 * Make TradingAgents actually hold its debate.
 *
 * Its /signal endpoint only reads a cache, and nothing in the app ever filled
 * it: every call came back `stale: "no decision cached yet"` with a flat hold,
 * so the Frameworks tab read "No entries yet" for an engine that was installed
 * and answering the whole time.
 *
 * Never awaited, and interval-gated on top: one debate takes minutes and the
 * server caps it at 240 seconds. Trading must never wait for a second opinion.
 */
function refreshTradingAgentsInBackground(): void {
  void (async () => {
    try {
      const last = await loadSetting<string | null>(KEY_TA_LAST_REFRESH, null);
      if (last && Date.now() - Date.parse(last) < TA_REFRESH_INTERVAL_MS) return;
      await saveSetting(KEY_TA_LAST_REFRESH, new Date().toISOString());

      // One symbol per pass, rotating with the scan, so the cache fills out
      // over time instead of spending an hour on the same pair.
      const symbols = await autopilotSymbols().catch(() => [] as string[]);
      const symbol = symbols[0];
      if (!symbol) return;

      const r = await refreshTradingAgents(symbol, '1h');
      if (!r?.ok) {
        // Surfaced, not swallowed: measured 2026-08-25 this answers
        // "GroqException — `tool calling` is not supported with this model",
        // because the VPS runs AXE_TA_PROVIDER=litellm against groq/compound
        // while the engine's own default is local Ollama. That is a one-line
        // env fix on the box, and it will stay invisible until someone reads
        // this line.
        console.warn(`[autopilot] TradingAgents refresh for ${symbol} failed:`, r?.error);
      }
    } catch (e) {
      console.warn('[autopilot] TradingAgents refresh failed:', e);
    }
  })();
}

/**
 * Rank the whole board for the NEXT cycle. Fire-and-forget on purpose.
 *
 * Never awaited: this walks every pair in the registry for candles, and the
 * one thing this file has learned the hard way is that enrichment must yield
 * to the decision being made now.
 */
function refreshFunnelInBackground(): void {
  void (async () => {
    try {
      const reports = await listIntelReports().catch(() => []);
      const votes: Record<string, FunnelVote> = {};
      for (const r of reports) {
        const t = r.ticker?.trim().toUpperCase();
        if (!t || votes[t]) continue; // newest-first, so the first wins
        const sig = String(r.signal ?? '').toLowerCase();
        votes[t] = {
          signal: sig === 'buy' ? 'buy' : sig === 'sell' ? 'sell' : 'hold',
          confidence: typeof r.confidence === 'number' ? r.confidence : 0.5,
        };
      }
      await runDecisionFunnel({ votes });
    } catch (e) {
      console.warn('[autopilot] funnel refresh failed:', e);
    }
  })();
}

/**
 * Which strategy to trade THIS pair with — the agent's own per-pair choice.
 * Reads the (pair × strategy) ledger: once a strategy has a real track record
 * (or a self-test prior) for this pair, the best-performing one is used;
 * before any data exists it falls back to the user's globally-selected
 * strategy, so a fresh install still behaves predictably.
 */
/**
 * Of een VPS-engine er is, volgens /frameworks/status. Tien minuten bewaard:
 * de status verandert bij een deploy, niet per cyclus. Onbereikbaar = null,
 * "niet te zeggen" — en dan dingen alleen de engines mee die dat altijd deden.
 */
let engineHealthCache: { at: number; map: Record<string, boolean> } | null = null;
async function engineHealth(): Promise<Record<string, boolean> | null> {
  if (engineHealthCache && Date.now() - engineHealthCache.at < 10 * 60_000) return engineHealthCache.map;
  try {
    const st = await frameworksStatus();
    if (!st?.ok) return null;
    const map = Object.fromEntries(Object.entries(st.frameworks ?? {}).map(([k, v]) => [k, Boolean((v as { installed?: boolean })?.installed)]));
    engineHealthCache = { at: Date.now(), map };
    return map;
  } catch {
    return null;
  }
}

/** Per-pair strategy — any implemented, live-capable strategy of any framework
 *  that frameworkEligibility admits for THIS account, ranked by the ledger
 *  under this account's evidence policy. Returns a plain string since a
 *  framework name isn't a StrategyId, plus a note for the decision trace. */
async function strategyForSymbol(
  symbol: string,
  run = 'run-1',
  /** Welk live-bewijs dit account mag gebruiken (evidence.ts). Een funded/live
   *  account rangschikt alleen op live/funded uitkomsten en backtest-priors,
   *  nooit op wat een strategie op papier of demo deed. */
  evidence: EvidencePolicy = ALL_EVIDENCE,
  /** Welke frameworks dit account live toestaat; weggelaten = AXE + vectorbt. */
  accountFrameworks: { liveFrameworks?: FrameworkId[]; allowPartialCoverage?: boolean } = {},
): Promise<{ strategy: string; timeframe: string; selection: string }> {
  try {
    // Alle geïmplementeerde strategieën met een live signaal — ook nt:, kr: en
    // ta:. Wie daarvan echt mag meedingen, beslist frameworkEligibility per
    // (strategie, timeframe, instrument, account); de ranking alleen niet meer.
    const candidates = STRATEGY_CAPABILITIES.filter(c => c.implemented && c.liveSignal).map(c => c.id);
    const ranked = await rankStrategiesForPair(symbol, candidates, [...ALGO_TIMEFRAMES], run, evidence);
    const picked = selectLiveStrategy({
      ranked,
      asset: (pairSpec(symbol)?.kind ?? null) as AssetKind | null,
      health: await engineHealth(),
      account: accountFrameworks,
      evidenceLabel: evidence.label,
    });
    if (picked) return { strategy: picked.strategy, timeframe: picked.timeframe, selection: picked.selection };
  } catch (e) {
    console.warn(`[autopilot] per-pair strategy pick failed for ${symbol}:`, e);
  }
  // Last resort only — and NOT the strategy selected in the UI.
  //
  // This used to return getActiveStrategy(), the single global setting behind
  // the strategy cards. So clicking a card to run a backtest also decided what
  // the algo traded with, everywhere, on every pair with no ledger history.
  // Luka's backtests kept naming mean-reversion, he clicked it, and the live
  // record then showed why that was the wrong conclusion: 55 trades on BTCUSD,
  // 15 won, -15.8%, while volumetric-ob sat at 14 wins from 15 trades untouched.
  //
  // The cards are now his backtesting bench and nothing more. What the algo
  // trades is decided by the ledger, per pair.
  return {
    strategy: ALGO_FALLBACK_STRATEGY, timeframe: ALGO_FALLBACK_TIMEFRAME,
    selection: `${ALGO_FALLBACK_STRATEGY}@${ALGO_FALLBACK_TIMEFRAME} — fallback: ranking unavailable`,
  };
}

/**
 * Run the decision once per account marked for trading.
 *
 * Sequential, and the whole decision is repeated rather than the order being
 * mirrored: sizing reads that account's equity, and the circuit breaker reads
 * that account's drawdown, so an account near its limit has to be able to
 * refuse a trade another account takes. That is the difference between three
 * accounts and one account copied three times, and on a prop account it is the
 * difference that ends the challenge.
 *
 * One enabled account runs exactly once, WITH that account passed explicitly —
 * which is what makes trading a single account on its own possible. Only when
 * no account is enabled at all does this fall back to the account-less path
 * and let the caller use whatever single config is configured.
 */

/**
 * One framework signal per (symbol, strategy, timeframe) per cycle.
 *
 * The choice of strategy moved inside the account fan-out so each round can
 * rank on its own record. Without this cache that would ask the VPS engine
 * once per ACCOUNT instead of once per pair — three identical questions when
 * all three accounts are in the same round, on the calls this project keeps
 * getting throttled for. Cleared at the top of every cycle, because a signal
 * is only true for the bar it was computed on.
 */
const frameworkSignalCache = new Map<string, 'buy' | 'sell' | 'hold'>();

function clearFrameworkSignals(): void {
  frameworkSignalCache.clear();
}

async function frameworkSignalFor(
  symbol: string, strategy: string, timeframe: string,
): Promise<'buy' | 'sell' | 'hold'> {
  const key = `${symbol}:${strategy}:${timeframe}`;
  const hit = frameworkSignalCache.get(key);
  if (hit) return hit;

  let sig: 'buy' | 'sell' | 'hold' = 'hold';
  // Ask the engine that OWNS this strategy.
  //
  // This used to call vectorbtSignal for anything with a colon in its name,
  // back when vectorbt was the only framework. A nt: strategy sent there
  // returns a signals map that simply has no such key, so sig stayed 'hold'
  // and the strategy never traded once — while the ledger went on ranking it
  // first and the Frameworks tab went on calling it wired.
  const fw = frameworkOf(strategy);
  const ask = fw === 'nt' ? nautilusSignal : fw === 'vbt' ? vectorbtSignal : fw === 'ta' ? tradingAgentsSignal : fw === 'kr' ? kronosSignal : null;
  if (!ask) {
    console.warn(`[autopilot] no engine owns ${strategy} — holding`);
  } else {
    try {
      // The timeframe the ledger picked, not a fixed one — otherwise a
      // framework strategy chosen FOR h4 would still be signalled on h1.
      // The engines speak TwelveData's dialect; the ledger and the chart speak
      // MT5's. Passing the canonical name straight through is what filed every
      // framework prior under a timeframe nothing else used.
      const r = await ask(symbol, toEngineInterval(timeframe));
      if (r?.ok && r.signals?.[strategy]) sig = r.signals[strategy];
    } catch (e) {
      console.warn(`[autopilot] ${fw} signal failed for ${symbol}/${strategy}:`, e);
    }
  }
  frameworkSignalCache.set(key, sig);
  return sig;
}

/**
 * Fan the decision out, and keep WHAT EACH ACCOUNT DID as data, not prose.
 *
 * This used to return only a joined string. CycleRecord has an `accounts` field
 * for exactly this, and measured 2026-08-27 it was empty in all 96 stored
 * records — the field existed, emptyCycle initialised it, and nothing ever
 * assigned it. So the journal could say a cycle ran and never say whether an
 * order was placed, refused, or skipped, which is precisely the question the
 * feedback loop has to answer.
 *
 * The string stays: it is what the status line shows, and it reads better than
 * a table. The structured rows are what can be counted later.
 */
async function runOnEveryAccount(
  symbol: string,
  run: (base: { account?: MetaApiConfig; run: string }) => Promise<{
    message?: string;
    decision: { action: string; confidence?: number };
    tradeId?: string;
    error?: string;
    blockedByRisk?: string;
  }>,
  /** Narrow the fan-out to one account — the per-account "run now" button.
   *  Deliberately not filtered by `enabled`: running one account on its own is
   *  exactly the case where the others are switched off. */
  only?: MetaApiConfig,
): Promise<{ message: string; accounts: CycleAccountResult[] }> {
  const rows: CycleAccountResult[] = [];
  const accounts = only ? [only] : await tradeableAccounts().catch(() => [] as MetaApiConfig[]);
  if (!accounts.length) {
    // 3 dec: twee accounts opgeslagen, beide uit, en het "actieve" was een live
    // Upcomers Instant. Het pad zonder account handelt de actieve config, dus
    // "alles uit" betekende "handel Upcomers". Alleen terugvallen als er nooit
    // een lijst was; kon de lijst niet gelezen worden, dan ook niet.
    const stored = await getAccounts().then(s => s.accounts.length).catch(() => null);
    if (!accountlessFallbackAllowed(stored)) {
      rows.push({
        accountId: 'none', label: 'No account',
        action: 'skipped', confidence: null, orderId: null, refusedBecause: NO_ACCOUNT_ENABLED,
      });
      return { message: NO_ACCOUNT_ENABLED, accounts: rows };
    }
    // No account configured at all: the single-account path, and run-1 by
    // definition — there is no second round without a second account.
    const r = await run({ run: 'run-1' });
    rows.push({
      accountId: 'paper', label: 'Paper book',
      action: r.decision.action, confidence: r.decision.confidence ?? null,
      orderId: r.tradeId ?? null,
      refusedBecause: r.error ?? r.blockedByRisk ?? null,
    });
    return { message: r.message ?? r.decision.action, accounts: rows };
  }
  const parts: string[] = [];
  // Aandelen van een Alpaca-account blijven bij Alpaca — zie ownedByAlpaca.
  const alpacaSymbol = ownedByAlpaca(symbol, accounts, s => pairSpec(s) != null);
  for (const account of accounts) {
    const label = await accountLabel(account.accountId).catch(() => account.accountId.slice(0, 8));

    const geweigerd = autopilotAccountRefusal({ label });
    if (geweigerd) {
      parts.push(`${label}: ${geweigerd}`);
      rows.push({
        accountId: account.accountId, label,
        action: 'skipped', confidence: null, orderId: null, refusedBecause: geweigerd,
      });
      continue;
    }

    // Ask the broker for a market it does not carry and MetaAPI counts it as a
    // NotFoundError; enough of those and it throttles the whole subscription
    // with "The quota has been exceeded". MT5 has no BTCUSD, OANDA has no
    // XAUUSD, and the autopilot was asking both for both every cycle. Skipping
    // is not a degradation — the order could never have filled.
    const supported = alpacaSymbol && !isAlpaca(account)
      ? false
      : await accountSupportsSymbol(account, symbol).catch(() => true);
    if (!supported) {
      const why = alpacaSymbol && !isAlpaca(account)
        ? `${symbol} is traded on the Alpaca account, not as a CFD here`
        : `${symbol} not offered by this broker`;
      parts.push(`${label}: ${why}`);
      // A skip is an outcome. Left out of the record it reads as though the
      // account was never asked, which is the one reading that is wrong.
      rows.push({
        accountId: account.accountId, label,
        action: 'skipped', confidence: null, orderId: null, refusedBecause: why,
      });
      continue;
    }

    try {
      const r = await run({ account, run: await accountRun(account.accountId).catch(() => 'run-1') });
      parts.push(`${label}: ${r.message ?? r.decision.action}`);
      rows.push({
        accountId: account.accountId, label,
        action: r.decision.action, confidence: r.decision.confidence ?? null,
        // An order id is the only proof a fill happened; the action alone says
        // what was decided, not what the broker did with it.
        orderId: r.tradeId ?? null,
        refusedBecause: r.error ?? r.blockedByRisk ?? null,
      });
    } catch (e) {
      // One account failing must not stop the others — that is the whole point
      // of them being separate accounts.
      //
      // The message alone is not enough, and this one cost five rounds to
      // learn. "The quota has been exceeded." was read as a rate limit and
      // answered with pacing, per-subscription bucketing, caching and priority
      // — none of which helped, because it was never about call volume. The
      // broker's own words, once an order finally reached it, were: "you are
      // trying to access too many unexisting or undeployed trading accounts …
      // check your logs for NotFoundError". A wrong account id, not a ceiling.
      // So the origin travels with the error from here on: a message that does
      // not say where it came from will be mis-attributed, confidently, for as
      // long as you let it.
      const msg = e instanceof Error ? e.message : String(e);
      const frame = e instanceof Error && e.stack
        ? (e.stack.split('\n')[1] ?? '').trim().replace(/^at\s+/, '').slice(0, 90)
        : '';
      const line = `${msg}${frame ? ` [raised in ${frame}]` : ''}`;
      parts.push(`${label}: ${line}`);
      rows.push({
        accountId: account.accountId, label,
        action: 'error', confidence: null, orderId: null, refusedBecause: line,
      });
    }
  }
  return { message: parts.join(' | '), accounts: rows };
}

/**
 * How long fresh research may take before the cycle moves on without it.
 *
 * Measured 2026-08-21: symbol bursts eight minutes apart, with nothing written
 * in between — one `runTradingResearch` call per symbol, unbounded, grinding
 * through a provider cascade in which Gemini, Anthropic, OpenAI, Groq and
 * Ollama were all failing. At eight minutes a symbol, a cycle covering ~16
 * pairs across two accounts takes hours against a fifteen-minute interval, so
 * the loop can never catch up and most pairs are never reached at all.
 *
 * Yesterday's intel is worth far more than today's stalled cycle: the agent
 * already scores off the latest COMPLETED report and already tolerates a
 * failed research call, so a timeout lands on a path that exists.
 */
const RESEARCH_DEADLINE_MS = 45_000;

/**
 * How long Intel and Companion may each take before the cycle trades without them.
 *
 * Shorter than research's 45s on purpose: research is the lane the score reads
 * directly from a stored report, so waiting for it buys something concrete.
 * These two contribute through team memory, and a handoff that arrives after
 * the decision was made is worth nothing to that decision — it is better to
 * lose the lane for this cycle and keep the cycle on schedule.
 */
const DESK_LANE_DEADLINE_MS = 30_000;

/**
 * Intel and Companion, in the loop rather than behind a button.
 *
 * Both agents existed and both worked, but `runDeskIntel` and
 * `runDeskCompanion` were only ever called from BrainTab's lane buttons. The
 * autopilot ran Research and then went straight to the trade, so two of the
 * four agents never touched a live decision — you could watch the pipeline
 * light up by hand and still be trading on a two-lane desk.
 *
 * Nothing is passed to the trading agent directly, and that is deliberate.
 * Each lane ends by writing its HANDOFF line with `rememberForTeam`, which
 * lands in the global namespace; `recall('axe_trader')` reads its own
 * namespace PLUS global, and `buildTradingAgentContext` is rebuilt on every
 * run. So running them here, before the trade, is what puts their conclusions
 * in front of the decision — through the channel that already existed, in the
 * same cycle rather than one behind.
 *
 * Each lane gets its own model (Intel and Companion are meant to disagree; the
 * same model twice is one opinion in two voices) but falls back through the
 * autopilot's own cascade, which ends on Ollama and cannot be revoked. A lane
 * going quiet because one key ran out would put us back where we started.
 */
interface DeskRead {
  /** One line for the cycle summary. */
  line: string;
  /** What each lane actually concluded, for the trade decision itself. */
  intel: string | null;
  companion: string | null;
  /**
   * Wat het bureau gemeten heeft — correlatie en gebeurtenisimpact.
   *
   * Eén keer per cyclus gelezen en meegedragen, niet per lane opnieuw. Het is
   * een Supabase-regel en geen LSE-aanroep, maar drie lanes die hetzelfde feit
   * apart ophalen kunnen alsnog drie verschillende versies te pakken krijgen
   * als de hartslag er tussendoor komt.
   */
  feiten: string | null;
}

async function runDeskLanes(symbol: string, thesis: string | null): Promise<DeskRead> {
  const cascade = buildResearchCascade();
  const callFor = (which: 'intel' | 'companion') => buildCallLlmFromSlots(
    slotsPreferring(cascade, DESK_AGENT_MODELS[which]),
    (slot, msgs) => callProvider(
      slot as Parameters<typeof callProvider>[0],
      msgs as Parameters<typeof callProvider>[1],
    ),
  );

  const bounded = async <T,>(label: string, work: Promise<T>): Promise<T | null> => {
    const timedOut = Symbol('timeout');
    try {
      const outcome = await Promise.race([
        work,
        new Promise(resolve => setTimeout(() => resolve(timedOut), DESK_LANE_DEADLINE_MS)),
      ]);
      if (outcome === timedOut) {
        console.warn(`[autopilot] ${label} for ${symbol} exceeded ${DESK_LANE_DEADLINE_MS / 1000}s — trading without it`);
        return null;
      }
      return outcome as T;
    } catch (e) {
      console.warn(`[autopilot] ${label} failed for ${symbol}:`, e);
      return null;
    }
  };

  // Sequential, because the order IS the pipeline: Companion is the second
  // opinion on what Intel just said. Running them together would give two
  // first opinions and lose the disagreement that makes the pair worth having.
  // Wat het bureau zelf al gemeten heeft. Faalt dit, dan zegt deskFeitenBlok
  // dat er niets gemeten is — en dat is een ander bericht dan stilte.
  const feiten = deskFeitenBlok(await leesDeskFeiten().catch(() => []), Date.now(), symbol);

  const up: UpstreamContext = { research: thesis, deskFeiten: feiten };
  const intel = await bounded('intel read', runDeskIntel(symbol, callFor('intel'), up));
  const companion = await bounded(
    'companion read',
    runDeskCompanion(symbol, callFor('companion'), { ...up, intel: intel?.detail ?? null }),
  );

  const parts = [
    intel ? `intel ${intel.rowsSeen}r/${intel.sourceAge}` : 'intel —',
    companion ? `companion ${companion.rowsSeen}r/${companion.sourceAge}` : 'companion —',
  ];
  // The handoff line, not the whole read: it is the sentence each lane wrote
  // FOR the next agent, which is exactly what the trade decision should carry.
  return {
    line: parts.join(' · '),
    intel: intel?.headline ?? null,
    companion: companion?.headline ?? null,
    feiten,
  };
}

async function stampRoles(
  journal: CycleRecord,
  input: {
    symbol: string;
    priceSource: string | null;
    lastBarTime: string | null;
    receivedAt: string | null;
    lastClose: number | null;
    accountEnv: RoleInputs['accountEnv'];
    signal: RoleInputs['signal'];
    fillTime: string | null;
    liveOrderAttempted: boolean;
  },
): Promise<CycleRecord> {
  const roles = await recordCycleRoles({
    nowMs: Date.now(),
    symbol: input.symbol,
    priceSource: input.priceSource,
    lastBarTime: input.lastBarTime,
    receivedAt: input.receivedAt,
    lastClose: input.lastClose,
    barsOrdered: true,
    accountEnv: input.accountEnv,
    signal: input.signal,
    signalBarTime: input.lastBarTime,
    usedClosedBarOnly: true,
    stopDefined: true,
    riskIncludesCosts: true,
    dailyLossBreached: false,
    fillTime: input.fillTime,
    fillPrice: input.lastClose,
    liveOrderAttempted: input.liveOrderAttempted,
  }).catch(() => []);
  return { ...journal, roles };
}

async function runOneSymbol(gevraagd: string, only?: MetaApiConfig): Promise<string> {
  // DJ30 is US30 in het register. Zonder deze stap draait de watchlist twee
  // cycli voor dezelfde markt, en mist OANDA's US30-prijs.
  const symbol = canonicalPairId(gevraagd.trim().toUpperCase()) || gevraagd.trim().toUpperCase();
  // What research concluded, carried forward to the lanes that read it.
  let thesis: string | null = null;

  // THE CYCLE'S OWN RECORD, written forward as it goes.
  //
  // Saved after every stage rather than at the end, because a cycle that dies
  // halfway is the one worth reading and a journal of completed runs cannot
  // see it. See domain/tradingIntel/cycleJournal.ts.
  let journal: CycleRecord = emptyCycle(symbol);
  const note = async (
    id: Parameters<typeof withStage>[1]['id'],
    status: 'ok' | 'empty' | 'failed',
    headline: string,
    detail?: string,
  ) => {
    journal = withStage(journal, { id, status, headline, detail, at: new Date().toISOString() });
    await saveCycleRecord(journal).catch(() => undefined);
  };

  /* ── Geen dure ronde voor een symbool dat niemand kan verhandelen ────────
   *
   * Hieronder draaien research, de desk lanes en de trechter PER SYMBOOL, en
   * pas dáárna waaiert runOnEveryAccount uit over de accounts en slaat over wat
   * een broker niet voert. Voor een symbool dat geen enkel account voert is dat
   * een volledige ronde -- een LLM-cascade, twee desk lanes, een trechter --
   * met een uitkomst die op voorhand vaststaat.
   *
   * Gemeten op het cyclusjournaal van 9 september, 8 cycli over 5 accounts: 21
   * van de 40 account-uitkomsten waren een overslaan, 0 waren een order. De
   * watchlist is ETHUSD, NAS100, US30, DJ30, BTCUSD en XAUUSD -- alleen die
   * laatste wordt door alle vijf gevoerd.
   *
   * Dit verwijdert niets uit de watchlist: die is van Luka, en een paar dat
   * vandaag nergens te verhandelen is kan morgen bij een nieuw account wél
   * kunnen. Het stopt alleen de uitgave, en schrijft op WAAROM -- anders leest
   * een cyclus zonder order als "het algoritme vond niets", terwijl het
   * antwoord "geen van je brokers voert dit" is.
   *
   * Een fout in de catalogus-opvraging telt als "wel voeren": niet kunnen
   * kijken is geen reden om te stoppen met handelen. */
  {
    const kandidaten = only
      ? [only]
      : await tradeableAccounts().catch(() => [] as MetaApiConfig[]);
    if (kandidaten.length) {
      let dragers = 0;
      for (const account of kandidaten) {
        if (await accountSupportsSymbol(account, symbol).catch(() => true)) dragers += 1;
      }
      if (dragers === 0) {
        const waarom = only
          ? `${symbol} not offered by this broker`
          : `no connected broker offers ${symbol}`;
        await note('funnel', 'empty', waarom,
          'Cycle stopped before research — an order could never have filled.');
        return `${symbol}: ${waarom}`;
      }
    }
  }

  /* ── Geen research zonder brokerprijs ────────────────────────────────────
   *
   * De catalogus-check hierboven zegt "iemand noemt dit paar". Dat is niet
   * hetzelfde als "iemand kan het prijzen". Gemeten 23 september: US30,
   * DJ30, NAS100, BTCUSD en XAUUSD kwamen door (catalogus of lege lookup
   * telt als ja), research liep tot 45s, en élke account-vraag faalde op
   * `got "lse"` / `got "binance:…"`. assertTradeable weigerde terecht —
   * te laat.
   *
   * Eén MetaAPI-kandelaanvraag is goedkoper dan een LLM-cascade. Lukt die
   * niet, dan stopt de ronde hier. LSE blijft voor de grafiek. */
  const koers = await probeerBrokerPrijs(symbol, 'h1', { priority: 'trade' });
  const priceSource = koers?.source ?? null;
  const lastClose = koers?.last ?? null;
  const receivedAt = koers?.fetchedAt ?? null;
  const lastBar = koers?.bars?.length ? koers.bars[koers.bars.length - 1] : null;
  const lastBarTime = lastBar ? new Date(lastBar.t).toISOString() : receivedAt;
  if (!magDureCyclus(koers)) {
      const waarom = `no broker price for ${symbol}`;
      await note('funnel', 'empty', waarom,
        'Cycle stopped before research — no connected account could broker-price this symbol.');
      // Research blijft uit (geen LSE/Binance-fill). Het besluit wél: HOLD,
      // in het ene journaal, zonder order. Anders tikt de lease en blijft
      // DecisionLog leeg — gemeten 4 okt, vijf paren, nul sporen.
      const recorded = await recordUnconfirmedDecision({
        symbol,
        reason: waarom,
        account: only,
        autoExecute: false,
      });
      journal = {
        ...journal,
        accounts: [{
          accountId: only?.accountId ?? 'unconfirmed',
          label: only ? await accountLabel(only.accountId).catch(() => only.accountId.slice(0, 8)) : 'Unconfirmed account',
          action: recorded.decision.action,
          confidence: recorded.decision.confidence ?? null,
          orderId: recorded.tradeId ?? null,
          refusedBecause: recorded.blockedByRisk ?? waarom,
        }],
        endedAt: new Date().toISOString(),
      };
      await note('execution', 'empty', recorded.message || waarom,
        'Account not confirmed — decision recorded, no order sent.');
      journal = await stampRoles(journal, {
        symbol, priceSource, lastBarTime, receivedAt, lastClose,
        accountEnv: 'unknown', signal: 'hold', fillTime: null, liveOrderAttempted: false,
      });
      await saveCycleRecord(journal).catch(() => undefined);
      return `${symbol}: ${recorded.message || waarom}`;
  }

  // Fresh intel every cycle — the agent scores off whatever the latest
  // completed report says, so a stale one defeats the point of running
  // on a schedule at all. Bounded, because a slow provider must not be able
  // to spend the whole cycle on one symbol.
  //
  // Hooguit één onderzoek per symbool per uur, en nooit twee tegelijk: zie
  // domain/tradingIntel/researchVers.ts. De cyclus zelf loopt gewoon door op
  // het laatste afgeronde rapport.
  const researchBesluit = moetResearchDraaien(
    await listIntelReports().catch(() => []), symbol, Date.now(),
  );
  if (!researchBesluit.draaien) {
    const r = researchBesluit.rapport;
    if (researchBesluit.reden === 'vers') thesis = r.thesis ?? null;
    await note('research', 'ok',
      researchBesluit.reden === 'vers'
        ? `Rapport van ${Math.round((Date.now() - Date.parse(r.updatedAt)) / 60_000)} min geleden gebruikt`
        : 'Vorig onderzoek loopt nog',
      'Geen nieuw onderzoek: hooguit één per symbool per uur.');
  } else try {
    // Hand research the SAME provider cascade the chat box uses.
    //
    // This called runTradingResearch with no callLlm, so a failed CrewAI run
    // fell through to heuristicAgent — a canned line ("Desk ETHUSD: balanced —
    // no full size until tape + catalyst align") that the score then weighted
    // as though a desk had written it. Measured 2026-08-21: not one report had
    // completed in three days, and the "Intel SELL 61%" behind every XAUUSD
    // decision came from a thesis dated 11 August.
    //
    // The cascade walks every configured slot and ends on Ollama, which cannot
    // be revoked. That is what makes a dead primary a slower answer instead of
    // a silent stop.
    const cascade = buildResearchCascade();
    const callLlm = buildCallLlmFromSlots(
      cascade,
      (slot, msgs) => callProvider(
        slot as Parameters<typeof callProvider>[0],
        msgs as Parameters<typeof callProvider>[1],
      ),
    );
    const timedOut = Symbol('timeout');
    // Alleen de eindbeslissing mag het abonnement van de Trading Agent
    // (Instellingen → Motoren per agent); de elf rollen hierboven blijven op sleutels.
    const callLlmBeslissing = buildBeslissingCallLlm(
      cascade,
      abonnementVan(leesToewijzing(), 'trading'),
      (slot, msgs) => callProvider(
        slot as Parameters<typeof callProvider>[0],
        msgs as Parameters<typeof callProvider>[1],
      ),
    );
    const outcome = await Promise.race([
      runTradingResearch({ ticker: symbol, callLlm, callLlmBeslissing }),
      new Promise(resolve => setTimeout(() => resolve(timedOut), RESEARCH_DEADLINE_MS)),
    ]);
    if (outcome === timedOut) {
      await note('research', 'empty',
        `Timed out after ${RESEARCH_DEADLINE_MS / 1000}s`,
        'Deciding on the last completed report instead.');
      console.warn(
        `[autopilot] research for ${symbol} exceeded ${RESEARCH_DEADLINE_MS / 1000}s — ` +
        `deciding on the last completed report instead`,
      );
    } else {
      thesis = (outcome as Awaited<ReturnType<typeof runTradingResearch>>).thesis ?? null;
    }
  } catch (e) {
    console.warn(`[autopilot] research failed for ${symbol}:`, e);
  }

  // Lanes two and three, before the trade — see runDeskLanes for why running
  // them here is what puts their handoffs in front of this cycle's decision.
  // Never fatal: a desk that cannot reach a feed still has to be able to trade.
  let deskLine = '';
  // Declared without an initialiser: it is assigned inside the try below, and
  // seeding it to null first is a value nothing ever reads.
  let deskRead: DeskRead | undefined;

  try {
    deskRead = await runDeskLanes(symbol, thesis);
    deskLine = deskRead.line;
    await note('intel', deskRead.intel ? 'ok' : 'empty',
      deskRead.intel ?? 'Intel produced no read this cycle', deskRead.line);
    await note('companion', deskRead.companion ? 'ok' : 'empty',
      deskRead.companion ?? 'Companion produced no read this cycle', deskRead.line);
  } catch (e) {
    console.warn(`[autopilot] desk lanes failed for ${symbol}:`, e);
  }

  try {
    // The funnel's view of the whole board, so a pair that never got here can
    // be shown to have been considered and why it was dropped.
    try {
      const funnel = await loadLastFunnelRun();
      if (funnel) {
        journal = {
          ...journal,
          verdicts: funnel.outcomes.map(o => ({
            pairId: o.pairId, passed: o.passed, droppedAt: o.droppedAt, reason: o.reason,
          })),
          finalists: funnel.finalists,
        };
        await note('funnel', funnel.outcomes.length ? 'ok' : 'empty',
          `${funnel.outcomes.length} judged → ${funnel.finalists.length} finalist(s)`,
          funnel.phases.map(p => `${p.title}: ${p.inCount}→${p.outCount}${p.status === 'unavailable' ? ' (unavailable)' : ''}`).join(' · '));
      } else {
        await note('funnel', 'empty', 'No ranking available for this cycle yet');
      }
    } catch {
      await note('funnel', 'failed', 'Ranking could not be read');
    }

    // THE STRATEGY IS CHOSEN PER ACCOUNT, NOT PER PAIR.
    //
    // It used to be picked once, above the fan-out, and handed to every
    // account. That is what made three accounts one opinion: the same ledger
    // row, the same choice, three times — and it is why four identical gold
    // longs went on at once on 2026-08-26.
    //
    // Now each account ranks within its OWN round, so a new round can prefer a
    // different strategy on the same pair while the control keeps doing what
    // it did. When every account is in the same round they still agree, and
    // the framework-signal cache means agreeing costs one engine call, not
    // three.
    const chosen: string[] = [];
    const fanned = await runOnEveryAccount(symbol, async ({ account, run }) => {
      const envInfo = account ? await accountEnvironment(account.accountId).catch(() => null) : null;
      const fwSettings = account ? await accountFrameworkSettings(account.accountId).catch(() => ({})) : {};
      const { strategy, timeframe, selection } = await strategyForSymbol(symbol, run, evidencePolicyFor(envInfo?.env), fwSettings);
      chosen.push(`${run}:${strategy}@${timeframe}`);

      if (strategy.includes(':')) {
        const sig = await frameworkSignalFor(symbol, strategy, timeframe);
        return runTradingAgent({
          account, symbol, autoExecute: true, run, selection,
      // THE ARROW HAS TO CARRY SOMETHING.
      //
      // runTradingAgent has taken `upstream` since the desk lanes were added,
      // with a comment explaining that a handoff left only in shared memory
      // sits unranked among thousands of rows and is truncated out before it
      // is read. This call site never passed it. Measured 2026-08-27 across 45
      // decision traces: "Neither lane produced a read for this symbol this
      // cycle" in all 45 — while axe_intel and axe_companion were writing to
      // memory every single cycle. Both lanes ran, cost their API calls, and
      // could not have changed one decision.
      upstream: { intel: deskRead?.intel ?? null, companion: deskRead?.companion ?? null, deskFeiten: deskRead?.feiten ?? null },
          strategySignalOverride: sig, strategyName: strategy, timeframe,
        });
      }
      return runTradingAgent({
        account, symbol, autoExecute: true, run, selection,
        upstream: { intel: deskRead?.intel ?? null, companion: deskRead?.companion ?? null, deskFeiten: deskRead?.feiten ?? null },
        strategy: strategy as StrategyId, timeframe,
      });
    }, only);
    const result = fanned.message;
    journal = { ...journal, accounts: fanned.accounts };

    // One line when every round agreed, the differences spelled out when they
    // did not — which is the whole reason the rounds exist.
    const distinct = [...new Set(chosen)];
    const strategyLine = distinct.length === 1
      ? distinct[0].replace(/^run-\d+:/, '')
      : distinct.join(' | ');
    journal = { ...journal, strategy: strategyLine, timeframe: null };
    await note('strategy', 'ok', strategyLine,
      distinct.length === 1
        ? 'Chosen from the ledger for this round, not from the strategy cards.'
        : 'Rounds disagreed — each ranked on its own record.');

    await note('execution', result ? 'ok' : 'empty', result || 'No account acted');
    if (result) meldActiviteit({ doelen: ['trading', '/trading-intel'], label: `AXE Algo · ${symbol}: ${result.slice(0, 56)}`, kleur: '#fbbf24' });
    journal = { ...journal, endedAt: new Date().toISOString() };
    {
      const env = only
        ? await accountEnvironment(only.accountId).catch(() => ({ env: null as 'live' | 'demo' | null }))
        : { env: null as 'live' | 'demo' | null };
      const act = journal.accounts[0]?.action;
      const filled = journal.accounts.find(a => a.orderId);
      journal = await stampRoles(journal, {
        symbol, priceSource, lastBarTime, receivedAt, lastClose,
        accountEnv: env.env === 'live' ? 'live' : env.env === 'demo' ? 'demo' : 'unknown',
        signal: act === 'buy' || act === 'sell' || act === 'hold' ? act : 'hold',
        fillTime: filled ? new Date().toISOString() : null,
        liveOrderAttempted: false,
      });
    }
    await saveCycleRecord(journal).catch(() => undefined);
    return `${symbol}: ${strategyLine}${deskLine ? ` · ${deskLine}` : ''} · ${result}`;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // The record survives the failure, and says where it happened.
    await note('execution', 'failed', msg).catch(() => undefined);
    journal = { ...journal, endedAt: new Date().toISOString() };
    journal = await stampRoles(journal, {
      symbol, priceSource, lastBarTime, receivedAt, lastClose,
      accountEnv: 'unknown', signal: 'hold', fillTime: null, liveOrderAttempted: false,
    }).catch(() => journal);
    await saveCycleRecord(journal).catch(() => undefined);
    console.warn(`[autopilot] agent cycle failed for ${symbol}:`, e);
    return `${symbol}: cycle error — ${msg}`;
  }
}

/**
 * Self-test: interval-gated backtest of every watchlist pair × distinct
 * strategy, written into the ledger as each pair×strategy's "prior". This is
 * how the agent "tests strategies itself" — so per-pair selection has real,
 * data-driven priors before enough live trades accumulate, and the ledger keeps
 * a fresh read on what backtests well where. Non-blocking and gated so it never
 * competes with the actual trading cycle more than once every SELFTEST_INTERVAL.
 */
async function watchlistPairs(): Promise<string[]> {
  const watch = await listWatchlist();
  const pairs = Array.from(new Set(watch.map(w => w.ticker.trim().toUpperCase()).filter(Boolean)));
  return pairs.length ? pairs : [DEFAULT_SYMBOL];
}

/**
 * Run the full self-test for the given pairs and write every result into the
 * ledger as that (pair × strategy)'s prior. Two engines feed the SAME ledger:
 *   1. AXE Algo's own distinct strategies (runBacktest / TS engine).
 *   2. vectorbt's clean vbt:* strategies (isolated venv on the VPS).
 * They compete on equal footing — the framework-agnostic "what works where"
 * brain then ranks them per pair. This is how a framework "plugs in": as more
 * candidates in the same ledger, not a new brain.
 */
export async function selfTestPairs(pairs: string[]): Promise<number> {
  const strategies = [...DISTINCT_STRATEGIES];
  /* Hoeveel voorkennis er daadwerkelijk in het ledger is geland.
     Zonder dit getal is "de zelftest heeft gedraaid" niet te onderscheiden van
     "de zelftest heeft iets opgeleverd", en dat verschil is precies waar het
     twee dagen stilstond: gemeten 10 september liep hij om 07:17, stempelde
     zijn slot, en schreef geen enkele regel. */
  let geschreven = 0;
  for (const pair of pairs) {
    // ── AXE Algo's own strategies ──
    for (const strategy of strategies) {
      // Every timeframe, not just h1. A strategy can be an edge on h4 and noise
      // on m15, and testing one timeframe made that difference invisible —
      // the ledger then ranked strategies as if the timeframe were settled.
      for (const timeframe of ALGO_TIMEFRAMES) {
        try {
          const res = await runBacktest({ symbol: pair, strategy, timeframe, limit: SELFTEST_BARS });
          if (!res.ok) continue;
          const r = res.result;
          geschreven += 1;
          await recordLedgerBacktest({
            pair, strategy,
            backtest: {
              netReturnPct: r.netReturnPct,
              winRate: r.winRate,
              profitFactor: Number.isFinite(r.profitFactor) ? r.profitFactor : 99,
              trades: r.totalTrades,
              timeframe,
              bars: r.candleCount,
              at: new Date().toISOString(),
            },
          });
        } catch (e) {
          console.warn(`[autopilot] self-test failed for ${pair}/${strategy}/${timeframe}:`, e);
        }
      }
    }
    // Kronos, once, at h1 — the timeframe its twelve-bar horizon is tuned for.
    //
    // Once and not four times for a plain cost reason, the same one that keeps
    // TradingAgents to a single call: this is a sampled transformer forecast
    // per walk-forward step on a CPU box, measured at ~12s each. Forty steps is
    // about eight minutes for one pair; running it across every timeframe would
    // put a self-test into the hours and starve the trading cycle sharing that
    // machine. One honest row beats four that never finish.
    try {
      const kr = await backtestKronos(pair, toEngineInterval('h1'));
      if (kr?.ok && kr.strategies) {
        for (const [strategy, st] of Object.entries(kr.strategies)) {
          if (!st || st.error || !Number.isFinite(st.netReturnPct)) continue;
          geschreven += 1;
          await recordLedgerBacktest({
            pair, strategy,
            backtest: {
              netReturnPct: st.netReturnPct,
              winRate: st.winRate,
              profitFactor: Number.isFinite(st.profitFactor) ? st.profitFactor : 99,
              trades: st.trades,
              timeframe: 'h1',
              bars: kr.bars,
              at: new Date().toISOString(),
            },
          });
        }
      }
    } catch (e) {
      console.warn(`[autopilot] kronos self-test failed for ${pair}:`, e);
    }

    // ── Framework strategies (VPS engines) ──
    //
    // Every timeframe, exactly like AXE's own strategies above. This used to
    // run once at a hard-coded hour, which meant a framework could only ever
    // be selected for h1 no matter how much better it was on h4 -- the same
    // frozen-constant mistake as the single global strategy before it, one
    // level down.
    //
    // Measured on the box before widening it: a full Nautilus run over 800
    // bars and four strategies takes ~1s, so two engines across four
    // timeframes is about 8 seconds per pair on a self-test that runs twice a
    // day. There was no cost reason to keep it pinned.
    // TradingAgents, once, at d1 only.
    //
    // Not a cost dodge: the firm reasons about fundamentals, news and sentiment
    // with a multi-day horizon, and its own recommendation carries a
    // time_horizon_days. Asking it what to do on a 15-minute candle would be
    // asking a question it does not answer, and the ledger would then rank the
    // nonsense against real m15 rows. One engine call per pair, at the only
    // timeframe where its output means anything.
    try {
      const ta = await backtestTradingAgents(pair, toEngineInterval('d1'));
      if (ta?.ok && ta.strategies) {
        for (const [strategy, st] of Object.entries(ta.strategies)) {
          if (!st || st.error || !Number.isFinite(st.netReturnPct)) continue;
          geschreven += 1;
          await recordLedgerBacktest({
            pair, strategy,
            backtest: {
              netReturnPct: st.netReturnPct,
              winRate: st.winRate,
              profitFactor: Number.isFinite(st.profitFactor) ? st.profitFactor : 99,
              trades: st.trades,
              timeframe: 'd1',
              bars: ta.bars,
              at: new Date().toISOString(),
            },
          });
        }
      }
    } catch (e) {
      console.warn(`[autopilot] tradingagents self-test failed for ${pair}:`, e);
    }

    for (const timeframe of ALGO_TIMEFRAMES) {
      const interval = toEngineInterval(timeframe);
      for (const [label, run] of [
        ['vectorbt', () => backtestVectorbt(pair, interval, SELFTEST_BARS)],
        ['nautilus', () => backtestNautilus(pair, interval, SELFTEST_BARS)],
      ] as const) {
        try {
          const res = await run();
          if (res?.ok && res.strategies) {
            for (const [strategy, st] of Object.entries(res.strategies)) {
              if (!st || st.error || !Number.isFinite(st.netReturnPct)) continue;
              geschreven += 1;
              await recordLedgerBacktest({
                pair, strategy,
                backtest: {
                  netReturnPct: st.netReturnPct,
                  winRate: st.winRate,
                  profitFactor: Number.isFinite(st.profitFactor) ? st.profitFactor : 99,
                  trades: st.trades,
                  // Canonical, not the engine's dialect — see timeframes.ts.
                  timeframe,
                  bars: res.bars,
                  at: new Date().toISOString(),
                },
              });
            }
          }
        } catch (e) {
          // An engine that is not installed answers 503. That is a normal state
          // for a framework nobody has deployed yet, not a reason to abandon
          // the pair, the timeframe, or the other engine.
          console.warn(`[autopilot] ${label} self-test failed for ${pair} @ ${timeframe}:`, e);
        }
      }
    }
  }

  return geschreven;

  // The vault sync used to be the last statement of this function. It ran only
  // inside the twice-daily self-test, AFTER a full backtest sweep, and
  // maybeSelfTest() stamps its interval gate BEFORE calling in — so every sweep
  // that died on the quota error both skipped the sync and re-armed the gate
  // for another twelve hours. Measured 2026-08-21: 4.489 trading records in
  // global_memory and 0 notes under Trading/ in the vault, ever. It now runs
  // from the cycle, where it does not sit behind the most failure-prone step.

}

/** Interval-gated background self-test (called each cycle). */
/** How many pairs one self-test run may cover. See selfTestUniverse(). */
const MAX_SELFTEST_PAIRS = 6;
const KEY_SELFTEST_OFFSET = 'axe_trading_selftest_offset';

/**
 * The pairs the ledger gets priors for — every pair AXE can actually trade,
 * not just the watchlist.
 *
 * The ledger is what decides which strategy and which timeframe a pair is
 * traded with. It only ever learned about the watchlist, so on 2026-08-21 it
 * held rows for five pairs — ETHUSD, BTCUSD, XAUUSD, NAS100, US30 — while the
 * screen was looking at twenty-two. On every other pair rankStrategiesForPair
 * had nothing to rank, so the "choice" of strategy and timeframe was an
 * exploration pick that never accumulated evidence. That is why the desk showed
 * BTCUSD and AUDUSD and almost nothing else: he was not choosing badly, he had
 * nothing to choose from.
 *
 * Rotating window rather than one big sweep, the same idiom cheapScreen uses:
 * pairs x 8 strategies x 4 timeframes plus three engine calls is heavy, and
 * this runs on the same MetaAPI meter live trading needs. Six pairs per run,
 * twice a day, wraps a twenty-two pair universe in about two days and then
 * keeps every pair refreshed. Nothing is skipped; it is spread.
 */
async function selfTestUniverse(): Promise<string[]> {
  const watch = await watchlistPairs();
  let universe = watch;
  try {
    const accounts = await tradeableAccounts();
    const supported = new Set<string>();
    for (const account of accounts) {
      for (const p of await tradablePairsForAccount(account)) supported.add(p);
    }
    // Watchlist first — those are the pairs Luka actually asked to follow —
    // then everything either broker can trade.
    if (supported.size) universe = Array.from(new Set([...watch, ...supported]));
  } catch (e) {
    console.warn('[autopilot] tradeable universe unavailable, self-testing the watchlist only:', e);
  }
  if (universe.length <= MAX_SELFTEST_PAIRS) return universe;

  const offset = (await loadSetting<number>(KEY_SELFTEST_OFFSET, 0)) % universe.length;
  const window = Array.from(
    { length: MAX_SELFTEST_PAIRS },
    (_, k) => universe[(offset + k) % universe.length],
  );
  await saveSetting(KEY_SELFTEST_OFFSET, (offset + MAX_SELFTEST_PAIRS) % universe.length);
  console.info(`[autopilot] self-test window: ${window.join(', ')} (of ${universe.length} tradeable)`);
  return window;
}

export async function maybeSelfTest(): Promise<void> {
  const last = await loadSetting<string | null>(KEY_LAST_SELFTEST, null);
  if (!magZelftestDraaien(last, Date.now(), SELFTEST_INTERVAL_MS)) return;

  /* Het slot gaat dicht VOORDAT de sweep begint, en dat hoort ook zo: een
     mislukking mag geen reden zijn om een zware sweep meteen opnieuw te
     proberen. Maar een sweep die NIETS oplevert is iets anders dan een sweep
     die het geprobeerd heeft -- en twaalf uur stilte is dan geen bescherming
     maar een blinde vlek.
     Gemeten 10 september: de zelftest liep om 07:17, stempelde, en schreef geen
     enkele ledger-regel. Het ledger stond daardoor sinds 8 september stil,
     terwijl de instelling zei dat hij die ochtend nog gedraaid had. Van buiten
     is dat niet te onderscheiden van "er viel niets te leren". */
  await saveSetting(KEY_LAST_SELFTEST, new Date().toISOString());
  const geschreven = await selfTestPairs(await selfTestUniverse()).catch(() => 0);
  if (geschreven === 0) {
    console.warn('[autopilot] zelftest leverde geen enkele ledger-regel op — opnieuw over een uur');
  }
  // De regel zelf staat puur in domain/tradingIntel/selfTestGate.ts, met tests.
  await saveSetting(KEY_LAST_SELFTEST, volgendeZelftestStempel(geschreven));
}

/** Force a self-test right now (bypasses the interval gate) — wired to the
 *  "Run self-test" button so the ledger fills on demand. */
export async function runSelfTestNow(pairs?: string[]): Promise<void> {
  await saveSetting(KEY_LAST_SELFTEST, new Date().toISOString());
  await selfTestPairs(pairs && pairs.length ? pairs : await watchlistPairs());
}

/** One full cycle: manage open positions first (protect profit / early exits),
 *  then run research + a decision per symbol. Shared by the scheduled loop and
 *  the manual "run now" so both get the same behavior. */
/**
 * Mag deze cyclus überhaupt iets handelen? Nee als er een accountlijst is en
 * elk account uit staat of door autopilotAccountRefusal geweigerd wordt (de
 * Upcomers Instant-accounts). Alleen zonder opgeslagen lijst blijft het oude
 * pad zonder account. Kon de lijst niet gelezen worden: niet handelen.
 */
async function accountsTheAutopilotMayTrade(): Promise<{ ok: true } | { ok: false; why: string }> {
  const accounts = await tradeableAccounts().catch(() => [] as MetaApiConfig[]);
  for (const account of accounts) {
    const label = await accountLabel(account.accountId).catch(() => account.accountId.slice(0, 8));
    if (!autopilotAccountRefusal({ label })) return { ok: true };
  }
  if (accounts.length) {
    return { ok: false, why: `every switched-on account is refused for the autopilot — ${UPCOMERS_INSTANT_REFUSAL}` };
  }
  const stored = await getAccounts().then(st => st.accounts.length).catch(() => null);
  return accountlessFallbackAllowed(stored) ? { ok: true } : { ok: false, why: NO_ACCOUNT_ENABLED };
}

async function runAutopilotCycle(): Promise<void> {
  await saveSetting(KEY_LAST_RUN, new Date().toISOString());

  // A framework signal is only true for the bar it was computed on, so last
  // cycle's answers must not survive into this one.
  clearFrameworkSignals();

  // Rank the board for the next cycle while this one works. Not awaited.
  refreshFunnelInBackground();
  refreshTradingAgentsInBackground();
  // Self-test in the background (interval-gated) so the ledger's per-pair
  // strategy priors stay fresh without blocking this cycle's trading.
  void maybeSelfTest().catch(() => { /* non-fatal */ });
  // Eén verbetercyclus per twaalf uur, op cached bars. Geen prijs = SKIP,
  // geen live-orders. Zie domain/tradingIntel/algoLoop.
  void maybeRunAlgoLoop().catch(() => { /* non-fatal */ });
  // Manage OPEN positions first — protect profit on trades that turned against
  // us before spending the cycle hunting new entries.
  try {
    const managed = await manageOpenPositions();
    const closed = managed.filter(m => m.closed);
    if (closed.length) {
      console.info('[autopilot] early exits:', closed.map(c => `${c.symbol} (${c.reason})`).join(' · '));
    }
  } catch (e) {
    console.warn('[autopilot] position management failed:', e);
  }

  // Learn from what actually happened, before deciding anything new.
  //
  // Everything below this line ranks strategies on their record. Until today
  // that record was backtests only: the ledger's live side had never been
  // written, because the sole caller of recordTradeOutcome() was the paper
  // book. Real trades closed at the broker and vanished.
  //
  // Running it first means a position that closed since the last cycle is
  // already in the ledger by the time strategyForSymbol() picks this cycle's
  // strategy — the loop closes within one cycle rather than one behind.
  try {
    const rec = await reconcileLiveTrades();
    if (rec.error) {
      console.warn('[autopilot] live trade reconcile failed:', rec.error);
    } else if (rec.recorded > 0) {
      console.info(
        `[autopilot] folded ${rec.recorded} closed trade(s) into the ledger` +
        (rec.unattributed ? ` (${rec.unattributed} without a strategy tag)` : ''),
      );
    }
  } catch (e) {
    // Never fatal: not knowing the outcome of yesterday's trades is a reason
    // to decide more cautiously, not a reason to stop trading.
    console.warn('[autopilot] live trade reconcile threw:', e);
  }

  // Vault sync, every cycle, on the ledger as it stands now. Cheap (one note
  // per pair, upserted by path) and — unlike its old home at the tail of the
  // self-test — not behind anything that can fail.
  try {
    const synced = await syncTradingObsidian();
    if (synced.notes) console.info(`[autopilot] vault: ${synced.notes} note(s) across ${synced.pairs} pair(s)`);
  } catch (e) {
    console.warn('[autopilot] trading Obsidian sync failed:', e);
  }

  // Whatever happens below, the desk has to be able to say what happened.
  //
  // KEY_LAST_RESULT was written only on the success path, so a cycle that threw
  // early left the previous run's text on screen indefinitely -- the one state
  // that looks identical to "nothing has gone wrong yet".
  const summaries: string[] = [];
  try {
    // Niets om op te handelen? Dan ook geen onderzoek en besluit per paar: dat
    // zijn AI-aanroepen per paar per uur, die bij de fan-out alleen "overgeslagen"
    // opleveren. De verbeterlus, zelftest en het leren hierboven lopen wel door.
    const handelbaar = await accountsTheAutopilotMayTrade();
    if (!handelbaar.ok) {
      summaries.push(handelbaar.why);
      return;
    }
    const symbols = await autopilotSymbols();
    // Sequential, not parallel — the crew run + broker calls per symbol are
    // already rate-limit-sensitive; running the watchlist concurrently would
    // multiply that pressure for no benefit.
    for (const symbol of symbols) {
      summaries.push(await runOneSymbol(symbol));
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn('[autopilot] cycle failed before finishing:', e);
    summaries.push(`cycle stopped early — ${msg}`);
  } finally {
    // A STATUS WRITE MUST NOT BE ABLE TO END THE LOOP.
    //
    // Measured 2026-08-20: the cycle finished all six symbols at 23:06:45 —
    // decisions, intel and lessons all written — and then never returned. The
    // last statement is this write, and saveSetting goes to Supabase with no
    // timeout. Worse than losing the status: runAutopilotCycle never resolves,
    // so `cycleInFlight` stays true and EVERY later tick returns early. One
    // hung write permanently stopped a 24/7 trading loop, and from outside it
    // looked exactly like an idle app.
    //
    // Bounded and swallowed. Losing the line on the desk is a cosmetic loss;
    // losing the loop is not.
    // ...but it must not swallow its own failure either, and the first version
    // of this guard did. Measured 2026-08-21: cycles ran to completion and
    // released the lock, KEY_LAST_RUN advanced every time, and KEY_LAST_RESULT
    // sat unchanged for hours — because the bounded write was `.catch(() => {})`
    // and a rejected or slow write left no trace anywhere. A frozen status line
    // is indistinguishable from an idle desk, which is the exact confusion this
    // whole investigation kept paying for.
    const text = (summaries.join(' · ') || 'cycle produced no result').slice(0, 2000);
    await schrijfAlgoVolgendeDag(summaries).catch(() => undefined);
    const timedOut = Symbol('timeout');
    const outcome = await Promise.race([
      saveSetting(KEY_LAST_RESULT, text).then(() => 'ok' as const),
      new Promise(resolve => setTimeout(() => resolve(timedOut), 10_000)),
    ]).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));

    if (outcome !== 'ok') {
      const why = outcome === timedOut ? 'timed out after 10s' : String(outcome);
      console.error(`[autopilot] status write did not land: ${why}`);
      // A short second write, so the NEXT cycle tells us which half is broken:
      // if this lands, the long value is the problem; if nothing lands, the
      // write path is. Losing the detail is survivable — losing the signal
      // that anything happened at all is what cost this project days.
      await Promise.race([
        saveSetting(
          KEY_LAST_RESULT,
          `status write failed (${why}) — cycle DID finish ${summaries.length} symbol(s) at ${new Date().toISOString()}`,
        ),
        new Promise(resolve => setTimeout(resolve, 5_000)),
      ]).catch(() => { /* genuinely nothing left to try */ });
    }
  }
}

/** Interval-gate check — cheap to call every minute; no-ops until due. */
/**
 * How long a cycle may hold the re-entrancy guard before it is presumed dead.
 *
 * `cycleInFlight` exists so two cycles cannot trade at once, which is right —
 * but a boolean that is only cleared by a `finally` is only as reliable as the
 * slowest thing inside the try. A cycle that never resolves silences the
 * autopilot forever, and nothing on screen says so.
 *
 * Generous: a full sweep across two accounts, six-plus symbols, research per
 * symbol and paced broker reads legitimately takes minutes.
 */
const CYCLE_WATCHDOG_MS = 20 * 60_000;
let cycleStartedAt = 0;

export async function maybeRunTradingAutopilot(): Promise<void> {
  if (cycleInFlight) {
    if (Date.now() - cycleStartedAt < CYCLE_WATCHDOG_MS) return;
    // Presumed dead. Releasing the guard is the lesser risk: the alternative is
    // an autopilot that is permanently off while reporting itself ON.
    console.warn('[autopilot] previous cycle exceeded the watchdog — releasing the guard');
    cycleInFlight = false;
  }
  const enabled = await isAutopilotEnabled();
  if (!enabled) return;

  const intervalMin = await getAutopilotIntervalMin();
  const last = await loadSetting<string | null>(KEY_LAST_RUN, null);
  const dueAt = last ? Date.parse(last) + intervalMin * 60_000 : 0;
  if (Date.now() < dueAt) return;

  // ÉÉN CYCLUS OVER ALLE APPARATEN. Desktop, Android en de VPS-runner lezen
  // dezelfde laatste start en zien dezelfde "due"; zonder lease draaiden ze de
  // cyclus alle drie. De slot is de due-minuut, dus dezelfde cyclus wordt ook
  // na een crash of herstart nooit twee keer uitgegeven.
  let slot = cycleSlot(last, intervalMin, Date.now());
  const claimSlot = (s: number) => tryAcquireAutopilotLease(s, LEASE_TTL_S)
    .catch((e: unknown) => ({ kind: 'error' as const, reason: e instanceof Error ? e.message : String(e) }));
  let claim = await claimSlot(slot);
  // Al uitgegeven aan een houder die dood is (lease verlopen, laatste start
  // nooit bijgewerkt)? Eén keer opnieuw met een verse slot — zie recoverySlot.
  if (claim.kind === 'held') {
    const verse = recoverySlot(slot, claim.lease, Date.now());
    if (verse != null) {
      console.warn(`[autopilot] slot ${slot} was issued to ${claim.lease.holder}, whose lease expired at ${claim.lease.expiresAt} — claiming fresh slot ${verse}`);
      slot = verse;
      claim = await claimSlot(slot);
    }
  }
  if (claim.kind === 'held') {
    lastSkip = `slot ${slot} held by ${claim.lease.holder} until ${claim.lease.expiresAt}`;
    return;
  }
  if (claim.kind === 'error') {
    // Niet weten wie de cyclus heeft is geen vrijbrief om hem zelf te draaien.
    lastSkip = `lease check failed: ${claim.reason}`;
    console.warn('[autopilot] lease check failed — not running this tick:', claim.reason);
    return;
  }
  lastSkip = claim.kind === 'unavailable' ? claim.reason : null;

  cycleInFlight = true;
  cycleStartedAt = Date.now();
  let failure: string | null = null;
  try {
    await runAutopilotCycle();
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    cycleInFlight = false;
    if (claim.kind === 'acquired') {
      await releaseAutopilotLease({
        slot, startedAt: new Date(cycleStartedAt).toISOString(), finishedAt: new Date().toISOString(),
        failure, nextDueAt: new Date(Date.now() + intervalMin * 60_000).toISOString(),
      }).catch(() => { /* de lease verloopt vanzelf */ });
    }
  }
}

/**
 * One full cycle against exactly ONE account.
 *
 * "Trade the three together" and "trade one on its own" are different
 * questions, and only the first had an answer. The per-account switches turn
 * an account off, which is not the same thing: switching two off used to make
 * the third stop being fanned out to as well (see tradeableAccounts), and even
 * with that fixed, turning two accounts off to test the third means turning
 * them back on afterwards and hoping you remembered.
 *
 * So this takes the account explicitly and leaves every switch alone. The
 * account does NOT have to be enabled — running one account on its own is
 * exactly the case where the others are the ones left running.
 *
 * It is a real cycle, not a shortcut: the same symbols, the same per-pair
 * strategy from the ledger, the same research and desk lanes. Anything less
 * would answer a different question than the fan-out does, and the two would
 * stop being comparable — which is the only reason to run one account alone.
 */
export async function runCycleForAccount(accountId: string): Promise<string> {
  const state = await getAccounts().catch(() => null);
  const found = state?.accounts.find(a => a.id === accountId || a.accountId === accountId);
  if (!found) throw new Error(`No account matches ${accountId}`);
  if (!found.token || !found.accountId) {
    throw new Error(`${found.label} has no token or account id yet`);
  }
  const account: MetaApiConfig = accountConfig(found);

  // The same guard the scheduled cycle uses, for the same reason: two cycles
  // trading at once is the one thing it exists to prevent, and a manual run is
  // still a cycle.
  if (cycleInFlight && Date.now() - cycleStartedAt < CYCLE_WATCHDOG_MS) {
    throw new Error('A cycle is already running — wait for it to finish.');
  }
  // Een andere instantie (VPS, telefoon) die nu een cyclus draait, telt ook.
  const held = await readAutopilotLease().catch(() => null);
  if (held && held.holder !== myHolderId() && Date.parse(held.expiresAt) > Date.now()) {
    throw new Error(`A cycle is running on ${held.holder} until ${held.expiresAt} — wait for it to finish.`);
  }
  cycleInFlight = true;
  cycleStartedAt = Date.now();
  try {
    const symbols = await autopilotSymbols();
    const lines: string[] = [];
    for (const symbol of symbols) {
      lines.push(await runOneSymbol(symbol, account));
    }
    const text = `${found.label} only · ${lines.join(' · ') || 'no symbols'}`.slice(0, 2000);
    // Same status line the scheduled cycle writes, so the desk shows what just
    // happened rather than the last fan-out — bounded for the same reason.
    await Promise.race([
      saveSetting(KEY_LAST_RESULT, text),
      new Promise(resolve => setTimeout(resolve, 10_000)),
    ]).catch(() => { /* cosmetic; never worth failing the run over */ });
    return text;
  } finally {
    cycleInFlight = false;
  }
}

/** Manual "run now" — bypasses the due-time check but still respects the
 *  re-entrancy guard. Used by the Agent tab's "Run cycle now" button. */
export async function runTradingAutopilotNow(): Promise<void> {
  if (cycleInFlight && Date.now() - cycleStartedAt < CYCLE_WATCHDOG_MS) return;
  cycleInFlight = true;
  cycleStartedAt = Date.now();
  try {
    await runAutopilotCycle();
  } finally {
    cycleInFlight = false;
  }
}
