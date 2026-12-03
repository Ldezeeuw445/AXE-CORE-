import { describe, expect, it } from 'vitest';
import { nieuweSnapshot, noteerSchrijf } from '@/domain/codeStudio/terugdraaien';
import { draaiAgentRunTerug, terugdraaiTekst } from './draaiAgentRunTerug';

function run() {
  const s = nieuweSnapshot();
  noteerSchrijf(s, 'a.ts', 'A0', 'A2');
  noteerSchrijf(s, 'b.ts', 'B0', 'B1');
  noteerSchrijf(s, 'c.ts', 'C0', 'C0');
  return s;
}

describe('draaiAgentRunTerug', () => {
  it('voert het plan uit en meldt het eerlijk', async () => {
    const s = run();
    const schijf = new Map([['a.ts', 'A2'], ['b.ts', 'B1'], ['c.ts', 'C0']]);
    const u = await draaiAgentRunTerug(s, {
      lees: async f => schijf.get(f)!,
      schrijf: async (f, inhoud) => { if (f === 'b.ts') throw new Error('nee'); schijf.set(f, inhoud); },
    });
    expect(schijf.get('a.ts')).toBe('A0');
    expect(u.mislukt).toEqual(['b.ts']);
    expect(terugdraaiTekst(u)).toBe('Restored 1 file. Could not write: b.ts.');
  });
});
