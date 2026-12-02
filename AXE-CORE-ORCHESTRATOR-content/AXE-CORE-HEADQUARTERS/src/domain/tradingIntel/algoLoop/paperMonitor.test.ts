import { describe, it, expect } from 'vitest';
import { buyAndHold, compareToHold, type EquityPoint } from './paperMonitor';
import type { LabBar } from './types';

const T0 = Date.parse('2026-01-05T00:00:00Z');
function series(start: number, drift: number, n = 20): LabBar[] {
  let p = start;
  return Array.from({ length: n }, (_, i) => {
    const o = p; const c = o + drift;
    p = c;
    return {
      time: new Date(T0 + i * 86_400_000).toISOString(),
      open: o, close: c, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1,
    };
  });
}

describe('buy-and-hold comparison', () => {
  it('rekent hold op dezelfde data en data, mét kosten, en verzint geen ticks', () => {
    const gold = series(2000, 10);
    const hold = buyAndHold([{ symbol: 'XAUUSD', bars: gold }], 10_000, gold[0].time, gold[gold.length - 1].time);
    expect(hold).not.toBeNull();
    expect(hold!.costs).toBeGreaterThan(0);
    expect(hold!.end).toBeGreaterThan(10_000);
    expect(buyAndHold([], 10_000, gold[0].time, gold[gold.length - 1].time)).toBeNull();
  });

  it('zet de agent naast hold over hetzelfde venster', () => {
    const gold = series(2000, 5);
    const agent: EquityPoint[] = gold.map((b, i) => ({ time: b.time, equity: 10_000 + i * 20 }));
    const cmp = compareToHold({
      agent, series: [{ symbol: 'XAUUSD', bars: gold }], startingCash: 10_000, trades: 4, costsPaid: 12,
    });
    expect(cmp).not.toBeNull();
    expect(cmp!.start).toBe(gold[0].time);
    expect(cmp!.end).toBe(gold[gold.length - 1].time);
    expect(cmp!.agentTrades).toBe(4);
    expect(cmp!.holdCostsPaid).toBeGreaterThan(0);
  });
});
