import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { leesStem, nooitZinnen } from './stem';
import { STEM_MERK_TEKST, STEM_MIJ_TEKST } from './zaadStemTekst';

const ROOT = join(__dirname, '../../../../../brain');

describe('stem', () => {
  it('zaad is hetzelfde als brain/voice-*.md', () => {
    expect(readFileSync(join(ROOT, 'voice-me.md'), 'utf8').trim()).toBe(STEM_MIJ_TEKST.trim());
    expect(readFileSync(join(ROOT, 'voice-brand.md'), 'utf8').trim()).toBe(STEM_MERK_TEKST.trim());
  });

  it('FILL IN is geen verboden zin; Dear Sir or Madam uit de poort wel', () => {
    const merk = leesStem(STEM_MERK_TEKST);
    expect(merk.nooit).toContain('Dear Sir or Madam');
    expect(merk.nooit).toContain('To whom it may concern');
    expect(merk.nooit.some((z) => /FILL IN/i.test(z))).toBe(false);
    expect(leesStem(STEM_MIJ_TEKST).nooit).toEqual([]);
    expect(nooitZinnen(STEM_MIJ_TEKST, STEM_MERK_TEKST)).toEqual(['Dear Sir or Madam', 'To whom it may concern']);
  });
});
