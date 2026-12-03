import { describe, expect, it } from 'vitest';
import { claudeLive, klok, leesStand, type ClaudeStand } from './claudeLive';

const stand = (extra: Partial<ClaudeStand> = {}): ClaudeStand => ({
  sessies: {
    a: { id: 'a', project: 'AXE', vraag: 'fix de notch', begon: 100, bijgewerkt: 160, klaar: false,
      stappen: [
        { tool: 'Read', soort: 'lezen', wat: 'Read Notch.tsx', staat: 'klaar', t: 110 },
        { tool: 'Edit', soort: 'bewerken', wat: 'Edit Notch.tsx', staat: 'bezig', t: 150 },
      ] },
    b: { id: 'b', project: 'NorthSea', vraag: 'oud', begon: 10, bijgewerkt: 20, klaar: false, stappen: [] },
  },
  ...extra,
});

describe('Claude live in de notch (18 nov)', () => {
  it('volgt de laatste sessie en zegt wat hij nu doet', () => {
    const l = claudeLive(stand(), 165);
    expect(l).toMatchObject({ sessieId: 'a', nu: 'Edit Notch.tsx', vorige: 'Read Notch.tsx', soort: 'bewerken', toestand: 'bezig', seconden: 65 });
    expect(klok(65)).toBe('1:05');
  });
  it('een sessie die op Luka wacht gaat voor', () => {
    const s = stand();
    s.sessies!.b = { ...s.sessies!.b, bijgewerkt: 164, wacht: true, melding: 'Mag ik git push doen?' };
    expect(claudeLive(s, 165)).toMatchObject({ sessieId: 'b', toestand: 'wacht', nu: 'Mag ik git push doen?' });
  });
  it('een toestemmingsvraag komt met de hele opdracht mee', () => {
    const s = stand();
    s.sessies!.a = { ...s.sessies!.a, wacht: true, melding: 'Mag ik: git push?',
      vraag_toestemming: { id: '0123456789abcdef', tool: 'Bash', opdracht: 'git push origin orchestrator', altijd_kan: true } };
    expect(claudeLive(s, 165)?.toestemming).toEqual({ id: '0123456789abcdef', tool: 'Bash', opdracht: 'git push origin orchestrator', altijdKan: true });
  });
  it('klaar blijft even staan en verdwijnt dan', () => {
    const s = stand();
    s.sessies!.a = { ...s.sessies!.a, klaar: true, eind: 170 };
    delete s.sessies!.b;
    expect(claudeLive(s, 172)?.nu).toBe('Done · your turn');
    expect(claudeLive(s, 700)?.toestand).toBe('klaar');
    expect(claudeLive(s, 800)).toBeNull();
  });
  it('kapotte of lege stand = niets', () => {
    expect(claudeLive(leesStand('geen json'), 1)).toBeNull();
    expect(claudeLive(leesStand(null), 1)).toBeNull();
  });

  // BOUWLIJST notch (3 dec): bij meerdere sessies volgt de notch die op jou
  // wacht, en springt nooit heen en weer.
  it('twee wachtende sessies: blijft bij de getoonde, anders wie het langst wacht', () => {
    const twee: ClaudeStand = { sessies: {
      x: { id: 'x', begon: 100, bijgewerkt: 150, klaar: false, wacht: true, melding: 'X vraagt', stappen: [] },
      y: { id: 'y', begon: 100, bijgewerkt: 120, klaar: false, wacht: true, melding: 'Y vraagt', stappen: [] },
    } };
    expect(claudeLive(twee, 160)?.sessieId).toBe('y');          // y wacht het langst
    expect(claudeLive(twee, 160, 'x')?.sessieId).toBe('x');     // x stond al: blijf
    expect(claudeLive(twee, 160, 'y')?.sessieId).toBe('y');
  });

  it('een bezige sessie die bijwerkt trekt de notch niet weg van de gevolgde', () => {
    const s: ClaudeStand = { sessies: {
      p: { id: 'p', begon: 100, bijgewerkt: 130, klaar: false, stappen: [] },
      q: { id: 'q', begon: 100, bijgewerkt: 159, klaar: false, stappen: [] },
    } };
    expect(claudeLive(s, 160, 'p')?.sessieId).toBe('p');
    expect(claudeLive(s, 160)?.sessieId).toBe('q');
  });

  it('een sessie die gaat wachten wint van de gevolgde bezige', () => {
    const s: ClaudeStand = { sessies: {
      p: { id: 'p', begon: 100, bijgewerkt: 159, klaar: false, stappen: [] },
      q: { id: 'q', begon: 100, bijgewerkt: 140, klaar: false, wacht: true, stappen: [] },
    } };
    expect(claudeLive(s, 160, 'p')).toMatchObject({ sessieId: 'q', toestand: 'wacht' });
  });
});
