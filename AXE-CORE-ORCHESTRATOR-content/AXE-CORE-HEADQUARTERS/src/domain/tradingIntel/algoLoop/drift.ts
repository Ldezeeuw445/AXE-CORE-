/**
 * Drift-monitors op een stroom van trade-P&L.
 *
 * CUSUM en rolling-z uit Part 7: een alarm is een verzoek, geen order.
 * Niets hier verandert een regelkaart. liveVsBacktest uit robustness.ts
 * blijft de bestaande live-tegen-backtest-vlag; dit is de latched stream.
 */

export interface DriftAlarm {
  kind: 'cusum' | 'rolling-z' | 'live-vs-backtest';
  atTrade: number;
  detail: string;
}

export class Cusum {
  s = 0;
  n = 0;
  alarmAt: number | null = null;
  readonly mu0: number;
  readonly sd: number;
  readonly k: number;
  readonly h: number;
  constructor(mu0: number, sd: number, k = 0.25, h = 5) {
    this.mu0 = mu0;
    this.sd = sd;
    this.k = k;
    this.h = h;
  }
  update(x: number): boolean {
    const sd = Math.max(this.sd, 1e-9);
    this.n += 1;
    this.s = Math.max(0, this.s + (this.mu0 - x) / sd - this.k);
    if (this.alarmAt == null && this.s > this.h) this.alarmAt = this.n;
    return this.alarmAt != null;
  }
}

export class RollingZ {
  buf: number[] = [];
  n = 0;
  alarmAt: number | null = null;
  readonly mu0: number;
  readonly sd: number;
  readonly w: number;
  readonly z: number;
  constructor(mu0: number, sd: number, w = 30, z = 3) {
    this.mu0 = mu0;
    this.sd = sd;
    this.w = w;
    this.z = z;
  }
  update(x: number): boolean {
    this.n += 1;
    this.buf.push(x);
    if (this.buf.length > this.w) this.buf.shift();
    if (this.alarmAt == null && this.buf.length === this.w) {
      const mean = this.buf.reduce((s, v) => s + v, 0) / this.buf.length;
      const se = Math.max(this.sd, 1e-9) / Math.sqrt(this.w);
      if ((mean - this.mu0) / se < -this.z) this.alarmAt = this.n;
    }
    return this.alarmAt != null;
  }
}

export function referenceStats(xs: readonly number[]): { mu: number; sd: number } {
  if (xs.length < 2) return { mu: 0, sd: 1 };
  const mu = xs.reduce((s, x) => s + x, 0) / xs.length;
  const v = xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1);
  return { mu, sd: Math.sqrt(Math.max(v, 1e-12)) };
}

export function scanDrift(
  stream: readonly number[],
  ref: { mu: number; sd: number },
): DriftAlarm[] {
  const c = new Cusum(ref.mu, ref.sd);
  const z = new RollingZ(ref.mu, ref.sd);
  const out: DriftAlarm[] = [];
  for (const x of stream) {
    if (c.update(x) && c.alarmAt === c.n) {
      out.push({ kind: 'cusum', atTrade: c.n, detail: `CUSUM latched after ${c.n} trades (drop in mean)` });
    }
    if (z.update(x) && z.alarmAt === z.n) {
      out.push({ kind: 'rolling-z', atTrade: z.n, detail: `rolling mean ${z.w} trades is ${z.z}σ below reference` });
    }
  }
  return out;
}

/** Combineer stream-alarm met de bestaande live-vs-backtest-vlag. */
export function withLiveGap(
  alarms: readonly DriftAlarm[],
  gap: { flagged: boolean; note: string; liveTrades: number } | null,
): DriftAlarm[] {
  if (!gap?.flagged) return [...alarms];
  return [...alarms, {
    kind: 'live-vs-backtest',
    atTrade: gap.liveTrades,
    detail: gap.note,
  }];
}
