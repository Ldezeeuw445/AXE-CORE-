/**
 * Persistentie en aansluiting van de verbeterlus.
 *
 * De poorten staan in domain/algoLoop; hier wordt alleen bewaard, gelezen,
 * en één cyclus gedraaid op candles die er al zijn. Geen prijs? Dan SKIP
 * met een duidelijke status — nooit een verzonnen serie. Live-accounts
 * krijgen de bevroren 1,5×ATR-kaart, nooit een experiment.
 */

import { loadSetting, saveSetting } from '@/infrastructure/persistence/userSettingsService';
import { capBySize } from '@/domain/tradingIntel/boundedHistory';
import { candleStore } from '@/infrastructure/persistence/candleStore';
import { seriesKey } from '@/domain/tradingIntel/candleCache';
import { liveVsBacktest } from '@/domain/tradingIntel/strategyLab/robustness';
import { BASE_RULE_CARD, type LabBar, type RoleVerdict, type RuleCard, type SignalFn } from '@/domain/tradingIntel/algoLoop/types';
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
  type CadenceState,
} from '@/domain/tradingIntel/algoLoop/cadence';
import { runLadder, type LadderReport } from '@/domain/tradingIntel/algoLoop/ladder';
import { DESK_SETTINGS } from '@/domain/tradingIntel/algoLoop/deskSettings';
import { recentCycles } from '@/application/tradingIntel/cycleJournalService';
import { computeStrategySignal, type StrategyId } from '@/application/tradingIntel/strategySignals';
import { buildSeriesFromCandles } from '@/application/tradingIntel/backtestEngine';
import { LIVE_REWARD_RISK, LIVE_SL_ATR_MULTIPLE } from '@/domain/tradingIntel/strategyLab/tradePlan';
import type { AccountEnvironment } from '@/domain/tradingIntel/evidence';

const KEY = 'axe_algo_loop_state';
const KEY_LAST_RUN = 'axe_algo_loop_last_run';
const BYTE_BUDGET = 48 * 1024;
const INTERVAL_MS = 12 * 60 * 60 * 1000;

export type LoopBlocker = 'no-bars' | 'too-short' | 'holdout-retired' | 'none';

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
  lastCycle: {
    verdict: CycleResult['verdict'] | null;
    why: string | null;
    reasons: string[];
    promotedToPaper: string | null;
    refused: string | null;
    at: string | null;
  };
  pipeline: PipelineState;
  cadence: CadenceState;
  lastLadder: LadderReport | null;
  blocker: LoopBlocker;
  blockerDetail: string | null;
}

function sealedFrom(looks: Record<string, number>): SealedTest {
  const s = new SealedTest();
  for (const [k, n] of Object.entries(looks)) {
    if (n > 0) s.hydrate(k);
  }
  return s;
}

function emptySnap(): AlgoLoopSnapshot {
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
    lastCycle: { verdict: null, why: null, reasons: [], promotedToPaper: null, refused: null, at: null },
    pipeline: emptyPipeline(),
    cadence: emptyCadence(),
    lastLadder: null,
    blocker: 'none',
    blockerDetail: null,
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
    proposals: (snap.cadence?.proposals ?? []).slice(0, 12),
    reviews: (snap.cadence?.reviews ?? []).slice(0, 6),
  };
  const { kept } = capBySize([journal], BYTE_BUDGET, 1);
  return { ...snap, journal: kept[0] ?? journal, pipeline, cadence };
}

export async function loadAlgoLoop(): Promise<AlgoLoopSnapshot> {
  const row = await loadSetting<AlgoLoopSnapshot | null>(KEY, null);
  if (!row || typeof row !== 'object') {
    const snap = emptySnap();
    snap.registry = registerCandidate(snap.registry, 'v1', snap.current, 'system');
    return snap;
  }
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
    cadence: row.cadence ?? emptyCadence(),
    lastLadder: row.lastLadder ?? null,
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

async function loadCachedBars(symbol = 'XAUUSD', timeframe = 'h1'): Promise<{
  bars: LabBar[];
  source: 'metaapi' | 'twelvedata' | null;
}> {
  const store = candleStore();
  for (const provider of ['metaapi', 'twelvedata'] as const) {
    const series = await store.get(seriesKey(symbol, timeframe, provider)).catch(() => null);
    if (series?.candles?.length) {
      return { bars: toLabBars(series.candles), source: provider };
    }
  }
  return { bars: [], source: null };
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

function fromState(snap: AlgoLoopSnapshot, state: LoopState, result: CycleResult): AlgoLoopSnapshot {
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
    },
    blocker: 'none',
    blockerDetail: null,
  };
}

export async function runAlgoLoopNow(opts: {
  symbol?: string;
  strategy?: StrategyId;
  bars?: LabBar[];
} = {}): Promise<AlgoLoopSnapshot> {
  const symbol = opts.symbol ?? 'XAUUSD';
  const strategy = opts.strategy ?? 'mean-reversion';
  const loaded = opts.bars ? { bars: opts.bars, source: 'metaapi' as const } : await loadCachedBars(symbol);
  const snap = await loadAlgoLoop();
  if (loaded.bars.length < 220) {
    snap.blocker = loaded.bars.length ? 'too-short' : 'no-bars';
    snap.blockerDetail = loaded.bars.length
      ? `only ${loaded.bars.length} cached bars for ${symbol} — evaluator needs ≥220`
      : `no cached ${symbol} h1 bars — fail closed, no invented prices`;
    snap.lastCycle = {
      verdict: null, why: null, reasons: [snap.blockerDetail],
      promotedToPaper: null, refused: snap.blocker, at: new Date().toISOString(),
    };
    return persist(snap);
  }
  const idea = retunableIdea(snap);
  if (!idea) {
    snap.blocker = 'holdout-retired';
    snap.blockerDetail = 'hold-out failed — idea is retired and is never retuned';
    snap.lastCycle = {
      verdict: null, why: null, reasons: [snap.blockerDetail],
      promotedToPaper: null, refused: 'HOLD_OUT_RETIRED', at: new Date().toISOString(),
    };
    return persist(snap);
  }
  const signal = signalFromStrategy(loaded.bars, strategy);
  const state = toState(snap);
  const result = runImprovementCycle(state, loaded.bars, signal, loaded.source === 'metaapi');
  let next = fromState(snap, state, result);
  const agentRun = runCard(loaded.bars, signal, result.current);
  const eq: EquityPoint[] = agentRun.equity.map(p => ({ time: p.time, equity: p.equity }));
  next.lastComparison = compareToHold({
    agent: eq.slice(-80),
    series: [{ symbol, bars: loaded.bars }],
    startingCash: 100_000,
    trades: agentRun.metrics.totalTrades,
    costsPaid: agentRun.metrics.commissionPaid,
  });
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
  return persist(snap);
}
