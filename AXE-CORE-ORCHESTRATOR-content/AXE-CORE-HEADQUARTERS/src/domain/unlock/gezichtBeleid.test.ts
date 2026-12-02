import { describe, expect, it } from 'vitest';
import {
  beoordeelGezicht,
  bewoog,
  duurKlopt,
  GELIJKENIS_MIN,
  gelijkenisDrempel,
  gezichtsdeelMin,
  inschrijvingKlopt,
  LEVEND_DREMPELS,
  monsterDeugt,
  redenTekst,
  type GeenMatch,
  type Inschrijving,
  type Instellingen,
  type Waarneming,
} from './gezichtBeleid';

const EMB = (n: number) => Array.from({ length: 128 }, () => n);

const INGESCHREVEN: Inschrijving = { monsters: [EMB(1), EMB(2), EMB(3)], op: 0 };

const STRENG: Instellingen = { gelijkenis: 100, afstand: 50, levendheid: 'zwaar' };
const NORMAAL: Instellingen = { gelijkenis: 50, afstand: 50, levendheid: 'licht' };

const GOED: Waarneming = {
  embedding: EMB(1),
  score: 0.9,
  deelVanBeeld: 0.3,
  real: 0.95,
  live: 0.95,
  hoek: { roll: 0, yaw: 0.3, pitch: 0 },
  eersteHoek: { roll: 0, yaw: 0, pitch: 0 },
};

/** Doet alsof elk paar perfect/slecht matcht, zodat het oordeel te sturen is. */
const altijd = (g: number) => () => g;

describe('de drempel is strenger dan die van de bibliotheek', () => {
  it('zelfs de soepelste stand ligt boven 0,5', () => {
    // `human` zegt "similarity above 0.5 can be considered a match". Dat is
    // een grens om fotoalbums mee te groeperen, niet om een computer mee te
    // openen: een vals-positief laat iemand anders binnen op de machine met
    // Luka's sleutels erop.
    expect(gelijkenisDrempel(0)).toBe(GELIJKENIS_MIN);
    expect(GELIJKENIS_MIN).toBeGreaterThan(0.5);
  });

  it('en strenger wordt ook echt strenger', () => {
    expect(gelijkenisDrempel(100)).toBeGreaterThan(gelijkenisDrempel(50));
    expect(gelijkenisDrempel(50)).toBeGreaterThan(gelijkenisDrempel(0));
  });

  it('een onzinnige schuifstand valt terug op iets bruikbaars', () => {
    for (const raar of [NaN, -50, 500, Infinity]) {
      const d = gelijkenisDrempel(raar);
      expect(d).toBeGreaterThanOrEqual(GELIJKENIS_MIN);
      expect(d).toBeLessThanOrEqual(0.85);
    }
  });
});

describe('afstand', () => {
  it('ver toestaan betekent een kleiner gezicht accepteren', () => {
    expect(gezichtsdeelMin(100)).toBeLessThan(gezichtsdeelMin(0));
  });

  it('maar nooit kleiner dan 6% van het beeld', () => {
    // Daaronder komt de embedding uit te weinig pixels en lijkt hij op véél
    // gezichten. Dat is geen herkenning meer maar gokken.
    expect(gezichtsdeelMin(100)).toBeGreaterThanOrEqual(0.06);
  });
});

describe('echt of een foto', () => {
  it('uit eist niets, licht iets, zwaar het meest', () => {
    expect(LEVEND_DREMPELS.uit.real).toBe(0);
    expect(LEVEND_DREMPELS.zwaar.real).toBeGreaterThan(LEVEND_DREMPELS.licht.real);
    expect(LEVEND_DREMPELS.zwaar.beweging).toBe(true);
    expect(LEVEND_DREMPELS.licht.beweging).toBe(false);
  });

  it('beweging telt over alle drie de assen', () => {
    const nul = { roll: 0, yaw: 0, pitch: 0 };
    expect(bewoog(nul, nul)).toBe(false);
    expect(bewoog(nul, { roll: 0.2, yaw: 0, pitch: 0 })).toBe(true);
    expect(bewoog(nul, { roll: 0, yaw: 0.2, pitch: 0 })).toBe(true);
    expect(bewoog(nul, { roll: 0, yaw: 0, pitch: 0.2 })).toBe(true);
  });

  it('en zonder hoekgegevens is er geen beweging bewezen', () => {
    expect(bewoog(null, { roll: 1, yaw: 1, pitch: 1 })).toBe(false);
    expect(bewoog({ roll: 0, yaw: 0, pitch: 0 }, null)).toBe(false);
  });
});

describe('het oordeel', () => {
  it('een goed beeld van een ingeschreven gezicht is een match', () => {
    const o = beoordeelGezicht(GOED, INGESCHREVEN, NORMAAL, altijd(0.9));
    expect(o.match).toBe(true);
    expect(o.reden).toBeNull();
  });

  it('geen gezicht in beeld', () => {
    expect(beoordeelGezicht({ ...GOED, embedding: null }, INGESCHREVEN, NORMAAL, altijd(0.9)).reden)
      .toBe('geen-gezicht');
  });

  it('te klein in beeld', () => {
    expect(beoordeelGezicht({ ...GOED, deelVanBeeld: 0.02 }, INGESCHREVEN, NORMAAL, altijd(0.9)).reden)
      .toBe('te-ver');
  });

  it('niets ingeschreven', () => {
    expect(beoordeelGezicht(GOED, null, NORMAAL, altijd(0.9)).reden).toBe('niet-ingeschreven');
  });

  it('iemand anders', () => {
    const o = beoordeelGezicht(GOED, INGESCHREVEN, NORMAAL, altijd(0.3));
    expect(o.match).toBe(false);
    expect(o.reden).toBe('geen-match');
    expect(o.gelijkenis).toBeCloseTo(0.3);
  });

  it('een foto van Luka komt er niet in', () => {
    const o = beoordeelGezicht({ ...GOED, real: 0.2 }, INGESCHREVEN, NORMAAL, altijd(0.95));
    expect(o.match).toBe(false);
    expect(o.reden).toBe('lijkt-een-foto');
  });

  it('zwaar vraagt om beweging, licht niet', () => {
    const stil: Waarneming = { ...GOED, hoek: { roll: 0, yaw: 0, pitch: 0 } };
    expect(beoordeelGezicht(stil, INGESCHREVEN, STRENG, altijd(0.95)).reden).toBe('beweeg-even');
    expect(beoordeelGezicht(stil, INGESCHREVEN, { ...NORMAAL, levendheid: 'licht' }, altijd(0.95)).match).toBe(true);
  });

  it('de beste van alle monsters telt, niet het eerste', () => {
    // Eén monster is één moment -- dat licht, die bril, die hoek. Zonder dit
    // zou de drempel omlaag moeten om 's avonds nog te werken, en een lage
    // drempel is precies wat je niet wilt.
    const perMonster = new Map([[1, 0.2], [2, 0.95], [3, 0.1]]);
    const vergelijk = (_a: number[], b: number[]) => perMonster.get(b[0]!) ?? 0;
    const o = beoordeelGezicht(GOED, INGESCHREVEN, NORMAAL, vergelijk);
    expect(o.gelijkenis).toBeCloseTo(0.95);
    expect(o.match).toBe(true);
  });

  it('een vreemde hoort niet te horen wat hij moet doen om verder te komen', () => {
    // De vololgorde van het oordeel: eerst wie het is, pas daarna of het echt
    // is. Andersom krijgt een wildvreemde "beweeg even" te zien, en dat is een
    // aanwijzing.
    const vreemdeStil: Waarneming = { ...GOED, hoek: { roll: 0, yaw: 0, pitch: 0 }, real: 0.1 };
    expect(beoordeelGezicht(vreemdeStil, INGESCHREVEN, STRENG, altijd(0.1)).reden).toBe('geen-match');
  });
});

describe('de inschrijving', () => {
  it('een slecht monster hoort er niet in', () => {
    // Een slecht monster verbreedt waar "Luka" op lijkt, en dan lijkt iemand
    // anders daar ook op. Dat maakt de inschrijving niet beter maar slechter.
    expect(monsterDeugt(0.9, 0.3)).toBe(true);
    expect(monsterDeugt(0.3, 0.3)).toBe(false);
    expect(monsterDeugt(0.9, 0.05)).toBe(false);
  });

  it('monsters van verschillende lengte zijn geen inschrijving', () => {
    // Dan komt er een uit een ander model en is de vergelijking betekenisloos
    // in plaats van streng.
    expect(inschrijvingKlopt({ monsters: [EMB(1), [1, 2, 3]], op: 0 })).toBe(false);
    expect(inschrijvingKlopt({ monsters: [EMB(1), EMB(2)], op: 0 })).toBe(true);
  });

  it('leeg of te kort telt niet', () => {
    expect(inschrijvingKlopt(null)).toBe(false);
    expect(inschrijvingKlopt({ monsters: [], op: 0 })).toBe(false);
    expect(inschrijvingKlopt({ monsters: [[1, 2]], op: 0 })).toBe(false);
  });
});

describe('duur', () => {
  it('blijft binnen het bereik en is een heel getal', () => {
    expect(duurKlopt(5)).toBe(5);
    expect(duurKlopt(0)).toBe(2);
    expect(duurKlopt(999)).toBe(15);
    expect(duurKlopt(NaN)).toBe(5);
    expect(duurKlopt(5.6)).toBe(6);
  });
});

describe('elke reden heeft een tekst', () => {
  it('en geen daarvan is een doodlopend "mislukt"', () => {
    const redenen: GeenMatch[] = ['geen-gezicht', 'te-ver', 'niet-ingeschreven', 'geen-match', 'lijkt-een-foto', 'beweeg-even'];
    for (const r of redenen) {
      expect(redenTekst(r).length, `${r} heeft geen tekst`).toBeGreaterThan(5);
      expect(redenTekst(r).toLowerCase()).not.toMatch(/failed|error/);
    }
  });
});
