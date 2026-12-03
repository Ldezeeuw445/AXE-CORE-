import { describe, it, expect } from 'vitest';
import { decideAgainstLock, lockIntact, writeCriteria } from './criteriaLock';

describe('criteria lock', () => {
  it('schrijft de drempels vóór de run en weigerd ze daarna te herzien', () => {
    const lock = writeCriteria('2024-01-01T00:00:00.000Z');
    expect(lockIntact(lock)).toBe(true);
    const pass = decideAgainstLock(lock, {
      profitFactor: 1.4, trades: 40, deflatedSharpe: 1.2,
      observedAt: '2024-01-02T00:00:00.000Z',
    });
    expect(pass.verdict).toBe('PASS');

    const rewritten = { ...lock, passBar: { ...lock.passBar, minProfitFactor: 0.5 } };
    const tampered = decideAgainstLock(rewritten, {
      profitFactor: 0.8, trades: 40, deflatedSharpe: 1.2,
      observedAt: '2024-01-02T00:00:00.000Z',
    });
    expect(tampered.verdict).toBe('LOCK_TAMPERED');
  });

  it('weigerd criteria die ná het resultaat zijn geschreven', () => {
    const lock = writeCriteria('2024-06-02T00:00:00.000Z');
    const late = decideAgainstLock(lock, {
      profitFactor: 2, trades: 80, deflatedSharpe: 2,
      observedAt: '2024-06-01T00:00:00.000Z',
    });
    expect(late.verdict).toBe('CRITERIA_AFTER_RESULT');
  });
});
