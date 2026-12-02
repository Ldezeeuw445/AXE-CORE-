import { describe, it, expect } from 'vitest';
import { emptyJournal } from './journal';
import { emptyRegistry, registerCandidate } from './promotion';
import { SealedTest } from './evaluator';
import { cardFingerprint, runImprovementCycle, type LoopState } from './loop';
import { BASE_RULE_CARD, type LabBar, type SignalFn } from './types';
import { isBoundedChange } from './ruleCard';

const T0 = Date.parse('2024-06-03T00:00:00Z');
function walk(n: number): LabBar[] {
  let p = 1800;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    const c = o + Math.sin(i / 9) * 2 + ((i * 17) % 5 - 2);
    p = c;
    return {
      time: new Date(T0 + i * 3_600_000).toISOString(),
      open: o, close: c, high: Math.max(o, c) + 2, low: Math.min(o, c) - 2,
    };
  });
}

const hold: SignalFn = () => 'hold';

function fresh(): LoopState {
  let registry = emptyRegistry();
  registry = registerCandidate(registry, 'v1', BASE_RULE_CARD, 'system');
  return {
    journal: emptyJournal(),
    registry,
    sealed: new SealedTest(),
    current: { ...BASE_RULE_CARD },
    currentVersion: 'v1',
    nextVersion: 2,
  };
}

describe('improvement cycle', () => {
  it('schrijft een REJECT op, houdt de baseline, en wijzigt hoogstens één knop', () => {
    const state = fresh();
    const before = { ...state.current };
    const out = runImprovementCycle(state, walk(360), hold, true);
    expect(out.verdict === 'REJECT' || out.verdict === 'NO_HYPOTHESIS' || out.verdict === 'SEALED_REFUSED').toBe(true);
    if (out.proposed) expect(isBoundedChange(before, out.proposed)).toBe(true);
    expect(out.current).toEqual(before);
    if (out.experimentId != null) {
      expect(out.journal.experiments[0].verdict).not.toBe('PASS');
    }
  });

  it('kan niet naar live — KEEP stopt bij paper', () => {
    const state = fresh();
    const out = runImprovementCycle(state, walk(360), hold, true);
    expect(out.promotedToPaper == null || out.verdict === 'KEEP').toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/"live"/i);
    expect(cardFingerprint(BASE_RULE_CARD).length).toBeGreaterThan(4);
  });
});
