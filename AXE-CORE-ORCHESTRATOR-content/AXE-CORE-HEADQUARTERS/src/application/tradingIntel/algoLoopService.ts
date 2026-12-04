/**
 * Persistentie en aansluiting van de verbeterlus.
 *
 * De poorten staan in domain/algoLoop. Hier wordt bewaard, gelezen, en één
 * cyclus gedraaid. Ontbrekende candles worden via historyService gehaald
 * (MetaAPI, daarna TwelveData) — nooit verzonnen. Live-accounts krijgen de
 * bevroren 1,5×ATR-kaart, nooit een experiment, en de lus weigert ze als
 * venue. Fills blijven in een paperboek per account; er gaat geen order
 * naar MT5 of Alpaca. Een Alpaca paper-account haalt zijn kandels bij
 * Alpaca zelf (de secret wordt pas bij die aanvraag gelezen).
 */

import { loadSetting, saveSetting } from '@/infrastructure/persistence/userSettingsService';
import { capBySize } from '@/domain/tradingIntel/boundedHistory';
import { liveVsBacktest } from '@/domain/tradingIntel/strategyLab/robustness';
import {
  BASE_RULE_CARD,
  type EvalGate, type FailureLabel, type LabBar, type RoleVerdict, type RuleCard, type SignalFn,
} from '@/domain/tradingIntel/algoLoop/types';
import { emptyJournal, decayLessons, type JournalState } from '@/domain/tradingIntel/algoLoop/journal';
import { emptyRegistry, approvePromoted, rollback, refuseLive, currentAt, paramsOf, registerCandidate, type RegistryState } from '@/domain/tradingIntel/algoLoop/promotion';
import { SealedTest, runCard } from '@/domain/tradingIntel/algoLoop/evaluator';
import { runImprovementCycle, type CycleResult, type LoopState } from '@/domain/tradingIntel/algoLoop/loop';
import { runRoles, type RoleInputs } from '@/domain/tradingIntel/algoLoop/roles';
import { mapRolesToSteps, withMonitorAndLearn, type StepVerdict } from '@/domain/tradingIntel/algoLoop/operatingLoop';
import { compareToHold, type HoldComparison, type EquityPoint } from '@/domain/tradingIntel/algoLoop/paperMonitor';
import { scanDrift, withLiveGap, referenceStats, type DriftAlarm } from '@/domain/tradingIntel/algoLoop/drift';
import { emptyPipeline, mayRetune, recordRevision, retire, retireHoldoutFail, setWeight, type PipelineState } from '@/domain/tradingIntel/algoLoop/pipeline';
import type { IdeaCard } from '@/domain/tradingIntel/algoLoop/ideaCard';
import { addWarning } from '@/domain/tradingIntel/algoLoop/ideaCard';
import {
  emptyCadence, due, fileNightly, proposeWeekly, decideWeekly, monthlyRank,
  approvedLessonLabels, markWeeklyApplied,
  type CadenceState, type WeeklyProposal,
} from '@/domain/tradingIntel/algoLoop/cadence';
import { runLadder, type LadderReport } from '@/domain/tradingIntel/algoLoop/ladder';
import { DESK_SETTINGS } from '@/domain/tradingIntel/algoLoop/deskSettings';
import {
  DEFAULT_TARGET, LOOP_FETCH_BARS, LOOP_MIN_BARS, SIMULATOR_FILL_NOTE,
  alpacaVenue, classifyAccount, internalPaperVenue, paperVenueBlocker,
  type AlgoLoopTarget, type AlgoPaperFill, type VenueCandidate,
} from '@/domain/tradingIntel/algoLoop/venue';
import { recentCycles } from '@/application/tradingIntel/cycleJournalService';
import { computeStrategySignal, type StrategyId } from '@/application/tradingIntel/strategySignals';
import { buildSeriesFromCandles } from '@/application/tradingIntel/backtestEngine';
import { getHistory } from '@/application/tradingIntel/historyService';
import { getAccounts, leesAccountsZonderToken } from '@/infrastructure/persistence/tradingAccountsService';
import { alpacaBars, alpacaUniverse } from '@/infrastructure/gateways/alpacaService';
import { LIVE_REWARD_RISK, LIVE_SL_ATR_MULTIPLE } from '@/domain/tradingIntel/strategyLab/tradePlan';
import { canonicalTimeframe } from '@/domain/tradingIntel/timeframes';
import type { AccountEnvironment } from '@/domain/tradingIntel/evidence';

const KEY = 'axe_algo_loop_state';
const KEY_LAST_RUN = 'axe_algo_loop_last_run';
const BYTE_BUDGET = 48 * 1024;
const INTERVAL_MS = 12 * 60 * 60 * 1000;

export type LoopBlocker =
  | 'no-bars'
  | 'too-short'
  | 'holdout-retired'
  | 'live-account'
  | 'alpaca-unavailable'
  | 'none';

export interface AlgoLoopLastCycle {
  verdict: CycleResult['verdict'] | 'HOLD_OUT_RETIRED' | null;
  why: string | null;
  reasons: string[];
  promotedToPaper: string | null;
  refused: string | null;
  at: string | null;
  diagnosisLabels: FailureLabel[];
  diagnosisEvidence: string | null;
  proposed: RuleCard | null;
  checks: Partial<Record<EvalGate, boolean>>;
  failureLabels: FailureLabel[];
  pinnedUsed: FailureLabel[];
}

export interface AlgoLoopLastData {
  source: 'metaapi' | 'twelvedata' | 'yahoo' | 'alpaca' | 'injected' | null;
  barCount: number;
  fromCache: boolean;
  pagesFetched: number;
  symbol: string;
  timeframe: string;
  detail: string | null;
}

export interface AlgoLoopSnapshot {
  journal: JournalState;
  registry: RegistryState;
  current: RuleCard;
  currentVersion: string;
  nextVersion: number;
  sealedLooks: Record<string, number>;
  lastRoles: RoleVerdict[];
  lastSteps: StepVerdict[];
  lastComparison: HoldComparison | null;
  lastAlarms: DriftAlarm[];
  lastCycle: AlgoLoopLastCycle;
  pipeline: PipelineState;
  cadence: CadenceState;
  lastLadder: LadderReport | null;
  blocker: LoopBlocker;
  blockerDetail: string | null;
  selection: AlgoLoopTarget;
  lastData: AlgoLoopLastData;
  paperFills: AlgoPaperFill[];
}

function emptyLastCycle(): AlgoLoopLastCycle {
  return {
    verdict: null, why: null, reasons: [], promotedToPaper: null, refused: null, at: null,
    diagnosisLabels: [], diagnosisEvidence: null, proposed: null, checks: {},
    failureLabels: [], pinnedUsed: [],
  };
}

function emptyLastData(sel: AlgoLoopTarget): AlgoLoopLastData {
  return {
    source: null, barCount: 0, fromCache: false, pagesFetched: 0,
    symbol: sel.symbol, timeframe: sel.timeframe, detail: null,
  };
}

function sealedFrom(looks: Record<string, number>): SealedTest {
  const s = new SealedTest();
  for (const [k, n] of Object.entries(looks)) {
    if (n > 0) s.hydrate(k);
  }
  return s;
}

function emptySnap(): AlgoLoopSnapshot {
  const selection = { ...DEFAULT_TARGET };
  return {
    journal: emptyJournal(),
    registry: emptyRegistry(),
    current: { ...BASE_RULE_CARD },
    currentVersion: 'v1',
    nextVersion: 2,
    sealedLooks: {},
    lastRoles: [],
    lastSteps: [],
    lastComparison: null,
    lastAlarms: [],
    lastCycle: emptyLastCycle(),
    pipeline: emptyPipeline(),
    cadence: emptyCadence(),
    lastLadder: null,
    blocker: 'none',
    blockerDetail: null,
    selection,
    lastData: emptyLastData(selection),
    paperFills: [],
  };
}

function normalizeProposal(p: WeeklyProposal): WeeklyProposal {
  return {
    ...p,
    label: p.label ?? null,
    appliedAt: p.appliedAt ?? null,
    appliedOnVersion: p.appliedOnVersion ?? null,
  };
}

function slim(snap: AlgoLoopSnapshot): AlgoLoopSnapshot {
  // `record` is te groot voor 48 kB, maar `checks` blijft op de regel staan
  // zodat de Funnel-tab de negen poorten niet als NOT RUN toont.
  const experiments = snap.journal.experiments.map(e => ({ ...e, record: null }));
  const journal = { ...snap.journal, experiments };
  const pipeline: PipelineState = {
    ...snap.pipeline,
    cards: (snap.pipeline?.cards ?? []).map(c => ({
      ...c,
      log: c.log.slice(-8),
      revisions: c.revisions.slice(0, 8),
    })),
  };
  const cadence: CadenceState = {
    ...snap.cadence,
    files: (snap.cadence?.files ?? []).slice(0, 10),
    proposals: (snap.cadence?.proposals ?? []).slice(0, 12).map(normalizeProposal),
    reviews: (snap.cadence?.reviews ?? []).slice(0, 6),
  };
  const { kept } = capBySize([journal], BYTE_BUDGET, 1);
  return {
    ...snap,
    journal: kept[0] ?? journal,
    pipeline,
    cadence,
    paperFills: (snap.paperFills ?? []).slice(0, 24),
  };
}

export async function loadAlgoLoop(): Promise<AlgoLoopSnapshot> {
  const row = await loadSetting<AlgoLoopSnapshot | null>(KEY, null);
  if (!row || typeof row !== 'object') {
    const snap = emptySnap();
    snap.registry = registerCandidate(snap.registry, 'v1', snap.current, 'system');
    return snap;
  }
  const selection = { ...DEFAULT_TARGET, ...(row.selection ?? {}) };
  const tf = canonicalTimeframe(selection.timeframe);
  if (tf) selection.timeframe = tf;
  return {
    ...emptySnap(),
    ...row,
    journal: {
      nextId: row.journal?.nextId ?? 1,
      experiments: Array.isArray(row.journal?.experiments) ? row.journal.experiments : [],
      lessons: decayLessons(row.journal?.lessons ?? [], new Date().toISOString()),
    },
    registry: row.registry ?? emptyRegistry(),
    current: row.current ?? { ...BASE_RULE_CARD },
    pipeline: row.pipeline?.cards?.length ? row.pipeline : emptyPipeline(),
    cadence: {
      ...(row.cadence ?? emptyCadence()),
      proposals: (row.cadence?.proposals ?? []).map(normalizeProposal),
    },
    lastLadder: row.lastLadder ?? null,
    lastCycle: { ...emptyLastCycle(), ...(row.lastCycle ?? {}) },
    selection,
    lastData: { ...emptyLastData(selection), ...(row.lastData ?? {}) },
    paperFills: Array.isArray(row.paperFills) ? row.paperFills : [],
  };
}

async function persist(snap: AlgoLoopSnapshot): Promise<AlgoLoopSnapshot> {
  const slimmed = slim(snap);
  await saveSetting(KEY, slimmed).catch(() => undefined);
  return slimmed;
}

/**
 * Live/funded blijft op de bevroren 1,5×ATR-kaart. Alleen paper/demo mag
 * een gepromote experimentkaart dragen.
 */
const FROZEN_LIVE_CARD: RuleCard = {
  atrMultiple: LIVE_SL_ATR_MULTIPLE,
  rewardRisk: LIVE_REWARD_RISK,
  volMax: null,
};

export async function ruleCardForEnvironment(env: AccountEnvironment | null | undefined): Promise<RuleCard> {
  // Alleen een expliciete demo mag een experimentkaart dragen. Unknown telt
  // als live: anders krijgt een Upcomers-account waarvan de omgeving niet
  // gelezen kon worden de paper-knoppen, inclusief volMax.
  if (env !== 'demo') return { ...FROZEN_LIVE_CARD };
  const snap = await loadAlgoLoop();
  const v = currentAt(snap.registry, 'promoted') ?? currentAt(snap.registry, 'paper');
  const card = v ? paramsOf(snap.registry, v) : snap.current;
  return card ?? { ...BASE_RULE_CARD };
}

export async function recordCycleRoles(input: RoleInputs): Promise<RoleVerdict[]> {
  const roles = runRoles(input);
  const snap = await loadAlgoLoop();
  snap.lastRoles = roles;
  snap.lastSteps = withMonitorAndLearn(
    mapRolesToSteps(roles),
    { comparison: snap.lastComparison, alarms: snap.lastAlarms },
    null,
  );
  await persist(snap);
  return roles;
}

function toLabBars(candles: Array<{ time: string; open: number; high: number; low: number; close: number }>): LabBar[] {
  return candles
    .filter(c => c.open > 0 && c.high > 0 && c.close > 0 && c.low > 0)
    .map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }));
}

/**
 * Eerst MetaAPI, dan TwelveData, dan Yahoo.
 * Cache te kort of leeg: historyService vult bij. Geen provider? Dan
 * een lege serie plus de redenen, nooit verzonnen prijzen.
 */
async function loadBarsForLoop(symbol: string, timeframe: string): Promise<{
  bars: LabBar[];
  source: 'metaapi' | 'twelvedata' | 'yahoo' | null;
  fromCache: boolean;
  pagesFetched: number;
  errors: string[];
}> {
  const errors: string[] = [];
  let pagesFetched = 0;
  // Yahoo als laatste: gratis en zonder sleutel, maar futures/cash-index in
  // plaats van de broker-CFD. Liever dat dan nooit een cyclus (sinds nov).
  for (const provider of ['metaapi', 'twelvedata', 'yahoo'] as const) {
    const hist = await getHistory({
      symbol, timeframe, provider, minBars: LOOP_FETCH_BARS,
    }).catch(e => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (hist.ok) {
      pagesFetched += hist.pagesFetched;
      const bars = toLabBars(hist.candles);
      if (bars.length >= LOOP_MIN_BARS) {
        return { bars, source: hist.provider, fromCache: hist.fromCache, pagesFetched, errors };
      }
      errors.push(`${provider}: only ${bars.length} bars (need ≥${LOOP_MIN_BARS})`);
    } else {
      errors.push(`${provider}: ${hist.error}`);
    }
  }
  return { bars: [], source: null, fromCache: false, pagesFetched, errors };
}

/**
 * Kandels van het gekozen Alpaca paper-account zelf. Fail closed: geen
 * account, geen paper, of te weinig bars = lege serie plus de reden.
 */
async function loadAlpacaBarsForLoop(accountId: string, symbol: string, timeframe: string): Promise<{
  bars: LabBar[];
  source: 'alpaca' | null;
  fromCache: boolean;
  pagesFetched: number;
  errors: string[];
}> {
  const none = (error: string) => ({ bars: [], source: null, fromCache: false, pagesFetched: 0, errors: [error] });
  const state = await getAccounts().catch(() => null);
  const acct = state?.accounts.find(a => a.id === accountId);
  if (!acct || acct.provider !== 'alpaca') return none('alpaca: account not found in Trading → Accounts');
  if (acct.paper === false) return none('alpaca: account is live — the loop only reads Alpaca paper');
  const r = await alpacaBars(
    { accountId: acct.accountId, token: acct.token, paper: true },
    { symbol, timeframe, limit: LOOP_FETCH_BARS },
  ).catch(e => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
  if (!r.ok) return none(`alpaca: ${r.error}`);
  const bars = toLabBars(r.candles);
  if (bars.length < LOOP_MIN_BARS) {
    return { bars, source: 'alpaca', fromCache: false, pagesFetched: 1, errors: [`alpaca: only ${bars.length} bars (need ≥${LOOP_MIN_BARS})`] };
  }
  return { bars, source: 'alpaca', fromCache: false, pagesFetched: 1, errors: [] };
}

function signalFromStrategy(bars: LabBar[], strategy: StrategyId): SignalFn {
  const series = buildSeriesFromCandles(bars);
  return (_b, i) => {
    const s = computeStrategySignal(strategy, series, i);
    return s === 'buy' || s === 'sell' ? s : 'hold';
  };
}

function toState(snap: AlgoLoopSnapshot): LoopState {
  return {
    journal: snap.journal,
    registry: snap.registry,
    sealed: sealedFrom(snap.sealedLooks),
    current: snap.current,
    currentVersion: snap.currentVersion,
    nextVersion: snap.nextVersion,
  };
}

function blockedCycle(detail: string, refused: string): AlgoLoopLastCycle {
  return {
    ...emptyLastCycle(),
    reasons: [detail],
    refused,
    at: new Date().toISOString(),
  };
}

function fromState(snap: AlgoLoopSnapshot, state: LoopState, result: CycleResult): AlgoLoopSnapshot {
  const last = result.journal.experiments.find(e => e.record) ?? result.journal.experiments[0];
  return {
    ...snap,
    journal: result.journal,
    registry: result.registry,
    current: result.current,
    currentVersion: result.currentVersion,
    nextVersion: state.nextVersion,
    sealedLooks: { ...snap.sealedLooks, ...state.sealed.dump() },
    lastCycle: {
      verdict: result.verdict,
      why: result.why,
      reasons: result.reasons,
      promotedToPaper: result.promotedToPaper,
      refused: result.refused,
      at: new Date().toISOString(),
      diagnosisLabels: result.diagnosis.labels,
      diagnosisEvidence: result.diagnosis.evidence,
      proposed: result.proposed,
      checks: last?.checks ?? last?.record?.checks ?? {},
      failureLabels: last?.failureLabels ?? [],
      pinnedUsed: result.pinnedUsed,
    },
    blocker: 'none',
    blockerDetail: null,
  };
}

export async function listAlgoVenues(): Promise<VenueCandidate[]> {
  const rows: Awaited<ReturnType<typeof leesAccountsZonderToken>> = await leesAccountsZonderToken().catch(() => []);
  const heeftAlpaca = rows.some(a => a.provider === 'alpaca');
  return [
    internalPaperVenue(),
    ...rows.map(a => classifyAccount({
      id: a.id,
      label: a.label,
      environment: a.environment ?? null,
      serverOrProvider: a.serverOrProvider ?? null,
      provider: a.provider ?? null,
      paper: a.paper ?? null,
      stockUniverse: a.provider === 'alpaca' ? alpacaUniverse(a) : null,
    })),
    // Plek met uitleg zolang er geen Alpaca-account is.
    ...(heeftAlpaca ? [] : [alpacaVenue()]),
  ];
}

export async function selectAlgoLoopTarget(patch: Partial<AlgoLoopTarget>): Promise<AlgoLoopSnapshot> {
  const snap = await loadAlgoLoop();
  const next: AlgoLoopTarget = { ...snap.selection, ...patch };
  const tf = canonicalTimeframe(next.timeframe);
  if (tf) next.timeframe = tf;
  snap.selection = next;
  const block = paperVenueBlocker(next);
  if (block) {
    snap.blocker = next.venueKind === 'alpaca-paper' ? 'alpaca-unavailable' : 'live-account';
    snap.blockerDetail = block;
  } else if (snap.blocker === 'live-account' || snap.blocker === 'alpaca-unavailable') {
    snap.blocker = 'none';
    snap.blockerDetail = null;
  }
  return persist(snap);
}

function mergeTarget(base: AlgoLoopTarget, opts: {
  symbol?: string;
  timeframe?: string;
  strategy?: StrategyId;
  target?: Partial<AlgoLoopTarget>;
}): AlgoLoopTarget {
  const next: AlgoLoopTarget = {
    ...base,
    ...(opts.target ?? {}),
    symbol: opts.symbol ?? opts.target?.symbol ?? base.symbol,
    timeframe: opts.timeframe ?? opts.target?.timeframe ?? base.timeframe,
    strategy: opts.strategy ?? opts.target?.strategy ?? base.strategy,
  };
  const tf = canonicalTimeframe(next.timeframe);
  if (tf) next.timeframe = tf;
  return next;
}

export async function runAlgoLoopNow(opts: {
  symbol?: string;
  timeframe?: string;
  strategy?: StrategyId;
  bars?: LabBar[];
  target?: Partial<AlgoLoopTarget>;
} = {}): Promise<AlgoLoopSnapshot> {
  const snap = await loadAlgoLoop();
  snap.selection = mergeTarget(snap.selection, opts);
  const venueBlock = paperVenueBlocker(snap.selection);
  if (venueBlock) {
    snap.blocker = snap.selection.venueKind === 'alpaca-paper' ? 'alpaca-unavailable' : 'live-account';
    snap.blockerDetail = venueBlock;
    snap.lastCycle = blockedCycle(venueBlock, snap.blocker);
    snap.lastData = emptyLastData(snap.selection);
    return persist(snap);
  }

  const symbol = snap.selection.symbol;
  const timeframe = snap.selection.timeframe;
  const strategy = (snap.selection.strategy as StrategyId) || 'mean-reversion';
  let loaded: {
    bars: LabBar[];
    source: 'metaapi' | 'twelvedata' | 'yahoo' | 'alpaca' | 'injected' | null;
    fromCache: boolean;
    pagesFetched: number;
    errors: string[];
  };
  if (opts.bars) {
    loaded = { bars: opts.bars, source: 'injected', fromCache: true, pagesFetched: 0, errors: [] };
  } else if (snap.selection.venueKind === 'alpaca-paper') {
    loaded = await loadAlpacaBarsForLoop(snap.selection.accountId, symbol, timeframe);
  } else {
    loaded = await loadBarsForLoop(symbol, timeframe);
  }
  snap.lastData = {
    source: loaded.source,
    barCount: loaded.bars.length,
    fromCache: loaded.fromCache,
    pagesFetched: loaded.pagesFetched,
    symbol,
    timeframe,
    detail: loaded.errors.length ? loaded.errors.join('; ') : null,
  };
  if (loaded.bars.length < LOOP_MIN_BARS) {
    const reasons = loaded.errors.length ? ` ${loaded.errors.join('; ')}` : '';
    snap.blocker = loaded.bars.length ? 'too-short' : 'no-bars';
    snap.blockerDetail = loaded.bars.length
      ? `only ${loaded.bars.length} bars for ${symbol} ${timeframe} — evaluator needs ≥${LOOP_MIN_BARS}.${reasons}`
      : `no ${symbol} ${timeframe} bars — fail closed, no invented prices.${reasons}`;
    snap.lastCycle = blockedCycle(snap.blockerDetail, snap.blocker);
    return persist(snap);
  }
  const idea = retunableIdea(snap);
  if (!idea) {
    snap.blocker = 'holdout-retired';
    snap.blockerDetail = 'hold-out failed — idea is retired and is never retuned';
    snap.lastCycle = {
      ...blockedCycle(snap.blockerDetail, 'HOLD_OUT_RETIRED'),
      verdict: 'HOLD_OUT_RETIRED',
    };
    return persist(snap);
  }
  const signal = signalFromStrategy(loaded.bars, strategy);
  const state = toState(snap);
  const pinned = approvedLessonLabels(snap.cadence);
  const result = runImprovementCycle(state, loaded.bars, signal, loaded.source === 'metaapi', pinned);
  let next = fromState(snap, state, result);
  if (result.pinnedUsed.length) {
    next.cadence = markWeeklyApplied(next.cadence, result.pinnedUsed, result.promotedToPaper ?? next.currentVersion, next.lastCycle.at ?? new Date().toISOString());
  }
  const agentRun = runCard(loaded.bars, signal, result.current);
  const eq: EquityPoint[] = agentRun.equity.map(p => ({ time: p.time, equity: p.equity }));
  next.lastComparison = compareToHold({
    agent: eq.slice(-80),
    series: [{ symbol, bars: loaded.bars }],
    startingCash: 100_000,
    trades: agentRun.metrics.totalTrades,
    costsPaid: agentRun.metrics.commissionPaid,
  });
  const fills: AlgoPaperFill[] = agentRun.trades.slice(-12).map(t => ({
    accountId: next.selection.accountId,
    symbol,
    timeframe,
    side: t.side,
    entryTime: t.entryTime,
    exitTime: t.exitTime,
    entryPrice: t.entryPrice,
    exitPrice: t.exitPrice,
    pnl: t.pnl,
    lots: t.lots,
    venueKind: next.selection.venueKind,
    note: SIMULATOR_FILL_NOTE,
  }));
  next.paperFills = [...fills, ...next.paperFills.filter(f => f.accountId !== next.selection.accountId)].slice(0, 24);
  const pnls = result.journal.experiments.slice(0, 40).map(e => e.valNet);
  if (pnls.length >= 8) {
    next.lastAlarms = withLiveGap(
      scanDrift(pnls.slice().reverse(), referenceStats(pnls.slice(Math.floor(pnls.length / 2)))),
      liveVsBacktest({ liveTrades: 0, liveNetReturnPct: 0, backtestTrades: 1, backtestNetReturnPct: 0 }),
    );
  }
  next.lastSteps = withMonitorAndLearn(
    mapRolesToSteps(next.lastRoles),
    { comparison: next.lastComparison, alarms: next.lastAlarms },
    result,
  );
  next = applyCycleToDesk(next, result);
  await saveSetting(KEY_LAST_RUN, new Date().toISOString()).catch(() => undefined);
  return persist(next);
}

function retunableIdea(snap: AlgoLoopSnapshot): IdeaCard | null {
  return snap.pipeline.cards.find(c => mayRetune(c)) ?? null;
}

function applyCycleToDesk(snap: AlgoLoopSnapshot, result: CycleResult): AlgoLoopSnapshot {
  const id = retunableIdea(snap)?.id ?? null;
  if (!id) return snap;
  const at = new Date().toISOString();
  try {
    if (result.verdict === 'KEEP' && result.proposed) {
      snap.pipeline = recordRevision(snap.pipeline, id, result.proposed, result.why ?? 'keep', at);
    }
    if (result.refused === 'SEALED_TEST_FAILED' || result.journal.experiments[0]?.verdict === 'SEALED_FAIL') {
      snap.pipeline = retireHoldoutFail(snap.pipeline, id, at);
    }
    const last = result.journal.experiments.find(e => e.record);
    if (last?.record?.checks.walk_forward === false) {
      snap.pipeline = {
        ...snap.pipeline,
        cards: snap.pipeline.cards.map(c => c.id === id
          ? addWarning(c, { at, stage: 'V4', text: 'walk-forward below bar (warning only)' })
          : c),
      };
    }
    snap.lastLadder = runLadder({
      eval: last?.record ?? null,
      sealed: result.refused === 'SEALED_TEST_FAILED'
        ? { ok: false, netReturn: 0, sharpe: 0, trades: 0, buyHoldSharpe: 0 }
        : result.verdict === 'KEEP'
          ? { ok: true, netReturn: last?.valNet ?? 0, sharpe: last?.valSharpe ?? 0, trades: last?.trades ?? 0, buyHoldSharpe: 0 }
          : null,
      profitableBlocks: null,
      blockCount: null,
      monteCarlo: null,
      incubationKill: null,
    });
  } catch {
    /* pipeline mutations must not block the frozen evaluator cycle */
  }
  return snap;
}

export async function maybeRunAlgoLoop(): Promise<void> {
  const last = await loadSetting<string | null>(KEY_LAST_RUN, null);
  if (!(last && Date.now() - Date.parse(last) < INTERVAL_MS)) {
    await runAlgoLoopNow().catch(e => {
      console.warn('[algo-loop] cycle skipped:', e instanceof Error ? e.message : e);
    });
  }
  await tickCadence().catch(() => undefined);
}

export async function approvePaperCard(approver: string): Promise<AlgoLoopSnapshot> {
  const snap = await loadAlgoLoop();
  const v = currentAt(snap.registry, 'paper');
  if (!v) throw new Error('No paper-stage card to approve');
  snap.registry = approvePromoted(snap.registry, v, 'luka', approver);
  snap.current = paramsOf(snap.registry, v) ?? snap.current;
  snap.currentVersion = v;
  return persist(snap);
}

export async function rollbackPaper(why: string): Promise<AlgoLoopSnapshot> {
  const snap = await loadAlgoLoop();
  const out = rollback(snap.registry, 'monitor', why);
  snap.registry = out.registry;
  if (out.restored) {
    snap.currentVersion = out.restored;
    snap.current = paramsOf(snap.registry, out.restored) ?? snap.current;
  }
  return persist(snap);
}

/** Bestaat alleen om te documenteren dat live onmogelijk is. */
export function requestLivePromotion(): never {
  return refuseLive();
}

export async function tickCadence(now = new Date().toISOString()): Promise<AlgoLoopSnapshot> {
  const snap = await loadAlgoLoop();
  const nowMs = Date.parse(now);
  if (due('nightly', snap.cadence.lastNightlyAt, nowMs)) {
    const cycles = await recentCycles(12).catch(() => []);
    const day = now.slice(0, 10);
    snap.cadence = fileNightly(snap.cadence, {
      date: day,
      decisions: cycles.slice(0, 12).map(c => ({
        id: c.startedAt, headline: c.strategy ?? c.symbol, status: c.endedAt ? 'filed' : 'open',
      })),
      trades: cycles.flatMap(c => c.accounts.map(a => ({
        id: a.orderId ?? a.accountId, symbol: c.symbol, pnl: null,
      }))).slice(0, 20),
    }, now);
  }
  if (due('weekly', snap.cadence.lastWeeklyAt, nowMs)) {
    snap.cadence = proposeWeekly(snap.cadence, snap.journal.lessons, now);
  }
  if (due('monthly', snap.cadence.lastMonthlyAt, nowMs)) {
    const ranked = snap.pipeline.cards
      .filter(c => c.stage !== 'parked')
      .map(c => ({
        id: c.id,
        score: snap.journal.experiments.find(e => e.version === c.revisions[0]?.hypothesis)?.valNet
          ?? (c.stage === 'retired' ? -999 : c.weight),
        weight: c.weight,
        paper: c.stage !== 'retired' && c.stage !== 'parked',
      }));
    const { state, review } = monthlyRank(snap.cadence, ranked, now);
    snap.cadence = state;
    if (review.doubleId) {
      const card = snap.pipeline.cards.find(c => c.id === review.doubleId);
      if (card) snap.pipeline = setWeight(snap.pipeline, review.doubleId, Math.max(1, card.weight) * 2);
    }
    if (review.retireId) {
      snap.pipeline = retire(snap.pipeline, review.retireId, 'monitor', 'monthly rank: worst paper strategy', false, now);
    }
  }
  void DESK_SETTINGS.cadence.nightlyMs;
  return persist(snap);
}

export async function decideWeeklyChange(id: string, approver: string, accept: boolean): Promise<AlgoLoopSnapshot> {
  const snap = await loadAlgoLoop();
  snap.cadence = decideWeekly(snap.cadence, id, approver, accept);
  if (accept) {
    const hit = snap.cadence.proposals.find(p => p.id === id);
    const at = new Date().toISOString();
    if (hit?.label) {
      const existing = snap.journal.lessons.find(l => l.label === hit.label);
      if (existing) {
        snap.journal = {
          ...snap.journal,
          lessons: snap.journal.lessons.map(l => l.label === hit.label
            ? { ...l, weight: 1, lastSeenAt: at, evidence: hit.text.slice(0, 240) }
            : l),
        };
      } else {
        snap.journal = {
          ...snap.journal,
          lessons: [{
            id: `weekly-${hit.id}`,
            label: hit.label,
            text: hit.label.replace(/_/g, ' ').toLowerCase(),
            evidence: hit.text.slice(0, 240),
            createdAt: at,
            lastSeenAt: at,
            weight: 1,
          }, ...snap.journal.lessons],
        };
      }
    }
  }
  return persist(snap);
}
