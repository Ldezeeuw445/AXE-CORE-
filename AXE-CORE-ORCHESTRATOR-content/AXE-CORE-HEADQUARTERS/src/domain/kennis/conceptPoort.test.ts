import { describe, expect, it } from 'vitest';
import { conceptBlokReden, heeftGeneriekeAanhef, isVerstuurbaar } from './conceptPoort';
import { LEEG_FEIT } from './feiten';
import { nooitZinnen } from './stem';
import { STEM_MERK_TEKST } from './zaadStemTekst';

describe('conceptpoort (zelfde redenen als #362)', () => {
  const nooit = nooitZinnen(STEM_MERK_TEKST);

  it('Dear Sir or Madam is geen sendable concept', () => {
    const body = 'Dear Sir or Madam,\n\nFollowing up on copper.';
    expect(heeftGeneriekeAanhef(body)).toBe(true);
    expect(conceptBlokReden(body, { neverPhrases: nooit })).toBe('generic salutation');
    expect(isVerstuurbaar(body, { neverPhrases: nooit })).toBe(false);
  });

  it('To whom it may concern idem, named Dear Chanda niet', () => {
    expect(conceptBlokReden('To whom it may concern, hello.', { neverPhrases: nooit })).toBe('generic salutation');
    expect(isVerstuurbaar('Dear Chanda,\n\nFollowing up on the COA.', { neverPhrases: nooit })).toBe(true);
  });

  it('FILL IN in de stem is geen ban; een lege feitenplek wel', () => {
    expect(conceptBlokReden('Dear Chanda,\n\nWe can do [FILL IN].', { neverPhrases: nooit })).toMatch(/unsourced/);
    expect(conceptBlokReden(`Dear Chanda,\n\nPrice ${LEEG_FEIT}.`, { neverPhrases: nooit })).toMatch(/unsourced/);
  });

  it('extra never-zin uit voice blokkeert, zonder parallelle poort-reden te verzinnen', () => {
    expect(conceptBlokReden('Dear Chanda,\n\nAs per my last email, looping back.', {
      neverPhrases: [...nooit, 'as per my last email'],
    })).toBe('banned phrase: as per my last email');
  });
});
