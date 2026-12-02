/**
 * tradingAgentEngine — single self-improving demo trading agent.
 *
 * Pipeline:
 *  1) Live market snapshot
 *  2) Latest intel report
 *  3) Private agent memory
 *  4) Risk profile gates (personal vs funded)
 *  5) Score + decision (desk indicators when provided)
 *  6) Optional paper fill via broker connector
 *  7) Learning stats + thinking journal
 */
import type { TradingIntelReport } from '@/domain/tradingIntel/types';
import type { TradingAgentDecision } from '@/domain/tradingIntel/demoTypes';
import type { DecisionStep, ThinkingTrace } from '@/domain/tradingIntel/botTypes';
import type { MetaApiConfig } from '@/infrastructure/gateways/metaApiService';
import { listIntelReports } from '@/infrastructure/persistence/tradingIntelService';
import {
  getDemoAccount,
  markPositions,
} from '@/infrastructure/persistence/demoTradingService';
import {
  buildTradingAgentContextWithEpisode,
  rememberLesson,
  rememberOpenThesis,
  rememberTradeDecision,
} from '@/infrastructure/persistence/tradingAgentMemoryService';
import {
  recordTrade,
  recordIntelSnapshot,
  recordThesis,
  recordMistake,
} from '@/infrastructure/persistence/tradingAgentBrain';
import { fetchTradeableSnapshot, rsi, sma, atr } from '@/infrastructure/gateways/marketDataService';
import { getRiskProfile } from '@/infrastructure/persistence/tradingRiskService';
import {
  getLearningStats,
  learnedKnobsFor,
  saveThinkingTrace,
} from '@/infrastructure/persistence/tradingLearningService';
import { checkAndUpdateCircuitBreaker } from '@/infrastructure/persistence/tradingCircuitBreakerService';
import { buildDecisionVerdict } from '@/domain/tradingIntel/decisionVerdict';
import { evaluatePreTradeGate } from '@/domain/tradingIntel/preTradeGate';
import {
  loadInstrumentSpec,
  resolveOrderAccount,
  rulesFromSnapshot,
  sizingBaseAmount,
  tripOnHardBreach,
} from '@/application/tradingIntel/preTradeGateService';
import { readAccountRiskSnapshot } from '@/infrastructure/gateways/accountRiskSnapshot';
import { sizeLotsForRisk } from '@/domain/tradingIntel/positionSizing';
import { protectiveLevels } from '@/domain/tradingIntel/strategyLab/tradePlan';
import { ruleCardForEnvironment } from '@/application/tradingIntel/algoLoopService';
import { volMaxBlocksEntry } from '@/domain/tradingIntel/algoLoop/evaluator';
import { timeMachineVerdict, seedFrom } from '@/domain/tradingIntel/timeMachine';
import { trailingBreakerThreshold } from '@/domain/tradingIntel/accountRules';
import { evidencePolicyFor, type EvidencePolicy } from '@/domain/tradingIntel/evidence';
import { accountEnvironment } from '@/infrastructure/persistence/tradingAccountsService';
import {
  brokerCloseLongs,
  brokerPlaceOrder,
  getEffectiveAccountState,
  brokerOpeningsTodayFor,
  placedTodayInProcess,
  dayLimitState,
} from '@/infrastructure/gateways/brokerConnector';
import { computeStrategySignal, DISTINCT_STRATEGIES, type StrategyId, type StrategySeries, type StrategySignal } from '@/application/tradingIntel/strategySignals';
import type { OhlcBar } from '@/domain/tradingIntel/demoTypes';

export interface AgentRunResult {
  decision: TradingAgentDecision;
  trace: ThinkingTrace;
  tradeId?: string;
  error?: string;
  accountCash?: number;
  blockedByRisk?: string;
  message?: string;
}

function signalToBias(signal: string): number {
  switch (signal) {
    case 'BUY': return 1;
    case 'SELL':
    case 'AVOID': return -1;
    case 'HOLD': return 0;
    default: return 0.12;
  }
}

// Previously no order the agent placed ever carried a stop-loss or take-
// profit — brokerPlaceOrder/metaApiMarketOrder simply didn't accept them.
// ATR-based sizing (1.5x recent volatility for the stop, 1.5R for the
// target) instead of a fixed %, so the stop distance actually reflects how
// much this specific symbol has been moving.
// Eén definitie, gedeeld met de Strategy Lab (strategyLab/tradePlan).
// Stop/target komen uit de paper-regelkaart voor demo, en uit de bevroren
// 1,5×ATR-kaart voor live — zie ruleCardForEnvironment. Niet opnieuw hier
// als constanten, anders liegt het spoor als de paper-kaart verschilt.

/**
 * Builds the same StrategySeries shape backtestEngine uses, from live bars —
 * O(n²) over ~120 bars (a few thousand ops), trivial cost, and keeps this
 * self-contained in application/ rather than reaching into the presentation-
 * layer indicatorMath.ts backtestEngine already (pre-existingly) does.
 */
import { sizeMultiplier, MIN_TRADES, type SizingDecision } from '@/domain/tradingIntel/edgeSizing';
import { getLedgerEntry, DEFAULT_RUN } from '@/infrastructure/persistence/tradingLedgerService';
import { openingMandate } from '@/domain/tradingIntel/funnelMandate';
import { loadLastFunnelRun } from '@/application/tradingIntel/runDecisionFunnel';

/**
 * The size multiplier for this account's round, from the ledger.
 *
 * ## Why the control round is excluded by name
 *
 * run-1 is the control. Luka's experiment only means something if the existing
 * accounts keep trading exactly as they did, so edge sizing must not reach
 * them — a control that quietly receives the treatment measures nothing. The
 * check is on the round, not on a settings toggle, because a toggle can be
 * flipped without anyone remembering what it invalidates.
 *
 * ## Why a new round reads the OLD round's ledger
 *
 * A fresh round starts with an empty ledger, so sizing on its own record would
 * leave this inert for weeks in exactly the round meant to carry the
 * improvement. run-1 is where the evidence lives; applying it is the point.
 * Once the new round has its own MIN_TRADES on a combination, its own record
 * takes over — it is measuring the same thing under the current rules, which
 * is the better estimate as soon as it exists.
 *
 * Untrusted run-1 rows are not borrowed at all. The pre-2026-08-20 divisor bug
 * left impossible returns in that ledger, and inheriting one would size a new
 * account off a number that never described a real trade.
 */
async function edgeMultiplierFor(
  symbol: string, strategy: string | undefined, run: string | undefined,
  /** Alleen bewijs dat dit account mag gebruiken (evidence.ts): een funded
   *  account wordt niet groter gesized op demo- of papieren uitkomsten. */
  evidence: EvidencePolicy,
): Promise<SizingDecision> {
  const r = run ?? DEFAULT_RUN;
  if (!strategy || r === DEFAULT_RUN) return { multiplier: 1, reason: 'control round — flat size' };
  try {
    const own = await getLedgerEntry(symbol, strategy, r, evidence);
    if (own && own.liveTrusted && own.trades >= MIN_TRADES) return sizeMultiplier(own);
    const control = await getLedgerEntry(symbol, strategy, DEFAULT_RUN, evidence);
    if (!control?.liveTrusted) return { multiplier: 1, reason: 'no trusted record yet — flat size' };
    const d = sizeMultiplier(control);
    return { multiplier: d.multiplier, reason: `${d.reason} (from ${DEFAULT_RUN})` };
  } catch {
    // A ledger that cannot be read is not evidence of anything. Sizing flat is
    // the same behaviour as before this existed, which is the safe direction.
    return { multiplier: 1, reason: 'ledger unreadable — flat size' };
  }
}

export function buildStrategySeries(bars: OhlcBar[]): StrategySeries {
  const closes = bars.map(b => b.c);
  const highs = bars.map(b => b.h);
  const lows = bars.map(b => b.l);
  const opens = bars.map(b => b.o);
  const times = bars.map(b => new Date(b.t).toISOString());
  const sma20: Array<number | null> = [];
  const sma50: Array<number | null> = [];
  const rsi14: Array<number | null> = [];
  for (let i = 0; i < bars.length; i++) {
    const slice = bars.slice(0, i + 1);
    sma20.push(sma(slice, 20));
    sma50.push(sma(slice, 50));
    rsi14.push(rsi(slice, 14));
  }
  // volumetric-ob needs real volume — only attach the series when every bar
  // actually has one, so it degrades to 'hold' rather than trading against
  // fabricated zeros for symbols the broker doesn't report volume for.
  const volumes = bars.every(b => b.v != null) ? bars.map(b => b.v as number) : undefined;
  return { closes, highs, lows, opens, times, sma20, sma50, rsi14, volumes };
}

function step(
  phase: DecisionStep['phase'],
  title: string,
  detail: string,
  weight?: number,
): DecisionStep {
  return {
    id: `${phase}-${Math.random().toString(36).slice(2, 7)}`,
    phase,
    title,
    detail,
    weight,
  };
}

/**
 * Eén beslissing als het account niet bevestigd is: HOLD, wel in het
 * journaal, géén order.
 *
 * De cyclus stopte hier eerder vóór runTradingAgent (geen brokerprijs) of
 * gooide in de motor (snapshot verplicht). Van buiten leek dat op "er gebeurt
 * niets" — geen spoor, geen les, terwijl de lease wél doortikte. Dit is het
 * pad dat de repo al had voor een onleesbaar account; het is nu ook het pad
 * voor een ontbrekende brokerprijs.
 */
export async function recordUnconfirmedDecision(input: {
  symbol: string;
  reason: string;
  account?: MetaApiConfig;
  strategy?: string;
  timeframe?: string;
  autoExecute?: boolean;
  upstream?: {
    intel?: string | null;
    companion?: string | null;
    deskFeiten?: string | null;
  };
  extraSteps?: DecisionStep[];
}): Promise<AgentRunResult> {
  const symbol = input.symbol.trim().toUpperCase();
  const reason = input.reason.trim() || 'Account not confirmed';
  const steps: DecisionStep[] = [
    ...(input.extraSteps ?? []),
    step(
      'risk',
      'Account not confirmed',
      `${reason} — no order sized or placed this cycle.`,
      0,
    ),
  ];
  const decision: TradingAgentDecision = {
    id: crypto.randomUUID?.() ?? `dec-${Date.now()}`,
    symbol,
    action: 'hold',
    confidence: 0,
    rationale: reason,
    inputs: { memoryKeys: ['risk'] },
    createdAt: new Date().toISOString(),
  };
  const trace: ThinkingTrace = {
    decisionId: decision.id,
    symbol,
    steps,
    finalAction: 'hold',
    confidence: 0,
    blockedByRisk: reason,
    createdAt: new Date().toISOString(),
    strategy: input.strategy,
    timeframe: input.timeframe,
    verdict: buildDecisionVerdict({
      symbol, action: 'hold', confidence: 0,
      strategy: input.strategy, timeframe: input.timeframe,
      intelText: input.upstream?.intel, companionText: input.upstream?.companion,
      account: { id: input.account?.accountId ?? null, environment: null, live: false },
      blockReason: reason, autoExecute: Boolean(input.autoExecute),
    }),
  };
  // HOLD is geen les. Run-logs blijven in de trade/task-tabellen.
  await saveThinkingTrace(trace);
  return {
    decision,
    trace,
    tradeId: undefined,
    error: undefined,
    accountCash: 0,
    blockedByRisk: reason,
    message: `HOLD ${symbol} — ${reason}`,
  };
}

export async function runTradingAgent(input: {
  symbol: string;
  autoExecute?: boolean;
  minConfidence?: number;
  riskPct?: number;
  /** When set, THIS strategy's signal drives the technical component of the
   *  score (see below) instead of the generic SMA/RSI blend — the same
   *  strategySignals.ts function backtestEngine uses, so a live cycle can
   *  actually be compared against its own backtest. Falls back to the
   *  generic blend for proxy strategies (still no real logic yet) or when
   *  no strategy is passed at all. */
  strategy?: StrategyId;
  /** Framework strategies (vbt:*, ml:*) aren't StrategyIds and compute their
   *  signal off-box (the VPS engine). When the autopilot selects one, it passes
   *  the live signal here — it drives the technical score exactly like a
   *  distinct strategy's own signal would, so a framework strategy is a
   *  first-class, auto-tradeable competitor, not just a backtest number. */
  strategySignalOverride?: StrategySignal;
  /** Attribution label for the ledger + broker comment — the actual strategy
   *  being traded (e.g. 'vbt:macd'), which may not be a StrategyId. Defaults
   *  to `strategy`. */
  strategyName?: string;
  /** Which timeframe to decide on. The algo now picks this per pair from the
   *  ledger, alongside the strategy — see agentAutopilot.strategyForSymbol. */
  timeframe?: string;
  /**
   * What Intel and Companion concluded about THIS symbol, THIS cycle.
   *
   * They already wrote their handoff to the shared memory, and the trader
   * already reads that namespace — which is why passing it was skipped. In
   * practice one handoff row sits among roughly 8 900 global rows, unranked,
   * and is usually truncated out of the context before it is read. So two of
   * the four agents ran every cycle and could not be shown to have changed a
   * single decision.
   *
   * Passed explicitly, it lands in the decision trace under its own step. That
   * is the difference between a pipeline and four boxes with arrows drawn
   * between them: the arrow has to carry something you can point at.
   */
  upstream?: {
    intel?: string | null;
    companion?: string | null;
    /**
     * Wat het bureau gemeten heeft: correlatie en gebeurtenisimpact, uit
     * core_desk_feiten. Een lane-conclusie is een mening; dit is een cijfer.
     * Ze horen als aparte stappen in het spoor, anders leest een meting
     * achteraf als iets wat een agent vond.
     */
    deskFeiten?: string | null;
  };
  /**
   * Decide and execute for THIS account.
   *
   * The whole decision is re-run per account on purpose. Sizing, the circuit
   * breaker and the risk checks all read account state, so an account that is
   * near its drawdown limit must be able to refuse a trade another account
   * takes. Mirroring one account's order onto the others would skip exactly
   * the checks that matter most on a prop account.
   */
  account?: MetaApiConfig;
  /** Which experiment round this account trades in. Decides whether edge
   *  sizing applies at all — see edgeMultiplierFor. */
  run?: string;
  /** Why this strategy/timeframe was chosen, and which framework candidates
   *  were not eligible — from agentAutopilot.strategyForSymbol. */
  selection?: string;
  indicatorHint?: {
    sma20?: number | null;
    sma50?: number | null;
    rsi14?: number | null;
    fvgCount?: number;
    obCount?: number;
    pdh?: number | null;
    pdl?: number | null;
  };
}): Promise<AgentRunResult> {
  const symbol = input.symbol.trim().toUpperCase();
  const steps: DecisionStep[] = [];

  // Every source is fetched together, but a failure in ONE of them must not
  // take the cycle with it. Before this, a plain Promise.all meant any thrown
  // error surfaced as `SYMBOL: cycle error — <message>` and the whole run for
  // every pair died: on 2026-08-18 that was MetaAPI answering "The quota has
  // been exceeded" to ten symbols in a row, and the agent recorded nothing at
  // all — no decision, no trace, nothing to learn from. A cycle that loses its
  // intel or its memory should still think and still write down what it saw.
  // The snapshot is load-bearing for a fill, not for a recorded HOLD: without
  // a broker price the account is unconfirmed, we log the decision, and we
  // send nothing.
  const settled = await Promise.allSettled([
    fetchTradeableSnapshot(symbol, input.timeframe ?? 'h1'),
    listIntelReports(),
    // De variant MET episode. buildTradingAgentContext gaf alleen de tekst
    // terug, en dan legt niets vast wélke herinneringen deze beslissing in
    // gingen -- waardoor er later ook niets te versterken valt. De tabel
    // agent_learning_episodes stond daardoor op nul rijen terwijl de hele
    // leerlus eromheen gebouwd en getest was.
    //
    // Het episodeId hoeft nergens heen: closeTradingEpisodeForTrade zoekt de
    // episode terug op symbool en openingstijd, juist zodat dit id geen hele
    // trade lang meegedragen hoeft te worden.
    buildTradingAgentContextWithEpisode(symbol),
    // Paper mirror — kept only for markPositions() continuity and the
    // trades-today frequency count below, both of which capture every
    // fill regardless of venue. It must NEVER feed equity, position, or
    // sizing math below; that all goes through `effective`, which reads
    // the real MetaAPI account whenever one is connected. He can only
    // learn from — and only avoid mistakes against — the account that's
    // actually real; a paper number that never truly moves teaches nothing.
    getDemoAccount(),
    getEffectiveAccountState(symbol, input.account),
    // THE ACCOUNT'S OWN PROFILE, not the desk-wide one.
    //
    // getRiskProfile has taken an accountId since the per-account keys were
    // introduced, and this call site never passed it — so the storage was per
    // account, the Accounts tab wrote per account, and every cycle read the
    // shared profile anyway. The breaker below compounded it: it gets the right
    // account's state and then measured it against `risk.maxDrawdownPct` from
    // the wrong profile. A prop challenge on a 6% drawdown was being sized, and
    // halted, on a personal demo's settings.
    getRiskProfile(input.account?.accountId ?? null),
    getLearningStats(),
  ]);

  const degraded: string[] = [];
  const took = <T,>(index: number, label: string, fallback: T): T => {
    const outcome = settled[index];
    if (outcome.status === 'fulfilled') return outcome.value as T;
    const why = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
    console.warn(`[tradingAgent] ${label} unavailable for ${symbol}: ${why}`);
    degraded.push(`${label}: ${why}`);
    return fallback;
  };

  // Snapshot is load-bearing for a FILL, not for a recorded HOLD.
  //
  // Gemeten 4 okt 2026: de lease tikte elk uur, elk paar stopte op
  // "no broker price", en er landde geen enkel besluitspoor. Gooien hier
  // maakte hetzelfde gat: de cyclus stierf voordat het journaal een HOLD
  // zag. Zonder bevestigde brokerprijs beslissen we HOLD en sturen we niets.
  const snapOutcome = settled[0];
  if (snapOutcome.status === 'rejected') {
    const detail = snapOutcome.reason instanceof Error
      ? snapOutcome.reason.message
      : String(snapOutcome.reason);
    return recordUnconfirmedDecision({
      symbol,
      reason: `market snapshot: ${detail}`,
      account: input.account,
      strategy: input.strategyName ?? input.strategy,
      timeframe: input.timeframe,
      autoExecute: input.autoExecute,
      upstream: input.upstream,
    });
  }

  for (const [index, label] of [[3, 'paper mirror'], [5, 'risk profile']] as const) {
    const outcome = settled[index];
    if (outcome.status === 'rejected') {
      const cause = outcome.reason;
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${label}: ${detail}`, { cause });
    }
  }
  const snap = snapOutcome.value;
  const account = (settled[3] as PromiseFulfilledResult<Awaited<ReturnType<typeof getDemoAccount>>>).value;
  const risk = (settled[5] as PromiseFulfilledResult<Awaited<ReturnType<typeof getRiskProfile>>>).value;

  // The rest degrade. Losing intel or memory makes a cycle less sharp; it does
  // not make it impossible, and a thinking-but-blinder agent that records what
  // it saw beats one that dies and records nothing.
  const reports = took(1, 'Intel reports', [] as Awaited<ReturnType<typeof listIntelReports>>);
  const memCtx = took(2, 'Agent memory', { context: '', episodeId: null as string | null }).context;
  // An empty record rather than null: "no history" is a real, meaningful state
  // the whole engine already handles (it is what a fresh agent has), whereas a
  // null would need a check at every one of the dozen sites that read it.
  // learnedMinConfidence stays at the default floor, so losing this file makes
  // the agent no bolder than usual.
  const learning = took(6, 'Learning stats', {
    tradesClosed: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    // Same neutral floor tradingLearningService starts a fresh agent on.
    learnedMinConfidence: 0.58,
    aggressiveness: 0,
    recentOutcomes: [],
    updatedAt: new Date().toISOString(),
  } as Awaited<ReturnType<typeof getLearningStats>>);

  // Refusing is the safe default: `available: false` is already the signal the
  // block below uses to stop this cycle sizing or placing anything, which is
  // exactly right when the balance could not be read.
  const effective = took(4, 'Live account', {
    isReal: false,
    available: false,
    unavailableReason: 'Account state unreadable this cycle',
    equity: 0,
    positionQty: () => 0,
  } as Awaited<ReturnType<typeof getEffectiveAccountState>>);

  // Recorded in the trace rather than only the console, so a quiet degradation
  // is visible on the ALGO tab instead of looking like a normal cycle.
  if (degraded.length) {
    steps.push(step(
      'data',
      `Degraded — ${degraded.length} source(s) unavailable`,
      degraded.join(' · '),
      0.2,
    ));
  }

  // No confirmed account, no fill. Checked before the circuit breaker so an
  // unreadable balance can never move the breaker's peak-equity high-water
  // mark, and before any sizing math runs at all.
  if (!effective.available) {
    return recordUnconfirmedDecision({
      symbol,
      reason: effective.unavailableReason ?? 'Live account unavailable',
      account: input.account,
      strategy: input.strategyName ?? input.strategy,
      timeframe: input.timeframe,
      autoExecute: input.autoExecute,
      upstream: input.upstream,
      extraSteps: steps,
    });
  }

  steps.push(step(
    'data',
    'Live market data',
    `${symbol} last=${snap.last.toFixed(4)} source=${snap.source} bars=${snap.bars.length} change=${snap.changePct?.toFixed(2) ?? 'n/a'}%`,
    1,
  ));

  // Hard equity-drawdown stop, checked before anything else decides whether
  // to trade. Independent of the learning knobs below — a fast, sharp
  // drawdown doesn't wait for enough closed trades to move a rolling
  // average. Once tripped it stays tripped (forcing HOLD every cycle) until
  // a human resets it from the Scorecard — see tradingCircuitBreakerService.
  const eqForBreaker = effective.equity;
  // Scoped to the account this decision is for. A shared high-water mark
  // across accounts subtracts one account's equity from another's peak — which
  // is exactly what forced every cycle to HOLD at "51.5% drawdown" while the
  // account it named sat flat at its starting balance.
  const breaker = await checkAndUpdateCircuitBreaker(
    eqForBreaker,
    trailingBreakerThreshold(risk),
    effective.isReal ? 'live' : 'paper',
    input.account?.accountId ?? null,
  );
  steps.push(step(
    'risk',
    breaker.tripped ? 'Circuit breaker TRIPPED' : 'Circuit breaker OK',
    breaker.tripped
      ? (breaker.trippedReason ?? 'Drawdown limit exceeded — reset manually from the Scorecard to resume.')
      : `equity $${eqForBreaker.toFixed(0)} (${effective.isReal ? 'live MT5' : 'paper'}) · peak $${breaker.peakEquity.toFixed(0)}`,
    breaker.tripped ? 0 : 1,
  ));

  if (input.indicatorHint) {
    const h = input.indicatorHint;
    steps.push(step(
      'data',
      'Desk indicators',
      [
        h.sma20 != null ? `SMA20=${Number(h.sma20).toFixed(4)}` : null,
        h.sma50 != null ? `SMA50=${Number(h.sma50).toFixed(4)}` : null,
        h.rsi14 != null ? `RSI=${Number(h.rsi14).toFixed(1)}` : null,
        h.fvgCount != null ? `FVG×${h.fvgCount}` : null,
        h.obCount != null ? `OB×${h.obCount}` : null,
        h.pdh != null ? `PDH=${Number(h.pdh).toFixed(4)}` : null,
        h.pdl != null ? `PDL=${Number(h.pdl).toFixed(4)}` : null,
      ].filter(Boolean).join(' · ') || 'no values',
      0.85,
    ));
  }

  const intel =
    reports.find(r => r.ticker === symbol && isUsableIntel(r)) ||
    reports.find(r => r.ticker.includes(symbol.split('-')[0]) && isUsableIntel(r));

  steps.push(step(
    'intel',
    intel ? 'Intel report loaded' : 'No intel — tape mode',
    intel
      ? `${intel.signal} @ ${(intel.confidence * 100).toFixed(0)}% · ${intel.thesis.slice(0, 200)}`
      : 'Run Research crew first for stronger edge.',
    intel ? intel.confidence : 0.3,
  ));

  if (input.selection) steps.push(step('score', 'Strategy selection', input.selection.slice(0, 900), 1));
  steps.push(step('memory', 'Agent memory', memCtx.slice(0, 320), 0.5));

  // The desk lanes, as this cycle's own input rather than as archaeology.
  // Recorded even when empty, because "Intel said nothing this cycle" and
  // "nobody asked Intel" are different failures and only one of them is worth
  // fixing.
  const deskRead = [
    input.upstream?.intel ? `INTEL: ${input.upstream.intel.trim().slice(0, 400)}` : null,
    input.upstream?.companion ? `COMPANION: ${input.upstream.companion.trim().slice(0, 400)}` : null,
  ].filter(Boolean).join('\n');

  // Gemeten feiten bóven de lane-meningen, in dezelfde stap.
  //
  // Geen eigen fase: `phase` in botTypes.ts is een vaste lijst die de UI ook
  // gebruikt om stappen te labelen, en daar een waarde bij verzinnen levert een
  // lege plek op in een scherm dat ik niet meemeet.
  //
  // Wel met een eigen kop, want het verschil telt: twee posities die op 0,9
  // lopen zijn één positie met dubbele inzet, en dat staat in geen enkele lijst
  // met open trades. Een meting is geen mening van een lane.
  const feitenBlok = input.upstream?.deskFeiten?.trim().slice(0, 1200)
    || 'GEMETEN: niets vers meegegeven — spreiding en volatiliteit zijn onbekend, niet gunstig.';

  steps.push(step(
    'desk',
    'Bureau: gemeten feiten + lanes',
    [feitenBlok, deskRead || 'Neither lane produced a read for this symbol this cycle.'].join('\n\n'),
    deskRead ? 0.55 : 0.3,
  ));

  const last = snap.last;
  await markPositions({ [symbol]: last });
  const bars = snap.bars;
  const sma20 = input.indicatorHint?.sma20 ?? sma(bars, 20);
  const sma50 = input.indicatorHint?.sma50 ?? sma(bars, Math.min(50, bars.length));
  const rsi14 = input.indicatorHint?.rsi14 ?? rsi(bars, 14);
  const atr14 = atr(bars, 14);

  let score = (intel ? signalToBias(intel.signal) : 0) * (intel?.confidence ?? 0.4);
  // learning.aggressiveness is deliberately NOT added here anymore — it used
  // to inflate this score on top of ALSO lowering learnedMinConfidence below,
  // double-counting the same rolling-window signal through two channels and
  // compounding exactly when a streak should invite more scrutiny, not less.
  // One lever (learnedMinConfidence) now carries that signal; aggressiveness
  // is kept only as a display mirror of it — see tradingLearningService.

  // Strategy-driven technical component when a genuinely distinct strategy
  // is selected — same computeStrategySignal() backtestEngine runs, so a
  // live cycle actually matches what its own backtest predicted. Falls
  // back to the generic SMA/RSI blend for proxy strategies or when no
  // strategy is passed (unchanged default behavior).
  const strategyIsDistinct = input.strategy != null && DISTINCT_STRATEGIES.has(input.strategy);
  const usesFrameworkSignal = input.strategySignalOverride != null;
  let strategySignalUsed: 'buy' | 'sell' | 'hold' | null = null;
  if (usesFrameworkSignal) {
    // A framework strategy (vbt:*, ml:*) the ledger selected — its live signal
    // was computed off-box and passed in. Drives the technical score exactly
    // like a distinct strategy's own signal.
    strategySignalUsed = input.strategySignalOverride!;
    if (strategySignalUsed === 'buy') score += 0.4;
    else if (strategySignalUsed === 'sell') score -= 0.4;
  } else if (strategyIsDistinct) {
    const series = buildStrategySeries(bars);
    strategySignalUsed = computeStrategySignal(input.strategy as StrategyId, series, series.closes.length - 1);
    if (strategySignalUsed === 'buy') score += 0.4;
    else if (strategySignalUsed === 'sell') score -= 0.4;
  } else {
    if (sma20 != null && last > sma20) score += 0.12;
    if (sma20 != null && last < sma20) score -= 0.12;
    if (sma50 != null && sma20 != null && sma20 > sma50) score += 0.08;
    if (rsi14 != null && rsi14 > 70) score -= 0.1;
    if (rsi14 != null && rsi14 < 30) score += 0.08;
  }
  if ((input.indicatorHint?.fvgCount || 0) > 0) score += 0.04;
  if ((input.indicatorHint?.obCount || 0) > 0) score += 0.04;
  if (/cut|stop|loss|failed/i.test(memCtx) && score > 0) score *= 0.85;

  steps.push(step(
    'score',
    'Edge score',
    strategyIsDistinct
      ? `score=${score.toFixed(3)} · strategy=${input.strategy} signal=${strategySignalUsed} · learnBias(display only, not in score)=${learning.aggressiveness.toFixed(2)} winRate=${(learning.winRate * 100).toFixed(0)}%`
      : `score=${score.toFixed(3)} · SMA20=${sma20?.toFixed(2) ?? 'n/a'} RSI=${rsi14?.toFixed(1) ?? 'n/a'}${input.strategy ? ` · strategy=${input.strategy} (proxy, no distinct logic yet)` : ''} · learnBias(display only, not in score)=${learning.aggressiveness.toFixed(2)} winRate=${(learning.winRate * 100).toFixed(0)}%`,
    Math.abs(score),
  ));

  // A clean signal from a genuinely-distinct strategy (the same logic its own
  // backtest just validated) is a real, standalone edge — it shouldn't need a
  // fresh research report to clear the confidence floor. Without this bonus a
  // clean strategy buy scores ~46% and is permanently blocked by the 58% floor,
  // so the agent could only ever trade when the full VPS research/LLM stack was
  // healthy AND producing confident intel — i.e. it never traded on the demo
  // account off its own setups when the crew was degraded. The learned floor
  // (recomputed from real outcomes) still applies on top, so a losing streak
  // still tightens selectivity; this only lets a proven technical setup stand
  // on its own.
  const strategyFired = (strategyIsDistinct || usesFrameworkSignal) && strategySignalUsed != null && strategySignalUsed !== 'hold';
  const strategyConfBonus = strategyFired ? 0.15 : 0;
  const confidence = Math.min(
    0.92,
    Math.max(0.35, Math.abs(score) * 0.75 + (intel?.confidence ?? 0.45) * 0.35 + strategyConfBonus),
  );

  let action: TradingAgentDecision['action'] = 'hold';
  if (score >= 0.35) action = 'buy';
  else if (score <= -0.35) action = 'sell';

  const posQty = effective.positionQty(symbol);
  if (action === 'sell' && posQty <= 0 && !risk.allowShort) {
    action = 'hold';
    steps.push(step('risk', 'No short', 'Sell signal but no long position and shorts disabled.', 0));
  }

  // HET BEWIJS DAT DIT ACCOUNT MAG GEBRUIKEN. Een funded/live account leert
  // zijn vertrouwensvloer en zijn sizing alleen van live/funded uitkomsten; een
  // reeks winsten op papier of demo maakt hem niet brutaler (evidence.ts).
  const envInfo = input.account
    ? await accountEnvironment(input.account.accountId).catch(() => ({ env: null, source: 'unknown' as const }))
    : { env: null, source: 'unknown' as const };
  const evidence = evidencePolicyFor(envInfo.env);
  const ruleCard = await ruleCardForEnvironment(envInfo.env);
  const wouldOpen = action === 'buy' || (action === 'sell' && posQty <= 0 && risk.allowShort);
  if (wouldOpen && ruleCard.volMax != null) {
    const ohlc = bars.map(b => ({ o: b.o, h: b.h, l: b.l, c: b.c }));
    if (volMaxBlocksEntry(ohlc, ohlc.length - 1, ruleCard.volMax)) {
      steps.push(step(
        'risk',
        'Vol filter',
        `ATR/median ATR above ${ruleCard.volMax} — same skip the paper evaluator uses`,
        0,
      ));
      action = 'hold';
    }
  }
  const knobs = learnedKnobsFor(learning, evidence);
  const minConf = Math.max(
    input.minConfidence ?? risk.minConfidence,
    knobs.learnedMinConfidence,
  );
  steps.push(step(
    'learn',
    'Evidence',
    `account environment ${envInfo.env ?? 'unknown'} (${envInfo.source}) · using ${evidence.label} · learned floor ${(knobs.learnedMinConfidence * 100).toFixed(0)}% from ${knobs.sample} outcome(s)`,
    envInfo.env ? 1 : 0.5,
  ));
  const riskPct = input.riskPct ?? risk.riskPerTradePct;
  const today = new Date().toISOString().slice(0, 10);

  // The day-limit reads the BROKER for a real account, not account.trades — the
  // paper mirror, which only holds fills AXE placed through this app and resets
  // with local state. On 8 September 18 XAUUSD orders reached one MT5 account in
  // 14 seconds under a cap of 20 because the cap counted that mirror instead of
  // what the broker actually held. brokerOpeningsTodayFor returns the account's
  // real opens today (null if unreadable → hold, never trade blind), and the
  // in-process tally covers a fill that hasn't surfaced in history yet, so a
  // burst inside one run cannot slip past its own orders. See dayLimitState.
  const tz = risk.resetTimezone || 'UTC';
  const brokerOpensToday = effective.isReal
    ? await brokerOpeningsTodayFor(input.account, tz)
    : null;
  const { tradesToday, unverified: dayCountUnverified } = dayLimitState({
    isReal: effective.isReal,
    brokerCount: brokerOpensToday,
    inProcessCount: placedTodayInProcess(input.account?.accountId ?? null, tz),
    paperCount: account.trades.filter(t => t.createdAt.startsWith(today)).length,
  });

  // DE ENE POORT. Dezelfde evaluatePreTradeGate die de handmatige knoppen op de
  // grafiek gebruiken (preTradeGateService); de controles stonden hier eerst
  // inline, en daardoor kon de grafiek ze overslaan. Volgorde en teksten zijn
  // ongewijzigd: breaker, onleesbare dag, volle dag, vertrouwen. Daarna, voor
  // een opening, de accountregels — zie verderop.
  //
  // Een onleesbare broker-telling houdt alleen een OPENING tegen, nooit een
  // exit, en herstelt zichzelf de volgende cyclus dat de broker antwoordt.
  const orderAccount = effective.isReal ? await resolveOrderAccount(input.account) : null;
  const gateBase = {
    origin: 'agent' as const,
    symbol,
    // Bij HOLD wordt er niets verstuurd; de poort draait toch, zodat breaker en
    // dagmaximum in het spoor staan zoals voorheen.
    side: (action === 'sell' ? 'sell' : 'buy') as 'buy' | 'sell',
    accountId: orderAccount?.accountId ?? null,
    mode: risk.mode,
    // Een onbeschikbaar account is hierboven al teruggekeerd.
    account: { known: true, available: true },
    breaker: { tripped: breaker.tripped, reason: breaker.trippedReason },
    dayLimit: { tradesToday, unverified: dayCountUnverified, max: risk.maxTradesPerDay },
    allowShort: risk.allowShort,
    longPositionQty: posQty,
    confidence: action === 'buy' || action === 'sell' ? { value: confidence, floor: minConf } : undefined,
  };
  let gate = evaluatePreTradeGate(gateBase);
  let blockedByRisk: string | undefined = gate.allowed ? undefined : gate.reason;

  steps.push(step(
    'risk',
    blockedByRisk ? 'Risk blocked' : 'Risk OK',
    blockedByRisk ||
      // The profile's origin is named on purpose: "is this account actually
      // using its own risk settings" is the question this line has to answer
      // without anyone reading code.
      `mode=${risk.mode} risk/trade=${(riskPct * 100).toFixed(2)}% maxDD=${((risk.maxDrawdownPct ?? 0.12) * 100).toFixed(1)}% minConf=${(minConf * 100).toFixed(0)}% tradesToday=${tradesToday}/${risk.maxTradesPerDay} profile=${input.account?.accountId ? `account ${input.account.accountId.slice(0, 8)}` : 'desk default'}`,
    blockedByRisk ? 0 : 1,
  ));

  // The funnel's verdict, made binding for OPENING only.
  //
  // It ranked the whole board and its answer used to do nothing but reorder a
  // queue, so a pair it dropped for a failed correlation or a reward-to-risk
  // under 2:1 could still be bought a few lines later. Reading the stored run
  // rather than awaiting a fresh one is deliberate: a ranking that delays the
  // trade it is ranking costs more than it saves, and a stale one stops binding
  // on its own (see funnelMandate).
  const mandate = openingMandate({
    symbol,
    ranking: await loadLastFunnelRun().catch(() => null),
  });
  if (mandate.binding) {
    steps.push(step(
      'risk',
      mandate.mayOpen ? 'Funnel: cleared to open' : 'Funnel: no new position',
      mandate.reason,
      mandate.mayOpen ? 1 : 0,
    ));
  }

  // STOP EERST, DAN DE GROOTTE.
  //
  // De stop werd pas uitgerekend nadat qty al vaststond uit equity × risk% /
  // koers — een notionele blootstelling. Risk/trade betekent nu wat het zegt:
  // het geld dat verloren gaat als deze stop raakt, met de tickwaarde die de
  // broker voor dit account opgeeft (positionSizing). ATR-stop zoals voorheen,
  // met 1% van de koers als terugval bij te weinig historie.
  const plannedLong = protectiveLevels({
    side: 'buy', entry: last, atr: atr14,
    atrMultiple: ruleCard.atrMultiple, rewardRisk: ruleCard.rewardRisk,
  });
  const slDistance = plannedLong.stopDistance;
  const opensLong = action === 'buy';
  // OPENING A SHORT — the case that once silently did not exist: allowShort
  // gated the action and sizing had no branch for it, so a SELL with shorts on
  // reached the ledger with qty = 0 and never the broker (2026-08-21, LTCUSD /
  // XAUUSD). It is sized exactly like a long below.
  const opensShort = action === 'sell' && posQty <= 0 && risk.allowShort;
  const closesLong = action === 'sell' && posQty > 0;
  const edge = await edgeMultiplierFor(symbol, input.strategyName ?? input.strategy, input.run, evidence);

  let lots = 0;
  let unitsPerLot = 1;
  let riskBudget = 0;
  let riskAtStop = 0;
  let sizingNote = edge.reason;
  let stopLoss: number | null = null;
  let takeProfit: number | null = null;

  if ((opensLong || opensShort) && !blockedByRisk && mandate.mayOpen && orderAccount) {
    const plan = protectiveLevels({
      side: opensLong ? 'buy' : 'sell', entry: last, atr: atr14,
      atrMultiple: ruleCard.atrMultiple, rewardRisk: ruleCard.rewardRisk,
    });
    stopLoss = plan.stopLoss;
    takeProfit = plan.takeProfit;
    // TIME MACHINE (uit de day-trader-skill): deze stop en dit doel, 2000 keer
    // nagespeeld op de eigen recente candles. Het ledger koos de strategie op
    // maanden backtest; dit kijkt of DEZE order in DEZE markt meer dan een
    // muntworp is. Draait vóór de broker-specificatie en het account-snapshot,
    // zodat een nee geen MetaAPI-aanroep kost.
    const tm = timeMachineVerdict({
      bars, side: opensLong ? 'buy' : 'sell', entry: last, stop: plan.stopLoss, target: plan.takeProfit,
      seed: seedFrom(`${symbol}|${bars[bars.length - 1]?.t ?? ''}|${input.strategy ?? ''}`),
    });
    steps.push(step('risk', tm.allow ? 'Time Machine: OK' : 'Time Machine: blocked', tm.detail, tm.allow ? 1 : 0));
    if (!tm.allow) blockedByRisk = `Time Machine: ${tm.detail}`;
    const [spec, snap] = blockedByRisk
      ? [{ ok: false as const, error: 'skipped' }, { ok: false as const, error: 'skipped' }]
      : await Promise.all([
      loadInstrumentSpec(orderAccount, symbol),
      readAccountRiskSnapshot(orderAccount, risk),
    ]);
    if (!tm.allow) {
      // De reden staat al in blockedByRisk; spec en snapshot zijn niet opgevraagd.
    } else if (!spec.ok) {
      blockedByRisk = `Instrument spec unreadable (${spec.error}) — cannot size by risk`;
    } else if (!snap.ok) {
      blockedByRisk = `Account rules unreadable (${snap.error}) — refusing to open blind`;
    } else {
      unitsPerLot = spec.spec.contractSize;
      riskBudget = sizingBaseAmount(risk, snap.snapshot) * riskPct * edge.multiplier;
      const sized = sizeLotsForRisk({ riskBudget, entry: last, stop: stopLoss, spec: spec.spec });
      if (sized.refused) {
        blockedByRisk = `Sizing: ${sized.refused}`;
      } else {
        lots = sized.lots;
        riskAtStop = sized.riskAtStop;
        sizingNote = `${edge.reason} · ${spec.spec.source} spec tick=${spec.spec.tickSize} tickValue=${spec.spec.lossTickValue.toFixed(4)} ${snap.snapshot.currency ?? ''}`.trim();
        // De accountregels, met het risico van DEZE order tot zijn stop.
        gate = evaluatePreTradeGate({
          ...gateBase,
          rules: await rulesFromSnapshot(risk, snap.snapshot, symbol, sized.riskAtStop),
        });
        await tripOnHardBreach(gate, orderAccount, snap.snapshot.equity);
        if (!gate.allowed) {
          blockedByRisk = gate.reason;
          lots = 0;
        }
        const ruleChecks = gate.checks.filter(c => !['account', 'breaker', 'dayLimit', 'allowShort', 'confidence'].includes(c.id));
        if (ruleChecks.length) {
          steps.push(step(
            'risk',
            gate.allowed ? 'Account rules OK' : 'Account rules blocked',
            ruleChecks.map(c => `${c.status} ${c.id}: ${c.detail}`).join(' · '),
            gate.allowed ? 1 : 0,
          ));
        }
      }
    }
    if (lots <= 0) { stopLoss = null; takeProfit = null; }
  } else if (closesLong && !blockedByRisk) {
    // Closing is never gated by the funnel or the account rules — a pair that
    // stopped being a finalist is exactly the one most likely to need an exit.
    // posQty is the broker's own volume in lots, so the whole long is closed.
    lots = posQty;
  }

  steps.push(step(
    'size',
    'Position sizing',
    lots > 0 && !closesLong
      ? `risk budget ${riskBudget.toFixed(2)} (${(riskPct * 100).toFixed(2)}% of ${risk.sizingBase ?? 'equity'}) → ${lots} lots · ${riskAtStop.toFixed(2)} lost at stop (${slDistance.toFixed(5)} away) · sizing: ${sizingNote}`
      : closesLong && lots > 0
        ? `close ${lots} lots (existing long)`
        : `no size — ${blockedByRisk ?? (action === 'hold' ? 'HOLD' : 'not opening')}`,
    lots,
  ));
  if (lots > 0 && stopLoss != null) {
    steps.push(step(
      'size',
      'Protective levels',
      `ATR14=${atr14?.toFixed(4) ?? 'n/a (flat 1% fallback)'} · SL=${stopLoss.toFixed(5)} (${ruleCard.atrMultiple}x) · TP=${takeProfit?.toFixed(5)} (${ruleCard.rewardRisk ?? '—'}R)`,
    ));
  }
  // Het papieren spiegelboek rekent in eenheden, de broker in lots.
  const qty = lots > 0 ? lots * unitsPerLot : 0;

  const rationale = [
    `Agent ${symbol} @ ${last.toFixed(4)} (${snap.source}).`,
    intel
      ? `Intel ${intel.signal} ${(intel.confidence * 100).toFixed(0)}%: ${intel.thesis.slice(0, 160)}`
      : 'Tape-only (no completed intel).',
    `Score ${score.toFixed(3)} → ${action.toUpperCase()} conf ${(confidence * 100).toFixed(0)}%.`,
    blockedByRisk ? `RISK: ${blockedByRisk}` : `Size ${lots} lots${riskAtStop > 0 ? ` (${riskAtStop.toFixed(2)} at stop)` : ''}.`,
    `Learn: winRate ${(learning.winRate * 100).toFixed(0)}% minConf ${knobs.learnedMinConfidence.toFixed(2)} (${evidence.label}).`,
  ].join(' ');

  const decision: TradingAgentDecision = {
    id: crypto.randomUUID?.() ?? `dec-${Date.now()}`,
    symbol,
    action,
    qty: qty || undefined,
    confidence,
    rationale,
    inputs: {
      lastPrice: last,
      signal: intel?.signal,
      intelId: intel?.id,
      memoryKeys: ['ta:context', 'risk', 'learning'],
    },
    createdAt: new Date().toISOString(),
  };

  if (action !== 'hold') {
    await rememberTradeDecision(decision);
  }
  if (intel?.thesis) await rememberOpenThesis(symbol, intel.thesis);

  // Alleen een echte actie gaat het geheugen in. HOLD was elke cyclus een rij.
  await recordTrade({
    id: decision.id,
    symbol,
    action,
    qty: qty || undefined,
    confidence,
    rationale,
    context: {
      lastPrice: last,
      indicators: { score, source: snap.source, blockedByRisk: blockedByRisk || null },
      intelIds: intel?.id ? [intel.id] : [],
    },
    createdAt: decision.createdAt,
  });

  if (intel?.thesis) {
    // Snapshot the research as it stood at decision time — the live report can
    // be superseded later, and a post-mortem needs what was actually on the
    // table, not what the crew concluded afterwards.
    await recordIntelSnapshot({
      symbol,
      cycleId: intel.id,
      signal: intel.signal,
      thesis: intel.thesis,
    });
    await recordThesis(symbol, intel.thesis, intel.confidence);
  }

  const shouldExec =
    Boolean(input.autoExecute) &&
    !blockedByRisk &&
    (action === 'buy' || action === 'sell') &&
    qty > 0;

  let tradeId: string | undefined;
  let error: string | undefined;
  let placedResult: { ok: boolean; error?: string; tradeId?: string | null; price?: number | null; closed?: boolean } | null = null;

  if (shouldExec) {
    // Een long sluiten is een sluiting per positie-id, geen nieuwe SELL-order:
    // op een hedgingaccount zou die een short openen naast de long.
    const placed = closesLong
      ? await brokerCloseLongs({ account: input.account, symbol, reason: rationale.slice(0, 400) })
        .then(r => ({ ok: r.ok, error: r.error, price: r.price, tradeId: undefined as string | undefined }))
      : await brokerPlaceOrder({
      account: input.account,
      symbol,
      side: action === 'buy' ? 'buy' : 'sell',
      qty,
      lots,
      reason: rationale.slice(0, 400),
      confidence,
      intelReportId: intel?.id,
      stopLoss,
      takeProfit,
      strategy: input.strategyName ?? input.strategy,
      timeframe: input.timeframe,
      // shouldExec vereist !blockedByRisk, dus de poort heeft toegelaten.
      clearance: gate.clearance!,
    });
    placedResult = { ok: placed.ok, error: placed.error, tradeId: placed.tradeId ?? null, price: placed.price ?? null, closed: closesLong };
    if (!placed.ok) {
      error = placed.error;
      steps.push(step('execute', 'Order rejected', placed.error || 'unknown', 0));
      await rememberLesson(symbol, `Order rejected: ${placed.error}`);
      // A rejected order is a process failure, not a market loss — file it
      // where the agent reads before sizing the next one.
      await recordMistake({
        tradeId: decision.id,
        symbol,
        kind: 'execution',
        detail: `Order rejected by broker: ${placed.error ?? 'unknown'}`,
        correction: 'Verify buying power, symbol tradability and order type before sizing.',
      });
    } else {
      tradeId = placed.tradeId;
      decision.executedTradeId = tradeId;
      steps.push(step('execute', 'Demo fill', `${action.toUpperCase()} ${lots} lots @ ${placed.price}`, 1));
      await rememberTradeDecision(decision);
      await rememberLesson(symbol, `Filled ${action} ${lots} lots @ ${placed.price}`, confidence);
    }
  } else {
    steps.push(step(
      'execute',
      'No fill',
      blockedByRisk || (action === 'hold' ? 'HOLD' : 'autoExecute off or qty=0'),
      0,
    ));
  }

  steps.push(step(
    'learn',
    'Learning state',
    learning.lastLesson ||
      `trades=${learning.tradesClosed} winRate=${(learning.winRate * 100).toFixed(0)}% minConf=${learning.learnedMinConfidence.toFixed(2)}`,
    learning.winRate,
  ));

  // Wat een opening tegenhield zonder blockedByRisk te zetten: de funnel, of
  // geen orderaccount om tegen te sizen. Zonder deze regel las een geweigerde
  // koop als "BLOCK: No size" en moest je het spoor lezen om te weten waarom.
  const wantsOpen = opensLong || opensShort;
  const verdictBlock = blockedByRisk
    ?? (wantsOpen && mandate.binding && !mandate.mayOpen ? `Funnel: ${mandate.reason}` : undefined)
    ?? (wantsOpen && !orderAccount ? 'No live order account — nothing sized or sent' : undefined);

  const trace: ThinkingTrace = {
    decisionId: decision.id,
    symbol,
    steps,
    finalAction: action,
    confidence,
    blockedByRisk,
    createdAt: new Date().toISOString(),
    // Same two values already written onto the decision at line ~557, so the
    // trace and the decision can no longer disagree about who decided.
    strategy: input.strategyName ?? input.strategy,
    timeframe: input.timeframe,
    verdict: buildDecisionVerdict({
      symbol,
      action,
      strategy: input.strategyName ?? input.strategy,
      timeframe: input.timeframe,
      confidence,
      confidenceFloor: minConf,
      research: intel ? { signal: intel.signal, confidence: intel.confidence, thesis: intel.thesis.slice(0, 280) } : null,
      intelText: input.upstream?.intel,
      companionText: input.upstream?.companion,
      gates: gate.checks,
      sizing: action === 'hold' ? null : {
        lots, riskPct, riskAtStop,
        stopDistance: closesLong ? null : slDistance,
        stopLoss, takeProfit, note: closesLong ? 'closing the existing long' : sizingNote,
      },
      account: { id: orderAccount?.accountId ?? input.account?.accountId ?? null, environment: envInfo.env, live: effective.isReal },
      blockReason: verdictBlock,
      autoExecute: Boolean(input.autoExecute),
      placed: placedResult,
    }),
  };
  await saveThinkingTrace(trace);

  return {
    decision,
    trace,
    tradeId,
    error,
    accountCash: effective.isReal ? effective.equity : account.cash,
    blockedByRisk,
    message: `${action.toUpperCase()} ${symbol} conf=${(confidence * 100).toFixed(0)}%${tradeId ? ` · fill ${tradeId}` : blockedByRisk ? ` · ${blockedByRisk}` : ''}`,
  };
}

/**
 * INTEL HAS A SHELF LIFE, and until now it had none.
 *
 * The engine took the newest report with status 'complete' and never looked at
 * its date. Measured 2026-08-21: the newest completed report in the whole store
 * was from 18 August, most were from the 11th, and nothing had completed in
 * three days — the research team had been dark since Gemini (the primary slot)
 * started failing. Meanwhile every XAUUSD decision on the desk read
 * "Intel SELL 61%" and scored against a thesis written ten days earlier.
 *
 * A ten-day-old view of gold is not intelligence, it is archaeology, and
 * presenting it as intel is worse than having none: the agent weights it,
 * the confidence it produces looks earned, and the desk cannot tell the
 * difference. Past the window a report is ignored and the decision says
 * "Tape-only" — which is true, and which is a state the engine already
 * handles properly.
 *
 * Twelve hours: long enough to survive a provider outage of a few cycles,
 * short enough that a thesis still describes the tape it was written about.
 */
const INTEL_MAX_AGE_MS = 12 * 60 * 60_000;

export function isUsableIntel(r: { status?: string; createdAt?: string }): boolean {
  if (r.status !== 'complete') return false;
  const at = Date.parse(r.createdAt ?? '');
  // A report with no readable timestamp cannot be shown to be fresh, and the
  // safe reading of "unknown age" is "too old" — the alternative is trusting
  // the exact thing that cannot be checked.
  if (!Number.isFinite(at)) return false;
  return Date.now() - at <= INTEL_MAX_AGE_MS;
}

export async function latestIntelForSymbol(symbol: string): Promise<TradingIntelReport | null> {
  const reports = await listIntelReports();
  const s = symbol.toUpperCase();
  return (
    reports.find(r => r.ticker === s && isUsableIntel(r)) ||
    reports.find(r => r.ticker.startsWith(s.split('-')[0]) && isUsableIntel(r)) ||
    null
  );
}
