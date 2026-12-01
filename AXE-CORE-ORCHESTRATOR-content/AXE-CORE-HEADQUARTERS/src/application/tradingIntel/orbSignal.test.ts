import { describe, it, expect } from 'vitest';
import {
  computeStrategySignal, nyClock, openingRange, DISTINCT_STRATEGIES, type StrategySeries,
} from '@/application/tradingIntel/strategySignals';

/** Een reeks candles vanaf een UTC-starttijd, `mins` minuten elk, met deze slotkoersen. */
function series(startIso: string, mins: number, rows: Array<[number, number, number]>): StrategySeries {
  const t0 = Date.parse(startIso);
  return {
    times: rows.map((_, i) => new Date(t0 + i * mins * 60_000).toISOString()),
    highs: rows.map(r => r[0]),
    lows: rows.map(r => r[1]),
    closes: rows.map(r => r[2]),
    sma20: rows.map(() => null), sma50: rows.map(() => null), rsi14: rows.map(() => null),
  };
}

// 1 december 2026 is wintertijd: 09:30 New York = 14:30 UTC.
// m15: 14:00, 14:15 (voor de opening), 14:30 (de range), daarna 14:45, 15:00, …
const M15 = series('2026-12-01T14:00:00Z', 15, [
  [101, 99, 100],     // 09:00
  [101, 99, 100],     // 09:15
  [102, 98, 100],     // 09:30 — de range: 98–102
  [101.5, 99, 101],   // 09:45 — binnen
  [103, 100, 102.5],  // 10:00 — eerste slot boven 102: BUY
  [104, 102, 103.5],  // 10:15 — nog steeds boven, maar niet de eerste
]);

describe('ORB', () => {
  it('rekent in New Yorkse tijd, met zomertijd', () => {
    expect(nyClock('2026-12-01T14:30:00Z')).toEqual({ date: '2026-12-01', min: 9 * 60 + 30 });
    expect(nyClock('2026-07-01T13:30:00Z')).toEqual({ date: '2026-07-01', min: 9 * 60 + 30 });
  });

  it('de range is de 09:30–09:45-candle', () => {
    expect(openingRange(M15, 3)).toEqual({ high: 102, low: 98, date: '2026-12-01' });
  });

  it('alleen de eerste slot buiten de range geeft een signaal', () => {
    const sig = M15.closes.map((_, i) => computeStrategySignal('orb', M15, i));
    expect(sig).toEqual(['hold', 'hold', 'hold', 'hold', 'buy', 'hold']);
  });

  it('een lont erdoorheen telt niet, een slot eronder wel (sell)', () => {
    const s = series('2026-12-01T14:00:00Z', 15, [
      [101, 99, 100], [101, 99, 100], [102, 98, 100],
      [105, 99, 101],   // lont tot 105, slot 101: binnen
      [100, 96, 97.5],  // slot onder 98: SELL
    ]);
    expect(computeStrategySignal('orb', s, 3)).toBe('hold');
    expect(computeStrategySignal('orb', s, 4)).toBe('sell');
  });

  it('na 11:30 is het geen opening-uitbraak meer', () => {
    // range 09:30, dan binnen tot 11:15, uitbraak om 11:30
    const rows: Array<[number, number, number]> = [[102, 98, 100]];
    for (let k = 0; k < 7; k++) rows.push([101, 99, 100]);  // 09:45 … 11:15
    rows.push([104, 100, 103]);                             // 11:30
    const s = series('2026-12-01T14:30:00Z', 15, rows);
    expect(nyClock(s.times[8])!.min).toBe(11 * 60 + 30);
    expect(computeStrategySignal('orb', s, 8)).toBe('hold');
    expect(computeStrategySignal('orb', s, 7)).toBe('hold');
  });

  it('m5 heeft alle drie de range-candles nodig', () => {
    const full = series('2026-12-01T14:30:00Z', 5, [[101, 99, 100], [102, 99, 101], [101, 98, 99], [103, 100, 102.5]]);
    expect(computeStrategySignal('orb', full, 3)).toBe('buy');
    // Begint om 09:35: de 09:30-candle ontbreekt, dus geen range.
    const partial = series('2026-12-01T14:35:00Z', 5, [[102, 99, 101], [101, 98, 99], [103, 100, 102.5]]);
    expect(openingRange(partial, 2)).toBeNull();
    expect(computeStrategySignal('orb', partial, 2)).toBe('hold');
  });

  it('op h1 en hoger altijd hold — de range is daar niet te meten', () => {
    const h1 = series('2026-12-01T13:00:00Z', 60, [[101, 99, 100], [102, 98, 100], [110, 100, 109], [111, 108, 110]]);
    expect(h1.closes.map((_, i) => computeStrategySignal('orb', h1, i))).toEqual(['hold', 'hold', 'hold', 'hold']);
  });

  it('doet mee in de autopilot (self-test en scan lezen DISTINCT_STRATEGIES)', () => {
    expect(DISTINCT_STRATEGIES.has('orb')).toBe(true);
  });
});
