/**
 * De bevroren evaluator. De verbeterlus mag dit bestand niet herschrijven.
 *
 * Negen poorten, in deze volgorde van goedkoop naar duur. Een kandidaat
 * blijft alleen als élke poort PASS is. Ontbrekende data is REJECT, geen
 * voordeel van de twijfel — dat is de les uit de Claude-250-desk.
 *
 * De simulator is dezelfde als de Strategy Lab (simulateAccount): vulling op
 * de open van de volgende bar, stop-eerst, kosten altijd. Geen tweede pad.
 */

import { simulateAccount, type LabBar, type LabConfig, type LabMetrics, type LabRun } from '@/domain/tradingIntel/strategyLab/simulate';
import { estimateInstrument } from '@/domain/tradingIntel/strategyLab/instrumentEstimate';
import { atrAt, type OhlcLike } from '@/domain/tradingIntel/strategyLab/tradePlan';
import { splitByTime, type Range } from '@/domain/tradingIntel/strategyLab/robustness';
import { causalityOk } from './causality';
import { luckBar, sharpeOf } from './luckBar';
import { neighbours, validateRuleCard } from './ruleCard';
import { fingerprint } from './hash';
import {
  EVAL_GATES, HARNESS_ID,
  type EvalGate, type EvalRecord, type EvalSegment, type FailureLabel,
  type RuleCard, type SignalFn,
} from './types';

const MIN_TRADES_TRAIN = 30;
export const MIN_TRADES_VAL = 15;

/** Nooit nul: de Claude-250-regel "no zero-cost fills". */
export const DEFAULT_COSTS = { spread: 0.3, commissionPerLot: 0.07, slippage: 0.1 };

export function datasetId(bars: readonly LabBar[]): string {
  if (!bars.length) return 'empty';
  return fingerprint({
    n: bars.length,
    first: bars[0].time,
    last: bars[bars.length - 1].time,
    a: bars[0].close,
    z: bars[bars.length - 1].close,
  });
}

function defaultLabConfig(card: RuleCard, costMult = 1): LabConfig {
  const c = DEFAULT_COSTS;
  return {
    startingBalance: 100_000,
    sizing: { mode: 'risk', riskPct: 0.01 },
    instrument: estimateInstrument('XAUUSD'),
    costs: {
      spread: c.spread * costMult,
      commissionPerLot: c.commissionPerLot * costMult,
      slippage: c.slippage * costMult,
    },
    atrMultiple: card.atrMultiple,
    rewardRisk: card.rewardRisk,
    warmupBars: 60,
    exitOnOppositeSignal: true,
  };
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * Zelfde filter als de evaluator: sla een instap over als ATR / mediane ATR
 * boven `volMax` zit. Geëxporteerd zodat de paper-motor dezelfde pieken
 * overslaat — anders keurt de lus een vol-filter goed dat live/demo nooit
 * uitvoert.
 */
export function volMaxBlocksEntry(
  bars: readonly OhlcLike[],
  i: number,
  volMax: number | null,
): boolean {
  if (volMax == null) return false;
  const a = atrAt(bars, i);
  if (a == null || a <= 0) return true;
  const known: number[] = [];
  for (let k = 60; k <= i; k++) {
    const x = atrAt(bars, k);
    if (x != null) known.push(x);
  }
  const med = median(known);
  return med > 0 && a / med > volMax;
}

function withVolFilter(signal: SignalFn, volMax: number | null): SignalFn {
  if (volMax == null) return signal;
  return (bars, i) => {
    const raw = signal(bars, i);
    if (raw === 'hold') return raw;
    const ohlc: OhlcLike[] = [];
    for (let k = 0; k <= i; k++) ohlc.push({ o: bars[k].open, h: bars[k].high, l: bars[k].low, c: bars[k].close });
    if (volMaxBlocksEntry(ohlc, i, volMax)) return 'hold';
    return raw;
  };
}

export function runCard(
  bars: readonly LabBar[],
  signal: SignalFn,
  card: RuleCard,
  costMult = 1,
  range?: Range,
): LabRun {
  const cfg = defaultLabConfig(card, costMult);
  const wrapped = withVolFilter(signal, card.volMax);
  if (!range) return simulateAccount(bars, i => wrapped(bars, i), cfg);
  const start = Math.max(0, range.from - 60);
  const slice = bars.slice(start, range.to + 1);
  return simulateAccount(slice, i => wrapped(bars, start + i), {
    ...cfg,
    warmupBars: range.from - start,
  });
}

function barReturns(run: LabRun): number[] {
  const eq = run.equity;
  const out: number[] = [];
  for (let i = 1; i < eq.length; i++) {
    const prev = eq[i - 1].equity;
    out.push(prev > 0 ? eq[i].equity / prev - 1 : 0);
  }
  return out;
}

function segmentOf(run: LabRun): EvalSegment {
  return {
    metrics: run.metrics,
    sharpe: sharpeOf(barReturns(run)),
    netReturn: run.metrics.netReturnPct,
    trades: run.metrics.totalTrades,
  };
}

function buyHoldSharpe(bars: readonly LabBar[], range: Range): number {
  const slice = bars.slice(range.from, range.to + 1);
  if (slice.length < 8) return 0;
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    if (slice[i - 1].open > 0) rets.push(slice[i].open / slice[i - 1].open - 1);
  }
  return sharpeOf(rets);
}

function labelsFrom(reasons: readonly EvalGate[], valNet: number): FailureLabel[] {
  const out: FailureLabel[] = [];
  if (reasons.includes('oos_luck') || reasons.includes('baseline')) out.push(valNet <= 0 ? 'NEGATIVE_NET' : 'NO_EDGE');
  if (reasons.includes('costs')) out.push('COST_DRAG');
  if (reasons.includes('trades')) out.push('TOO_FEW_TRADES');
  if (reasons.includes('walk_forward')) out.push('WALK_FORWARD');
  if (reasons.includes('plateau')) out.push('SPIKE');
  if (reasons.includes('fragility')) out.push('FRAGILE');
  if (reasons.includes('lookahead')) out.push('LOOKAHEAD');
  if (reasons.includes('survivorship')) out.push('SURVIVORSHIP');
  return out;
}

function emptyMetrics(): LabMetrics {
  return {
    startingBalance: 100_000, endingBalance: 100_000, netProfit: 0, netReturnPct: 0,
    totalTrades: 0, wins: 0, losses: 0, winRate: 0, profitFactor: 0,
    avgWin: 0, avgLoss: 0, expectancy: 0, avgR: 0, maxDrawdownPct: 0,
    maxDrawdownMoney: 0, maxConsecutiveLosses: 0, commissionPaid: 0,
    exposurePct: 0, bars: 0, tradingDays: 0, firstTime: null, lastTime: null,
    blockedByRule: {},
  };
}

const EMPTY_SEG: EvalSegment = { metrics: emptyMetrics(), sharpe: 0, netReturn: 0, trades: 0 };

export interface EvaluateInput {
  bars: readonly LabBar[];
  signal: SignalFn;
  card: RuleCard;
  nTrials: number;
  baseline?: RuleCard | null;
  /** Alleen true als deze reeks een levend instrument is, geen verdwenen namen. */
  survivorshipFree: boolean;
  /** Dure poorten (plateau, fragility) alleen als de goedkope het nog kunnen redden. */
  full?: boolean;
}

/**
 * Zelfde invoer, zelfde record. De trial-teller komt van het journaal, niet
 * van de aanroeper — anders zet een voorsteller de geluksbar terug op nul.
 */
export function evaluate(input: EvaluateInput): EvalRecord {
  const card = validateRuleCard(input.card);
  const bars = input.bars;
  const n = bars.length;
  const dataset = datasetId(bars);
  const fail = (reasons: EvalGate[], extra: Partial<EvalRecord> = {}): EvalRecord => {
    const rec: EvalRecord = {
      params: card, dataset, nTrials: input.nTrials,
      train: EMPTY_SEG, val: EMPTY_SEG, luckBar: 0, buyHoldValSharpe: 0,
      neighboursPositive: null, full: false,
      checks: Object.fromEntries(reasons.map(g => [g, false])),
      verdict: 'REJECT', reasons, failureLabels: labelsFrom(reasons, 0),
      harness: HARNESS_ID, ...extra,
    };
    return rec;
  };

  if (n < 200) return fail(['trades', 'survivorship'].filter(g => g === 'trades' || !input.survivorshipFree) as EvalGate[]);

  const [trainR, valR] = splitByTime(n, [0.5, 0.25, 0.25]);
  const trainRun = runCard(bars, input.signal, card, 1, trainR);
  const valRun = runCard(bars, input.signal, card, 1, valR);
  const val2 = runCard(bars, input.signal, card, 2, valR);
  const train = segmentOf(trainRun);
  const val = segmentOf(valRun);
  const bh = buyHoldSharpe(bars, valR);
  const bar = luckBar(Math.max(1, input.nTrials), Math.max(1, val.trades || (valR.to - valR.from)));

  let baseOk: boolean;
  if (input.baseline) {
    const baseVal = runCard(bars, input.signal, input.baseline, 1, valR);
    baseOk = val.netReturn > baseVal.metrics.netReturnPct && val.netReturn > 0;
  } else {
    baseOk = val.sharpe > Math.max(bh, 0) && val.netReturn > 0;
  }

  const valLen = valR.to - valR.from + 1;
  const foldSize = Math.max(1, Math.floor(valLen / 3));
  let positiveFolds = 0;
  for (let f = 0; f < 3; f++) {
    const from = valR.from + f * foldSize;
    const to = f === 2 ? valR.to : from + foldSize - 1;
    if (from > to) continue;
    if (runCard(bars, input.signal, card, 1, { from, to }).metrics.netProfit > 0) positiveFolds += 1;
  }

  const checks: Partial<Record<EvalGate, boolean>> = {
    oos_luck: val.sharpe > bar && val.netReturn > 0,
    baseline: baseOk,
    costs: val.netReturn > 0 && val2.metrics.netReturnPct > 0,
    trades: train.trades >= MIN_TRADES_TRAIN && val.trades >= MIN_TRADES_VAL,
    walk_forward: positiveFolds >= 2,
    survivorship: input.survivorshipFree === true,
  };

  const cheapFail = EVAL_GATES.filter(g => g in checks && checks[g] === false);
  const runExpensive = input.full !== false && (input.full === true || cheapFail.length === 0);

  let neighboursPositive: number | null = null;
  if (runExpensive) {
    const nbs = neighbours(card);
    const nbVal = nbs.map(q => runCard(bars, input.signal, q, 1, valR).metrics.netReturnPct);
    neighboursPositive = nbVal.length ? nbVal.filter(v => v > 0).length / nbVal.length : 1;
    const nbMed = nbVal.length ? median(nbVal) : val.netReturn;
    checks.plateau = neighboursPositive >= 0.7 && nbMed >= 0.5 * val.netReturn;

    let fragileOk = 0;
    for (const mult of [0.9, 1.1, 1.25, 1.5, 2]) {
      if (runCard(bars, input.signal, card, mult, valR).metrics.netReturnPct > 0) fragileOk += 1;
    }
    checks.fragility = fragileOk >= 4;
    checks.lookahead = causalityOk(bars, withVolFilter(input.signal, card.volMax));
  }

  const reasons = EVAL_GATES.filter(g => checks[g] === false);
  return {
    params: card, dataset, nTrials: input.nTrials, train, val, luckBar: bar,
    buyHoldValSharpe: bh, neighboursPositive, full: runExpensive, checks,
    verdict: reasons.length ? 'REJECT' : 'PASS',
    reasons, failureLabels: labelsFrom(reasons, val.netReturn), harness: HARNESS_ID,
  };
}

export interface SealedResult {
  ok: boolean;
  netReturn: number;
  sharpe: number;
  trades: number;
  buyHoldSharpe: number;
}

export function sealedCheck(
  bars: readonly LabBar[],
  signal: SignalFn,
  card: RuleCard,
): SealedResult {
  const [, , testR] = splitByTime(bars.length, [0.5, 0.25, 0.25]);
  const run = runCard(bars, signal, card, 1, testR);
  const m = segmentOf(run);
  const bh = buyHoldSharpe(bars, testR);
  return {
    ok: m.netReturn > 0 && m.sharpe > 0 && m.trades >= MIN_TRADES_VAL,
    netReturn: m.netReturn,
    sharpe: m.sharpe,
    trades: m.trades,
    buyHoldSharpe: bh,
  };
}

export class SealedTestBurned extends Error {
  constructor(dataset: string) {
    super(`sealed test for ${dataset} already used — needs new data`);
    this.name = 'SealedTestBurned';
  }
}

/** Eén blik per dataset. Een tweede is tunen op de test. */
export class SealedTest {
  private looks = new Map<string, number>();
  count(dataset: string): number { return this.looks.get(dataset) ?? 0; }
  /** Herstel na persist: deze dataset is al bekeken. */
  hydrate(dataset: string): void { this.looks.set(dataset, 1); }
  /** Wat fromState moet bewaren — zonder dit blijft de volgende cyclus de hold-out zien. */
  dump(): Record<string, number> {
    return Object.fromEntries(this.looks);
  }
  look(bars: readonly LabBar[], signal: SignalFn, card: RuleCard): SealedResult {
    const id = datasetId(bars);
    if ((this.looks.get(id) ?? 0) >= 1) throw new SealedTestBurned(id);
    this.looks.set(id, 1);
    return sealedCheck(bars, signal, card);
  }
}
