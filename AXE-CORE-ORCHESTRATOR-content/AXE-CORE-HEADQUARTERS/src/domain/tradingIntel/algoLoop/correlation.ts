/**
 * Portefeuille van ongecorreleerde strategieën.
 *
 * ATH: max paarsgewijze correlatie van dagrendementen 0,6. Daarboven
 * hoort het paar niet in hetzelfde boek — een slechte maand raakt ze
 * allebei.
 */

import { DESK_SETTINGS } from './deskSettings';

export function pearson(a: readonly number[], b: readonly number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 8) return null;
  let sa = 0, sb = 0, sa2 = 0, sb2 = 0, sab = 0;
  for (let i = 0; i < n; i++) {
    sa += a[i]; sb += b[i];
    sa2 += a[i] * a[i]; sb2 += b[i] * b[i];
    sab += a[i] * b[i];
  }
  const da = sa2 - (sa * sa) / n;
  const db = sb2 - (sb * sb) / n;
  const den = Math.sqrt(da * db);
  if (!(den > 0)) return null;
  return (sab - (sa * sb) / n) / den;
}

export interface CorrelationOffender {
  a: string;
  b: string;
  corr: number;
}

export function portfolioCorrelation(
  series: Record<string, readonly number[]>,
  max = DESK_SETTINGS.portfolio.maxPairCorrelation,
): { ok: boolean; offenders: CorrelationOffender[]; missing: string[] } {
  const ids = Object.keys(series);
  const offenders: CorrelationOffender[] = [];
  const missing: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const corr = pearson(series[ids[i]], series[ids[j]]);
      if (corr == null) {
        missing.push(`${ids[i]}×${ids[j]}`);
        continue;
      }
      if (Math.abs(corr) > max) offenders.push({ a: ids[i], b: ids[j], corr });
    }
  }
  return { ok: offenders.length === 0 && missing.length === 0, offenders, missing };
}
