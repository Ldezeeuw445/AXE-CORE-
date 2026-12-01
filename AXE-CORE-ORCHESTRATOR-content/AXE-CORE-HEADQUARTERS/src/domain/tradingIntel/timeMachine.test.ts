import { describe, it, expect } from 'vitest';
import { runTimeMachine, timeMachineVerdict, seedFrom, TM_MIN_SAMPLE, type TmBar } from '@/domain/tradingIntel/timeMachine';

/** Candles die elk een vaste stap omhoog (of omlaag) zetten, met wat lont. */
function drift(n: number, pct: number, wick = 0.002): TmBar[] {
  const out: TmBar[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const c = p * (1 + pct);
    out.push({ o: p, h: Math.max(p, c) * (1 + wick), l: Math.min(p, c) * (1 - wick), c });
    p = c;
  }
  return out;
}

/** Op en neer om en om: geen richting. */
function chop(n: number, pct = 0.003): TmBar[] {
  return drift(n, 0).map((_, i) => {
    const up = i % 2 === 0;
    return { o: 100, h: 100 * (1 + pct + 0.001), l: 100 * (1 - pct - 0.001), c: up ? 100 * (1 + pct) : 100 * (1 - pct) };
  });
}

describe('runTimeMachine', () => {
  it('zelfde invoer, zelfde uitkomst (seeded)', () => {
    const input = { bars: chop(200), side: 'buy' as const, entry: 100, stop: 99, target: 101.5, seed: seedFrom('XAUUSD|t') };
    expect(runTimeMachine(input)).toEqual(runTimeMachine(input));
  });

  it('een markt die stijgt: long verwacht winst, short verlies', () => {
    const bars = drift(200, 0.002);
    const long = runTimeMachine({ bars, side: 'buy', entry: 100, stop: 99, target: 101.5, seed: 7 })!;
    const short = runTimeMachine({ bars, side: 'sell', entry: 100, stop: 101, target: 98.5, seed: 7 })!;
    expect(long.pTarget).toBeGreaterThan(0.9);
    expect(long.expectedR).toBeGreaterThan(1);
    expect(short.pStop).toBeGreaterThan(0.9);
    expect(short.expectedR).toBeLessThan(-0.5);
  });

  it('stop en doel in één candle: de stop telt (pessimistisch)', () => {
    // Elke candle gaat 3% op en neer: stop en doel liggen er allebei binnen.
    const wide = drift(100, 0).map(b => ({ ...b, h: b.o * 1.03, l: b.o * 0.97 }));
    const r = runTimeMachine({ bars: wide, side: 'buy', entry: 100, stop: 99, target: 101, seed: 1, paths: 500 })!;
    expect(r.pStop).toBe(1);
    expect(r.expectedR).toBe(-1);
  });

  it('kansen tellen op tot 1, en ongeldige plannen geven null', () => {
    const r = runTimeMachine({ bars: chop(100), side: 'buy', entry: 100, stop: 99.5, target: 100.5, seed: 3 })!;
    expect(r.pTarget + r.pStop + r.pNeither).toBeCloseTo(1, 10);
    expect(runTimeMachine({ bars: chop(100), side: 'buy', entry: 100, stop: 100.5, target: 101 })).toBeNull();
    expect(runTimeMachine({ bars: chop(100), side: 'sell', entry: 100, stop: 101, target: 100.5 })).toBeNull();
  });
});

describe('timeMachineVerdict', () => {
  it('blokkeert een duidelijk verliezende order', () => {
    const v = timeMachineVerdict({ bars: drift(200, 0.002), side: 'sell', entry: 100, stop: 101, target: 98.5, seed: 2 });
    expect(v.allow).toBe(false);
    expect(v.detail).toMatch(/not opening/);
  });

  it('laat een winnende order door', () => {
    expect(timeMachineVerdict({ bars: drift(200, 0.002), side: 'buy', entry: 100, stop: 99, target: 101.5, seed: 2 }).allow).toBe(true);
  });

  it('te weinig candles is geen nee', () => {
    const v = timeMachineVerdict({ bars: drift(TM_MIN_SAMPLE - 10, 0.002), side: 'sell', entry: 100, stop: 101, target: 98.5 });
    expect(v.allow).toBe(true);
    expect(v.detail).toMatch(/not enough to block on/);
  });
});
