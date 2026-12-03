import { describe, expect, it } from 'vitest';
import { gewijzigdeBestanden, nieuweSnapshot, noteerSchrijf, terugdraaiPlan } from './terugdraaien';

function run() {
  const s = nieuweSnapshot();
  noteerSchrijf(s, 'a.ts', 'A0', 'A1');
  noteerSchrijf(s, 'a.ts', 'A1', 'A2'); // beurt 2: origineel blijft A0
  noteerSchrijf(s, 'b.ts', 'B0', 'B1');
  noteerSchrijf(s, 'c.ts', 'C0', 'C1');
  noteerSchrijf(s, 'c.ts', 'C1', 'C0'); // netto niets
  return s;
}

describe('terugdraaien (4.3g)', () => {
  it('onthoudt het origineel van vóór de eerste schrijfactie', () => {
    const s = run();
    expect(s.origineel.get('a.ts')).toBe('A0');
    expect(s.na.get('a.ts')).toBe('A2');
    expect(gewijzigdeBestanden(s)).toEqual(['a.ts', 'b.ts']);
  });

  it('zet alleen terug wat nog precies is wat de agent achterliet', () => {
    const s = run();
    const plan = terugdraaiPlan(s, new Map([['a.ts', 'A2'], ['b.ts', 'B1 + eigen werk'], ['c.ts', 'C0']]));
    expect(plan.herstel).toEqual([{ bestand: 'a.ts', inhoud: 'A0' }]);
    expect(plan.conflict).toEqual(['b.ts']);
    expect(plan.alTerug).toEqual(['c.ts']);
  });

  it('een onleesbaar bestand is een conflict, geen blinde overschrijving', () => {
    const s = run();
    expect(terugdraaiPlan(s, new Map([['a.ts', null]])).conflict).toContain('a.ts');
  });

});
