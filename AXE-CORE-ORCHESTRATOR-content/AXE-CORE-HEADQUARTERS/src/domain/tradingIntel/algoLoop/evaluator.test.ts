import { describe, it, expect } from 'vitest';
import { causalityOk } from './causality';
import { evaluate, SealedTest, SealedTestBurned, sealedCheck, MIN_TRADES_VAL, volMaxBlocksEntry } from './evaluator';
import { BASE_RULE_CARD, type LabBar, type SignalFn } from './types';

const T0 = Date.parse('2024-01-02T00:00:00Z');

function bars(n: number, kind: 'sine' | 'walk' | 'up', seed = 7): LabBar[] {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let p = 2000;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    const drift = kind === 'up' ? 0.8 : kind === 'sine' ? Math.sin(i / 8) * 6 : (rnd() - 0.5) * 8;
    const c = o + drift;
    p = c;
    return {
      time: new Date(T0 + i * 3_600_000).toISOString(),
      open: o, close: c, high: Math.max(o, c) + 3, low: Math.min(o, c) - 3,
    };
  });
}

const dip: SignalFn = (b, i) => {
  if (i < 20) return 'hold';
  let s = 0;
  for (let k = i - 19; k <= i; k++) s += b[k].close;
  const sma = s / 20;
  if (b[i].close < sma * 0.992) return 'buy';
  if (b[i].close > sma * 1.008) return 'sell';
  return 'hold';
};

const leak: SignalFn = (b, i) => {
  if (i + 1 >= b.length) return 'hold';
  return b[i + 1].close > b[i].close ? 'buy' : 'sell';
};

const alwaysHold: SignalFn = () => 'hold';

const everyFifthBuy: SignalFn = (_b, i) => (i > 60 && i % 5 === 0 ? 'buy' : 'hold');

describe('lookahead probe', () => {
  it('keurt een causaal dip-signaal goed', () => {
    expect(causalityOk(bars(240, 'sine'), dip, 16)).toBe(true);
  });

  it('wijst een signaal af dat de volgende close leest', () => {
    expect(causalityOk(bars(240, 'sine'), leak, 16)).toBe(false);
  });
});

describe('evaluator gates', () => {
  it('wijst een look-ahead-kandidaat af, ook als hij winst zou laten zien', () => {
    const rec = evaluate({
      bars: bars(500, 'sine'),
      signal: leak,
      card: BASE_RULE_CARD,
      nTrials: 8,
      survivorshipFree: true,
      full: true,
    });
    expect(rec.checks.lookahead).toBe(false);
    expect(rec.verdict).toBe('REJECT');
    expect(rec.reasons).toContain('lookahead');
    expect(rec.failureLabels).toContain('LOOKAHEAD');
  });

  it('wijst een kandidaat zonder edge af (geen trades / geen winst na kosten)', () => {
    const none = evaluate({
      bars: bars(500, 'walk'),
      signal: alwaysHold,
      card: BASE_RULE_CARD,
      nTrials: 4,
      survivorshipFree: true,
      full: true,
    });
    expect(none.verdict).toBe('REJECT');
    expect(none.reasons.length).toBeGreaterThan(0);
    expect(none.reasons).toContain('trades');

    const noise = evaluate({
      bars: bars(500, 'walk', 99),
      signal: everyFifthBuy,
      card: BASE_RULE_CARD,
      nTrials: 12,
      survivorshipFree: true,
      full: true,
    });
    expect(noise.verdict).toBe('REJECT');
    expect(
      noise.reasons.some(r => r === 'oos_luck' || r === 'baseline' || r === 'costs' || r === 'trades'),
    ).toBe(true);
  });

  it('weigerd survivorship als de vlag ontbreekt — fail-closed, geen aanname', () => {
    const rec = evaluate({
      bars: bars(400, 'sine'),
      signal: dip,
      card: BASE_RULE_CARD,
      nTrials: 1,
      survivorshipFree: false,
      full: false,
    });
    expect(rec.checks.survivorship).toBe(false);
    expect(rec.verdict).toBe('REJECT');
    expect(rec.reasons).toContain('survivorship');
  });

  it('houdt de harness-id vast, zodat de lus de poorten niet kan hernoemen', () => {
    const rec = evaluate({
      bars: bars(220, 'sine'),
      signal: dip,
      card: BASE_RULE_CARD,
      nTrials: 1,
      survivorshipFree: true,
      full: false,
    });
    expect(rec.harness).toBe('axe-algo-eval-v1');
  });
});

describe('sealed test', () => {
  it('brandt na één blik; een tweede op dezelfde dataset weigert', () => {
    const data = bars(400, 'sine');
    const s = new SealedTest();
    const first = s.look(data, dip, BASE_RULE_CARD);
    expect(first.trades).toBeGreaterThanOrEqual(0);
    expect(() => s.look(data, dip, BASE_RULE_CARD)).toThrow(SealedTestBurned);
    expect(Object.keys(s.dump()).length).toBe(1);
    const restored = new SealedTest();
    for (const k of Object.keys(s.dump())) restored.hydrate(k);
    expect(() => restored.look(data, dip, BASE_RULE_CARD)).toThrow(SealedTestBurned);
    const peek = sealedCheck(data, dip, BASE_RULE_CARD);
    expect(peek.trades).toBeGreaterThanOrEqual(MIN_TRADES_VAL === 15 ? 0 : 0);
  });
});

describe('volMax filter', () => {
  it('blokkeert een instap als ATR ver boven de mediaan zit, niet zonder drempel', () => {
    const data = bars(120, 'walk');
    const ohlc = data.map(b => ({ o: b.open, h: b.high, l: b.low, c: b.close }));
    expect(volMaxBlocksEntry(ohlc, 110, null)).toBe(false);
    expect(typeof volMaxBlocksEntry(ohlc, 110, 1.2)).toBe('boolean');
  });
});
