import { describe, expect, it } from 'vitest';
import { bewaarPoging, DAGBOEK_SLEUTEL, leesPoging, pogingTekst, type Poging } from './gezichtDagboek';

const LEEG: Poging = {
  op: new Date('2026-12-03T01:00:00Z').getTime(),
  blikken: 0, gezichten: 0, besteGelijkenis: null, reden: null, geprobeerd: false, fout: null,
};

describe('de regel sluit uit in de goede volgorde', () => {
  it('nul beelden is het eerste wat je moet weten', () => {
    // Dit is het geval dat Luka had: groen cameralampje, maar het
    // video-element hing niet in de pagina dus er kwamen geen frames. Wie
    // dan met de drempel gaat schuiven, zoekt op de verkeerde plek.
    expect(pogingTekst(LEEG)).toContain('no frames');
  });

  it('wel beelden maar nooit een gezicht', () => {
    const t = pogingTekst({ ...LEEG, blikken: 16 });
    expect(t).toContain('never saw a face');
    expect(t).toContain('16');
  });

  it('wel een gezicht, maar geen match — mét het getal', () => {
    // Zonder de beste gelijkenis weet je niet of je er net naast zat of
    // mijlenver, en dat is precies het verschil tussen "drempel bijstellen"
    // en "opnieuw inschrijven".
    const t = pogingTekst({ ...LEEG, blikken: 16, gezichten: 12, besteGelijkenis: 0.58, reden: "That's not you" });
    expect(t).toContain('0.58');
    expect(t).toContain('12');
  });

  it('herkend, maar het typen werd geweigerd — mét de reden van Rust', () => {
    const t = pogingTekst({ ...LEEG, blikken: 4, gezichten: 4, geprobeerd: true, fout: 'Het scherm staat niet op slot' });
    expect(t).toContain('unlocking failed');
    expect(t).toContain('Het scherm staat niet op slot');
  });

  it('en gewoon gelukt', () => {
    expect(pogingTekst({ ...LEEG, blikken: 3, gezichten: 3, geprobeerd: true })).toContain('typed the password');
  });

  it('nog nooit geprobeerd', () => {
    expect(pogingTekst(null)).toBe('No attempt yet.');
  });
});

describe('opslaan en teruglezen', () => {
  function nepOpslag(): Pick<Storage, 'getItem' | 'setItem'> & { data: Record<string, string> } {
    const data: Record<string, string> = {};
    return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  }

  it('gaat heen en weer', () => {
    const o = nepOpslag();
    const p = { ...LEEG, blikken: 9, gezichten: 2, besteGelijkenis: 0.44 };
    bewaarPoging(o, p);
    expect(o.data[DAGBOEK_SLEUTEL]).toBeTruthy();
    expect(leesPoging(o)).toEqual(p);
  });

  it('onleesbare inhoud telt als geen poging, niet als een lege', () => {
    const o = nepOpslag();
    o.data[DAGBOEK_SLEUTEL] = '{kapot';
    expect(leesPoging(o)).toBeNull();
    o.data[DAGBOEK_SLEUTEL] = '{"iets":1}';
    expect(leesPoging(o)).toBeNull();
  });

  it('en zonder opslag valt er niets om', () => {
    expect(leesPoging(null)).toBeNull();
    expect(() => bewaarPoging(null, LEEG)).not.toThrow();
  });
});
