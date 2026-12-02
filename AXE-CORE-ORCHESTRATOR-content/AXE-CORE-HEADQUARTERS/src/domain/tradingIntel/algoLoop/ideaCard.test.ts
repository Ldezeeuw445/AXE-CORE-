import { describe, it, expect } from 'vitest';
import { addRevision, addWarning, currentParams, gateR, seedGoldMeanReversion, emptyRationale } from './ideaCard';
import { BASE_RULE_CARD } from './types';

describe('idea card', () => {
  it('eist een economische rationale — geen brute-force mining', () => {
    const ok = seedGoldMeanReversion('2024-01-01T00:00:00.000Z');
    expect(gateR(ok).pass).toBe(true);
    const mined = {
      ...ok,
      hypothesis: '',
      rationale: emptyRationale(),
    };
    const g = gateR(mined);
    expect(g.pass).toBe(false);
    expect(g.reasons.join(' ')).toMatch(/hypothesis|other side/i);
  });

  it('houdt elke revisie bij en verwijdert geen waarschuwing', () => {
    let card = seedGoldMeanReversion('2024-01-01T00:00:00.000Z');
    card = addWarning(card, { at: '2024-01-02T00:00:00.000Z', stage: 'V4', text: 'walk-forward 0.31' });
    card = addRevision(card, { ...BASE_RULE_CARD, atrMultiple: 2 }, 'wider stop', '2024-01-03T00:00:00.000Z');
    expect(card.revisions).toHaveLength(2);
    expect(card.warnings).toHaveLength(1);
    const stripped = { ...card, warnings: [] };
    expect(card.warnings).toHaveLength(1);
    expect(stripped.warnings).toHaveLength(0);
    expect(addWarning(card, { at: '2024-01-04T00:00:00.000Z', stage: 'V5', text: 'deflated' }).warnings).toHaveLength(2);
    expect(currentParams(card).atrMultiple).toBe(2);
  });

  it('weigerd retunen na een sealed hold-out fail', () => {
    const card = { ...seedGoldMeanReversion(), holdoutFailed: true };
    expect(() => addRevision(card, BASE_RULE_CARD, 'try again')).toThrow(/HOLD_OUT_RETIRED/);
  });
});
