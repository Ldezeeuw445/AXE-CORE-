import { describe, it, expect } from 'vitest';
import { BASE_RULE_CARD, HARNESS_ID, type EvalRecord } from './types';
import {
  appendExperiment, decayLessons, emptyJournal, journalFingerprint, rememberFailure, trialsFor,
} from './journal';

function rec(over: Partial<EvalRecord> = {}): EvalRecord {
  return {
    params: BASE_RULE_CARD, dataset: 'ds1', nTrials: 1,
    train: { metrics: {} as EvalRecord['train']['metrics'], sharpe: 0, netReturn: 0, trades: 0 },
    val: { metrics: {} as EvalRecord['val']['metrics'], sharpe: 0.1, netReturn: -1, trades: 4 },
    luckBar: 0.2, buyHoldValSharpe: 0, neighboursPositive: null, full: true,
    checks: { oos_luck: false }, verdict: 'REJECT', reasons: ['oos_luck'],
    failureLabels: ['NO_EDGE'], harness: HARNESS_ID, ...over,
  };
}

describe('experiment journal', () => {
  it('telt elke poging, ook REJECT, en ketent de hash', () => {
    let j = emptyJournal();
    const a = appendExperiment(j, { version: 'v2', parent: 'v1', hypothesis: 'try vol filter', record: rec() });
    j = a.journal;
    const b = appendExperiment(j, { version: 'v3', parent: 'v1', hypothesis: 'wider stop', record: rec({ nTrials: 2 }) });
    expect(trialsFor(b.journal, 'ds1')).toBe(2);
    expect(b.entry.prevHash).toBe(a.entry.hash);
    expect(b.entry.verdict).toBe('REJECT');
    expect(b.entry.checks.oos_luck).toBe(false);
    const stripped = { ...b.entry, record: null };
    expect(stripped.checks.oos_luck).toBe(false);
    expect(journalFingerprint(b.journal)).not.toBe(journalFingerprint(a.journal));
  });

  it('lessen zakken weg zonder vers bewijs en herleven als het label terugkomt', () => {
    let j = rememberFailure(emptyJournal(), ['NO_EDGE'], 'val net negative', '2026-01-01T00:00:00Z');
    expect(j.lessons[0].weight).toBe(1);
    const aged = decayLessons(j.lessons, '2026-03-01T00:00:00Z');
    expect(aged.length).toBe(0);
    j = rememberFailure(j, ['NO_EDGE'], 'again', '2026-03-01T00:00:00Z');
    expect(j.lessons[0].weight).toBe(1);
    expect(j.lessons[0].lastSeenAt).toBe('2026-03-01T00:00:00Z');
  });
});
