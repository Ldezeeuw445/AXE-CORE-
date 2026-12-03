import { describe, it, expect } from 'vitest';
import { matchIncubation, verifyTrades } from './verifier';
import { BASE_RULE_CARD } from './types';
import type { LabBar, LabTrade } from '@/domain/tradingIntel/strategyLab/simulate';

const T0 = Date.parse('2024-01-02T00:00:00Z');
const bars: LabBar[] = Array.from({ length: 8 }, (_, i) => {
  const o = 2000 + i;
  return {
    time: new Date(T0 + i * 3_600_000).toISOString(),
    open: o, close: o + 1, high: o + 2, low: o - 1,
  };
});

function trade(over: Partial<LabTrade> & Pick<LabTrade, 'id' | 'signalIndex' | 'entryIndex'>): LabTrade {
  const entry = bars[over.entryIndex];
  return {
    side: 'buy',
    exitIndex: over.entryIndex + 1,
    entryTime: entry.time,
    exitTime: bars[over.entryIndex + 1]?.time ?? entry.time,
    entryPrice: entry.open,
    exitPrice: entry.open + 1,
    stopLoss: entry.open - 5,
    takeProfit: entry.open + 8,
    lots: 0.1,
    riskAtEntry: 10,
    grossPnl: 100,
    commission: 1,
    pnl: 99,
    rMultiple: 1,
    exitReason: 'target',
    balanceAfter: 100_099,
    ...over,
  };
}

describe('verifier', () => {
  it('keurt een next-bar fill goed en noemt P&L niet als reden', () => {
    const report = verifyTrades([trade({ id: 1, signalIndex: 2, entryIndex: 3 })], bars, BASE_RULE_CARD);
    expect(report.status).toBe('CONFORMS');
    expect(report.pnlMentioned).toBe(false);
    expect(JSON.stringify(report.defects)).not.toMatch(/pnl|profit/i);
  });

  it('wijst een look-ahead fill af, ook als de trade winst liet zien', () => {
    const report = verifyTrades(
      [trade({ id: 2, signalIndex: 3, entryIndex: 3, pnl: 9_999, grossPnl: 9_999 })],
      bars,
      BASE_RULE_CARD,
    );
    expect(report.status).toBe('DEFECTS');
    expect(report.defects.some(d => d.rule === 'next-bar fill')).toBe(true);
  });

  it('weigerd dat de builder zichzelf verifieert', () => {
    expect(() => verifyTrades([], bars, BASE_RULE_CARD, 'builder')).toThrow(/SEPARATION/);
  });

  it('kilt incubatie als paper een trade toont die de backtest van dezelfde dag niet heeft', () => {
    const bt = [trade({ id: 1, signalIndex: 1, entryIndex: 2 })];
    const paper = [
      trade({ id: 1, signalIndex: 1, entryIndex: 2 }),
      trade({ id: 9, signalIndex: 3, entryIndex: 4 }),
    ];
    const m = matchIncubation(paper, bt, 0.02, 0.03);
    expect(m.kill).toBe(true);
    expect(m.extras).toContain(9);
  });
});
