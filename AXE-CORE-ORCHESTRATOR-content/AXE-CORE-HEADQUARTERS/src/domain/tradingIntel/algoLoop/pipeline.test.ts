import { describe, it, expect } from 'vitest';
import { admitIdea, cardsIn, emptyPipeline, passOn, recordRevision, retireHoldoutFail, mayRetune, cardById, wipFull } from './pipeline';
import { PIPELINE_STAGES, seedGoldMeanReversion } from './ideaCard';
import { DESK_ACTIONS } from './separation';
import { BASE_RULE_CARD } from './types';
import { mayPerform } from './separation';

describe('pipeline', () => {
  it('laat kaarten door de inboxes lopen en wist niets bij retire', () => {
    let pipe = emptyPipeline('2024-01-01T00:00:00.000Z');
    const id = pipe.cards[0].id;
    pipe = passOn(pipe, id, 'analyst');
    expect(cardById(pipe, id)?.stage).toBe('build');
    pipe = retireHoldoutFail(pipe, id, '2024-02-01T00:00:00.000Z');
    const retired = cardById(pipe, id);
    expect(retired?.stage).toBe('retired');
    expect(retired?.holdoutFailed).toBe(true);
    expect(pipe.cards.some(c => c.id === id)).toBe(true);
    expect(mayRetune(retired!)).toBe(false);
    expect(() => recordRevision(pipe, id, BASE_RULE_CARD, 'tune after fail')).toThrow(/HOLD_OUT_RETIRED/);
  });

  it('houdt revisies geteld als hetzelfde idee', () => {
    let pipe = emptyPipeline('2024-01-01T00:00:00.000Z');
    const id = pipe.cards[0].id;
    pipe = recordRevision(pipe, id, { ...BASE_RULE_CARD, atrMultiple: 2 }, 'wider stop');
    expect(cardById(pipe, id)?.revisions).toHaveLength(2);
  });

  it('builder verifieert niet, optimizer oordeelt niet', () => {
    expect(mayPerform('builder', 'verify')).toBe(false);
    expect(mayPerform('optimizer', 'judge')).toBe(false);
    expect(mayPerform('verifier', 'verify')).toBe(true);
    expect(mayPerform('quant', 'judge')).toBe(true);
    expect(mayPerform('luka', 'promote-live')).toBe(false);
    expect(mayPerform('luka', 'spend')).toBe(false);
    expect(DESK_ACTIONS).toContain('verify');
    expect(PIPELINE_STAGES).toContain('retired');
    const seed = seedGoldMeanReversion();
    const admitted = admitIdea(emptyPipeline(), {
      title: seed.title, strategy: seed.strategy, instrument: seed.instrument,
      hypothesis: seed.hypothesis, rationale: seed.rationale,
      expectedTradesPerYear: seed.expectedTradesPerYear, revisions: seed.revisions,
      criteriaLock: seed.criteriaLock,
    });
    expect(admitted.gate.pass).toBe(true);
    expect(admitted.card.id).toBe('Q-0002');
    expect(cardsIn(retireHoldoutFail(emptyPipeline(), 'Q-0001'), 'retired').length).toBeGreaterThan(0);
    expect(wipFull(emptyPipeline(), 'research')).toBe(false);
  });
});
