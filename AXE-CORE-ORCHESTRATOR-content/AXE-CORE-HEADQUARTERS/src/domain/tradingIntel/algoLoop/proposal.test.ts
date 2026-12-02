import { describe, it, expect } from 'vitest';
import { BASE_RULE_CARD } from './types';
import { proposeOne, type Diagnosis } from './proposal';

describe('proposeOne weekly pin', () => {
  it('tilts a COST_DRAG pin toward a wider stop, and schrijft de pin in why', () => {
    const dx: Diagnosis = { labels: [], evidence: 'quiet' };
    const unpinned = proposeOne(BASE_RULE_CARD, dx, new Set(), 1, []);
    const pinned = proposeOne(BASE_RULE_CARD, dx, new Set(), 1, ['COST_DRAG']);
    expect(pinned[0]).toBeTruthy();
    expect(pinned[0].card.atrMultiple > BASE_RULE_CARD.atrMultiple
      || (pinned[0].card.rewardRisk ?? 0) > (BASE_RULE_CARD.rewardRisk ?? 0)).toBe(true);
    expect(pinned[0].why).toMatch(/pinned by weekly approval \(COST_DRAG\)/);
    expect(pinned[0].pinned).toContain('COST_DRAG');
    // Zonder pin is de eerste knop niet verplicht dezelfde — maar de pin moet wél sturen.
    expect(unpinned[0]?.why ?? '').not.toMatch(/weekly approval/);
  });

  it('blijft één begrensde knop, ook met pin', () => {
    const pinned = proposeOne(BASE_RULE_CARD, { labels: ['HIGH_VOL_DEGRADATION'], evidence: 'dd' }, new Set(), 1, ['HIGH_VOL_DEGRADATION']);
    expect(pinned[0].card.volMax).not.toBeNull();
    expect(pinned[0].card.atrMultiple).toBe(BASE_RULE_CARD.atrMultiple);
    expect(pinned[0].card.rewardRisk).toBe(BASE_RULE_CARD.rewardRisk);
  });
});
