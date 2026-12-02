import { describe, it, expect } from 'vitest';
import { BASE_RULE_CARD, FORBIDDEN_STAGES, PROMOTION_STAGES } from './types';
import {
  approvePromoted, emptyRegistry, halt, promoteToPaper, promoteValidated,
  refuseLive, registerCandidate, rollback, resume, runningMatchesLivePaper,
  PromotionRefused, currentAt, stageOf,
} from './promotion';

describe('promotion registry', () => {
  it('laat een agent tot paper, nooit tot promoted of live', () => {
    let r = emptyRegistry();
    r = registerCandidate(r, 'v2', BASE_RULE_CARD, 'loop');
    r = promoteValidated(r, 'v2', 'loop', true);
    r = promoteToPaper(r, 'v2', 'loop', true);
    expect(stageOf(r, 'v2')).toBe('paper');
    expect(() => approvePromoted(r, 'v2', 'loop', 'autopilot')).toThrow(PromotionRefused);
    expect(() => refuseLive('Luka')).toThrow(/LIVE_DISABLED/);
    expect(FORBIDDEN_STAGES).toEqual(['live']);
    expect(PROMOTION_STAGES).not.toContain('live');
  });

  it('promoveert paper → promoted alleen met een named human', () => {
    let r = emptyRegistry();
    r = registerCandidate(r, 'v2', BASE_RULE_CARD);
    r = promoteValidated(r, 'v2', 'loop', true);
    r = promoteToPaper(r, 'v2', 'loop', true);
    r = approvePromoted(r, 'v2', 'luka', 'Luka');
    expect(stageOf(r, 'v2')).toBe('promoted');
    expect(currentAt(r, 'promoted')).toBe('v2');
  });

  it('weigerd een hop als de poorten of de sealed look faalden', () => {
    let r = emptyRegistry();
    r = registerCandidate(r, 'v3', BASE_RULE_CARD);
    expect(() => promoteValidated(r, 'v3', 'loop', false)).toThrow(/GATES_NOT_PASSED/);
    r = promoteValidated(r, 'v3', 'loop', true);
    expect(() => promoteToPaper(r, 'v3', 'loop', false)).toThrow(/SEALED_TEST_FAILED/);
  });

  it('rollback zet de vorige promoted terug; halt blokkeert nieuwe promoted', () => {
    let r = emptyRegistry();
    r = registerCandidate(r, 'v1', BASE_RULE_CARD);
    r = promoteValidated(r, 'v1', 'loop', true);
    r = promoteToPaper(r, 'v1', 'loop', true);
    r = approvePromoted(r, 'v1', 'luka', 'Luka');
    r = registerCandidate(r, 'v2', { ...BASE_RULE_CARD, atrMultiple: 1.75 });
    r = promoteValidated(r, 'v2', 'loop', true);
    r = promoteToPaper(r, 'v2', 'loop', true);
    r = approvePromoted(r, 'v2', 'luka', 'Luka');
    expect(currentAt(r, 'promoted')).toBe('v2');
    const rolled = rollback(r, 'monitor', 'cusum alarm');
    expect(rolled.restored).toBe('v1');
    expect(currentAt(rolled.registry, 'promoted')).toBe('v1');
    const stopped = halt(rolled.registry, 'monitor', 'kill');
    expect(() => approvePromoted(
      promoteToPaper(
        promoteValidated(registerCandidate(stopped, 'v4', BASE_RULE_CARD), 'v4', 'loop', true),
        'v4', 'loop', true,
      ),
      'v4', 'luka', 'Luka',
    )).toThrow(/SYSTEM_HALTED/);
    const opened = resume(stopped, 'luka', 'Luka');
    expect(opened.halted).toBe(false);
    expect(runningMatchesLivePaper(rolled.registry, BASE_RULE_CARD)).toBe(true);
  });
});
