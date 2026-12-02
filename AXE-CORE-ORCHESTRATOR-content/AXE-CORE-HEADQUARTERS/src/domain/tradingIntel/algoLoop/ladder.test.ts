import { describe, it, expect } from 'vitest';
import { deflatedSharpe, runLadder, LADDER_STAGES } from './ladder';
import { HARNESS_ID, BASE_RULE_CARD, type EvalRecord } from './types';

function rec(over: Partial<EvalRecord> = {}): EvalRecord {
  const empty = {
    startingBalance: 100_000, endingBalance: 100_000, netProfit: 0, netReturnPct: 0,
    totalTrades: 20, wins: 10, losses: 10, winRate: 0.5, profitFactor: 1.2,
    avgWin: 1, avgLoss: 1, expectancy: 0, avgR: 0, maxDrawdownPct: 0.02,
    maxDrawdownMoney: 0, maxConsecutiveLosses: 0, commissionPaid: 0,
    exposurePct: 0, bars: 100, tradingDays: 10, firstTime: null, lastTime: null,
    blockedByRule: {},
  };
  const seg = { metrics: empty, sharpe: 1.4, netReturn: 0.04, trades: 20 };
  return {
    params: BASE_RULE_CARD, dataset: 'x', nTrials: 3,
    train: seg, val: seg, luckBar: 0.2, buyHoldValSharpe: 0.1,
    neighboursPositive: 0.8, full: true,
    checks: {
      oos_luck: true, baseline: true, costs: true, trades: true,
      walk_forward: false, plateau: true, fragility: true, lookahead: true, survivorship: true,
    },
    verdict: 'REJECT', reasons: ['walk_forward'], failureLabels: ['WALK_FORWARD'],
    harness: HARNESS_ID, ...over,
  };
}

describe('validation ladder', () => {
  it('maakt van V4 hoogstens een waarschuwing — walk-forward faalt de ladder niet', () => {
    const report = runLadder({
      eval: rec(), sealed: null, profitableBlocks: 3, blockCount: 4,
      monteCarlo: { probLoss: 0, maxDrawdown: { p5: 0.01, p50: 0.02, p95: 0.04 } },
      incubationKill: null,
    });
    expect(report.rows.find(r => r.stage === 'V4')?.mark).toBe('WARN');
    expect(report.hardFail).toBe(false);
    expect(report.warnings.some(w => /walk-forward/i.test(w))).toBe(true);
  });

  it('retireert bij V6 fail en telt een te lage deflated Sharpe als fail', () => {
    const weak = rec({ nTrials: 40, val: { ...rec().val, sharpe: 0.2 } });
    const report = runLadder({
      eval: weak, sealed: { ok: false, netReturn: -0.01, sharpe: -0.2, trades: 4, buyHoldSharpe: 0 },
      profitableBlocks: 3, blockCount: 4, monteCarlo: null, incubationKill: null,
    });
    expect(report.retireHoldout).toBe(true);
    expect(report.rows.find(r => r.stage === 'V6')?.mark).toBe('FAIL');
    expect(report.rows.find(r => r.stage === 'V5')?.mark).toBe('FAIL');
    expect(report.hardFail).toBe(true);
    expect(deflatedSharpe(0.2, 40)).toBeLessThan(0.5);
    expect(LADDER_STAGES).toContain('P');
  });
});
