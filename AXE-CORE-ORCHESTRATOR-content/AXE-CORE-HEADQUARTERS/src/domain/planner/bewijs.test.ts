import { describe, expect, it } from 'vitest';
import { bewijsRegel, bewijsVanResultaat, isGeenOutput } from './bewijs';

describe('bewijs van een geplande run', () => {
  it('lege output is no output, geen succes', () => {
    const b = bewijsVanResultaat('ok', '');
    expect(b.status).toBe('no_output');
    expect(b.realWork).toBe(false);
    expect(bewijsRegel(b)).toBe('no output');
    expect(isGeenOutput('ok', 'no output')).toBe(true);
    expect(isGeenOutput('no_output', 'done')).toBe(true);
    expect(isGeenOutput('ok', 'done')).toBe(false);
  });

  it('houdt ids/bestanden bij; een send-sleutel stopt op concept', () => {
    const b = bewijsVanResultaat('ok', 'saved draft', {
      saved_draft_id: 'abc',
      sent_email_id: 'nope',
    });
    expect(b.stoppedAtDraft).toBe(true);
    expect(b.proof.some((p) => p.startsWith('saved_draft_id:'))).toBe(true);
    expect(b.proof).toContain('stopped_at:draft');
    expect(bewijsRegel(b)).toMatch(/wacht/);
  });
});
