import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blancoNietBevestigd, heeftLegeFeiten, isLegePlek, leesFeiten, LEEG_FEIT } from './feiten';
import { FEITEN_TEKST } from './zaadFeitenTekst';

const BRAIN = join(__dirname, '../../../../../brain/facts.md');

describe('feiten.md', () => {
  it('zaad is hetzelfde als brain/facts.md', () => {
    expect(readFileSync(BRAIN, 'utf8').trim()).toBe(FEITEN_TEKST.trim());
  });

  it('scaffold heeft geen bevestigd feit, wel never-lijnen van de bestaande poort', () => {
    const s = leesFeiten(FEITEN_TEKST);
    expect(s.feiten).toEqual([]);
    expect(s.nooit.some((n) => /lme-registered/i.test(n))).toBe(true);
    expect(s.nooit.every((n) => !n.includes('[FILL IN]'))).toBe(true);
  });

  it('FILL IN en Nothing confirmed yet zijn geen feit', () => {
    expect(isLegePlek('[FILL IN] Legal name')).toBe(true);
    expect(isLegePlek('Nothing confirmed yet.')).toBe(true);
    expect(leesFeiten('## The Basics\n- Price is 12 USD per MT. (Source: Luka, 2026-12-02)').feiten).toHaveLength(1);
  });

  it('een prijs zonder bron wordt [needs fact]; een bekende blijft', () => {
    const stand = leesFeiten('## What We Sell And What It Costs\n- Cathode at 8400 USD per MT. (Source: Luka, 2026-12-02)');
    expect(blancoNietBevestigd('Offer at 500 USD per MT.', stand)).toBe(`Offer at ${LEEG_FEIT} per MT.`);
    expect(blancoNietBevestigd('Offer at 8400 USD per MT.', stand)).toBe('Offer at 8400 USD per MT.');
    expect(blancoNietBevestigd('Offer at 12 USD per MT.', stand, ['12 USD per MT'])).toBe('Offer at 12 USD per MT.');
    expect(heeftLegeFeiten(`x ${LEEG_FEIT}`)).toBe(true);
  });
});
