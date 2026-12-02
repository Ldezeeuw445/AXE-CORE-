import { describe, it, expect } from 'vitest';
import { pearson, portfolioCorrelation } from './correlation';

describe('portfolio correlation', () => {
  it('weigerd een paar boven 0,6 en laat ongecorreleerde series door', () => {
    const a = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const same = portfolioCorrelation({ gold: a, copy: a });
    expect(same.ok).toBe(false);
    expect(same.offenders[0]?.corr).toBeGreaterThan(0.6);
    expect(pearson(a, a)).toBeCloseTo(1, 5);

    const b = a.map((v, i) => (i % 2 === 0 ? v : -v));
    const mixed = portfolioCorrelation({ gold: a, other: b });
    expect(mixed.offenders).toHaveLength(0);
    expect(mixed.ok).toBe(true);
  });
});
