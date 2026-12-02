import { describe, it, expect } from 'vitest';
import {
  decideWeekly, due, emptyCadence, fileNightly, monthlyRank, proposeWeekly,
} from './cadence';

describe('Champ Mack cadence', () => {
  it('haalt een gemiste nacht in als het dagrapport wordt geviled', () => {
    let state = emptyCadence();
    state = fileNightly(state, { date: '2024-01-01', decisions: [], trades: [] }, '2024-01-01T08:00:00.000Z');
    state = fileNightly(state, { date: '2024-01-04', decisions: [{ id: 'c1', headline: 'skip', status: 'SKIP' }], trades: [] }, '2024-01-04T08:00:00.000Z');
    expect(state.files[0].catchupDates.length).toBeGreaterThan(0);
    expect(due('nightly', state.lastNightlyAt, Date.parse('2024-01-04T09:00:00.000Z'))).toBe(false);
  });

  it('stelt wekelijks voor en eist Luka\'s naam, geen agent', () => {
    let state = emptyCadence();
    state = proposeWeekly(state, [{
      id: 'l1', label: 'COST_DRAG', text: 'costs', evidence: 'costs ate half',
      createdAt: '2024-01-01T00:00:00.000Z', lastSeenAt: '2024-01-01T00:00:00.000Z', weight: 1,
    }], '2024-01-08T00:00:00.000Z');
    expect(state.proposals[0].status).toBe('pending');
    expect(() => decideWeekly(state, state.proposals[0].id, 'loop', true)).toThrow(/NAMED_HUMAN/);
    state = decideWeekly(state, state.proposals[0].id, 'Luka', true);
    expect(state.proposals[0].status).toBe('approved');
    expect(state.proposals[0].approver).toBe('Luka');
  });

  it('retireert maandelijks de slechtste paper-strategie en verdubbelt de beste', () => {
    const { review } = monthlyRank(emptyCadence(), [
      { id: 'Q-0001', score: 2, weight: 1, paper: true },
      { id: 'Q-0002', score: -1, weight: 1, paper: true },
      { id: 'live-upcomers', score: 9, weight: 1, paper: false },
    ], '2024-02-01T00:00:00.000Z');
    expect(review.doubleId).toBe('Q-0001');
    expect(review.retireId).toBe('Q-0002');
    expect(review.ranking.map(r => r.id)).not.toContain('live-upcomers');
  });
});
