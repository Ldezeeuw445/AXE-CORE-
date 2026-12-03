import { describe, expect, it } from 'vitest';
import { kiesDeal, moetLosOphalen } from './gekozenDeal';

const a = { id: 'a' }, b = { id: 'b' }, x = { id: 'x' };

describe('kiesDeal', () => {
  it('zonder keuze: eerste van de lijst', () => {
    expect(kiesDeal(null, [a, b], [b], undefined)).toEqual({ deal: b, status: 'eerste' });
  });
  it('gekozen deal in de lijst', () => {
    expect(kiesDeal('a', [a, b], [b], undefined)).toEqual({ deal: a, status: 'lijst' });
  });
  it('gelinkte deal buiten de lijst valt NIET terug op de eerste', () => {
    expect(kiesDeal('x', [a, b], [a, b], undefined)).toEqual({ deal: null, status: 'laden' });
    expect(kiesDeal('x', [a, b], [a, b], null)).toEqual({ deal: null, status: 'niet-gevonden' });
    expect(kiesDeal('x', [a, b], [a, b], x)).toEqual({ deal: x, status: 'extern' });
  });
  it('een losse deal met een ander id telt niet', () => {
    expect(kiesDeal('x', [a], [a], b).status).toBe('niet-gevonden');
  });
});

describe('moetLosOphalen', () => {
  it('alleen als de lijst geladen is en de deal ontbreekt', () => {
    expect(moetLosOphalen('x', false, [])).toBe(false);
    expect(moetLosOphalen('x', true, [a])).toBe(true);
    expect(moetLosOphalen('a', true, [a])).toBe(false);
    expect(moetLosOphalen(null, true, [a])).toBe(false);
  });
});
