/**
 * De geluksbar: hoe hoog de beste Sharpe van n_trials toevallig zou zijn
 * als er geen edge is.
 *
 * Zonder deze drempel wint "probeer honderd parameterkaarten en hou de
 * beste" altijd — dat is de truc die de selfbot-evaluator met name
 * oos_luck noemt. De formule is de verwachte extreme-waarde van n
 * standaardnormalen, geschaald met de standaardfout op dit sample.
 */

/** Acklam's inverse normale CDF. Geen library: de evaluator mag niet van een
 *  pakket afhangen dat de lus zou kunnen vervangen. */
function invNorm(p: number): number {
  if (p <= 0) return Number.NEGATIVE_INFINITY;
  if (p >= 1) return Number.POSITIVE_INFINITY;
  const a = [
    -3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
    1.383577509590705e+02, -3.066479806614716e+01, 2.506628277459239e+00,
  ];
  const b = [
    -5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
    6.680131188771972e+01, -1.328068155288572e+01,
  ];
  const c = [
    -7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
    -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00,
  ];
  const d = [
    7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
    3.754408661907416e+00,
  ];
  const plow = 0.02425;
  const phigh = 1 - plow;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > phigh) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
    / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

const EULER = 0.5772156649;

/**
 * Verwachte beste Sharpe van nTrials strategieën zonder edge, op nObs
 * onafhankelijke waarnemingen (trades of bar-rendementen).
 */
export function luckBar(nTrials: number, nObs: number, barsPerYear = 252): number {
  if (nTrials <= 1 || nObs <= 1) return 0;
  const se = Math.sqrt(barsPerYear / nObs);
  const hi = Math.min(1 - 1e-12, 1 - 1 / nTrials);
  const hiE = Math.min(1 - 1e-12, 1 - 1 / (nTrials * Math.E));
  return se * ((1 - EULER) * invNorm(hi) + EULER * invNorm(hiE));
}

export function sharpeOf(xs: readonly number[], barsPerYear = 252): number {
  if (xs.length < 8) return 0;
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  let v = 0;
  for (const x of xs) v += (x - mean) ** 2;
  const sd = Math.sqrt(v / xs.length);
  return sd === 0 ? 0 : (mean / sd) * Math.sqrt(barsPerYear);
}
