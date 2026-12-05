import { describe, it, expect } from 'vitest';
import { cycleSlot, recoverySlot } from './autopilotLease';

describe('recoverySlot', () => {
  const now = Date.parse('2026-12-05T11:20:00Z');
  // Het echte geval: laatste start 18 nov 22:50, slot 00:50 op 19 nov uitgegeven.
  const computed = cycleSlot('2026-11-18T22:50:31Z', 60, now);
  const dood = { lastSlot: Math.floor(Date.parse('2026-11-19T00:50:00Z') / 60_000), expiresAt: '2026-11-19T00:27:47Z' };

  it('geeft een verse slot als de uitgegeven slot bij een dode houder hoort', () => {
    expect(computed).toBeLessThan(dood.lastSlot!);
    expect(recoverySlot(computed, dood, now)).toBe(Math.floor(now / 60_000));
  });

  it('minstens één hoger dan de laatste, ook als de klok erachter zit', () => {
    expect(recoverySlot(5, { lastSlot: 10, expiresAt: '1970-01-01T00:00:00Z' }, 6 * 60_000)).toBe(11);
  });

  it('niets doen als de houder nog leeft, de slot nieuw is, of er geen lease is', () => {
    expect(recoverySlot(computed, { ...dood, expiresAt: '2026-12-05T11:30:00Z' }, now)).toBeNull();
    expect(recoverySlot(dood.lastSlot! + 1, dood, now)).toBeNull();
    expect(recoverySlot(computed, null, now)).toBeNull();
    expect(recoverySlot(computed, { lastSlot: null, expiresAt: dood.expiresAt }, now)).toBeNull();
  });
});
