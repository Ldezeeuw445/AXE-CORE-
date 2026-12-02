/**
 * De lookahead-poort, als losse probe.
 *
 * Een signaal op bar i mag alleen bars 0..i zien. We duwen één close om en
 * eisen dat elk eerder signaal gelijk blijft. Dat vangt same-bar-timing en
 * een blik vooruit; een bug die nooit een besluit verandert kan hem missen,
 * daarom is het één poort van negen, niet de enige.
 */

import type { LabBar, LabSignal, SignalFn } from './types';

const rng = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export function causalityOk(
  bars: readonly LabBar[],
  signal: SignalFn,
  cuts = 24,
): boolean {
  const n = bars.length;
  if (n < 80) return false;
  const r = rng(7);
  const original: LabSignal[] = [];
  for (let i = 0; i < n; i++) original.push(signal(bars, i));

  const lo = 40;
  const hi = n - 8;
  for (let k = 0; k < cuts; k++) {
    const m = lo + Math.floor(r() * Math.max(1, hi - lo));
    const bumped = bars.map((b, i) => {
      if (i !== m) return b;
      const f = r() < 0.5 ? 0.997 : 1.003;
      const close = b.close * f;
      return {
        ...b,
        close,
        high: Math.max(b.high, close),
        low: Math.min(b.low, close),
      };
    });
    for (let i = 0; i < m; i++) {
      if (signal(bumped, i) !== original[i]) return false;
    }
  }
  return true;
}
