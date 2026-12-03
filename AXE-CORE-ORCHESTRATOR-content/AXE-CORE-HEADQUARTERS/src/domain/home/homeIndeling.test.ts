import { describe, expect, it } from 'vitest';
import {
  HOME_KOLOMMEN, HOME_MODULES, STANDAARD_RIJEN, STANDAARD_TEGELS, botst, rijHoogte, leesIndeling, rasterRijen, schaalNaar, standaardIndeling, toon, verberg, zetNeer, zetVak,
  type HomeTegel,
} from './homeIndeling';

const overlapt = (t: readonly HomeTegel[]) => t.some((a) => t.some((b) => botst(a, b)));

describe('homeIndeling', () => {
  it('standaard: elk vak precies één keer, binnen 24 kolommen, zonder overlap', () => {
    const ids = STANDAARD_TEGELS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(HOME_MODULES.map((m) => m.id).sort());
    expect(STANDAARD_TEGELS.every((t) => t.x >= 0 && t.x + t.w <= HOME_KOLOMMEN)).toBe(true);
    expect(overlapt(STANDAARD_TEGELS)).toBe(false);
  });

  it('standaard: banden sluiten aan, zodat onderkanten op één lijn liggen', () => {
    // Elke kolom van elke band is gevuld tot dezelfde rij: geen gaten in het raster.
    for (const eind of [15, 20, 24]) {
      for (let x = 0; x < HOME_KOLOMMEN; x++) {
        const raakt = STANDAARD_TEGELS.some((t) => x >= t.x && x < t.x + t.w && t.y < eind && t.y + t.h === eind);
        expect(raakt, `kolom ${x} eindigt op rij ${eind}`).toBe(true);
      }
    }
  });

  it('standaard is precies STANDAARD_RIJEN hoog en elke minimale maat past in zijn standaard', () => {
    expect(rasterRijen(STANDAARD_TEGELS)).toBe(STANDAARD_RIJEN);
    for (const t of STANDAARD_TEGELS) {
      const m = HOME_MODULES.find((x) => x.id === t.id)!;
      expect(t.w, t.id).toBeGreaterThanOrEqual(m.minW);
      expect(t.h, t.id).toBeGreaterThanOrEqual(m.minH);
    }
  });

  it('rijHoogte vult de hoogte precies, en valt onder het minimum terug', () => {
    // 1900 × 1050 met de chatplaat eronder: ~760px voor 24 rijen met 8px gat.
    expect(rijHoogte(760, 24, 8)).toEqual({ rij: 24, past: true });
    expect(rijHoogte(1100, 24, 8).rij).toBe(38);
    expect(rijHoogte(400, 24, 8)).toEqual({ rij: 15, past: false });
    expect(rijHoogte(0, 24, 8).past).toBe(false);
  });

  it('de twee 3D-vakken staan naast elkaar in het midden, even groot', () => {
    const s = STANDAARD_TEGELS.find((t) => t.id === 'sphere')!;
    const r = STANDAARD_TEGELS.find((t) => t.id === 'reality')!;
    expect(s.y).toBe(r.y);
    expect([s.w, s.h]).toEqual([r.w, r.h]);
    expect(s.x + s.w).toBe(r.x);
    expect(s.w + r.w).toBeGreaterThanOrEqual(14);
    // Samen de helft van de schermhoogte.
    expect(s.h / STANDAARD_RIJEN).toBeGreaterThanOrEqual(0.5);
  });

  it('zetNeer: de vastgezette tegel wint, de rest zakt alleen naar beneden', () => {
    const t: HomeTegel[] = [
      { id: 'kern', x: 0, y: 0, w: 6, h: 4 },
      { id: 'feed', x: 0, y: 4, w: 6, h: 4 },
    ];
    const uit = zetNeer([{ ...t[0], h: 6 }, t[1]], 'kern');
    expect(uit[1].y).toBe(6);
    expect(overlapt(uit)).toBe(false);
  });

  it('zetVak verschuift en lost overlap op', () => {
    const i = zetVak(standaardIndeling(), 'feed', { x: 0, y: 0, w: 5, h: 6 });
    expect(i.tegels.find((t) => t.id === 'feed')).toMatchObject({ x: 0, y: 0 });
    expect(overlapt(i.tegels)).toBe(false);
  });

  it('klemt op minimale maat en binnen het raster', () => {
    const i = zetVak(standaardIndeling(), 'sphere', { x: 30, y: -3, w: 1, h: 1 });
    const s = i.tegels.find((t) => t.id === 'sphere')!;
    expect(s.w).toBeGreaterThanOrEqual(5);
    expect(s.h).toBeGreaterThanOrEqual(8);
    expect(s.x + s.w).toBeLessThanOrEqual(HOME_KOLOMMEN);
    expect(s.y).toBe(0);
  });

  it('verbergen en terugzetten', () => {
    const weg = verberg(standaardIndeling(), 'mail');
    expect(weg.tegels.some((t) => t.id === 'mail')).toBe(false);
    expect(weg.verborgen).toEqual(['mail']);
    const terug = toon(weg, 'mail');
    expect(terug.verborgen).toEqual([]);
    expect(terug.tegels.some((t) => t.id === 'mail')).toBe(true);
    expect(overlapt(terug.tegels)).toBe(false);
  });

  it('leesIndeling: rommel wordt de standaard, onbekende vakken vallen weg, nieuwe vakken komen erbij', () => {
    expect(leesIndeling(null)).toEqual(standaardIndeling());
    expect(leesIndeling({ v: 9 })).toEqual(standaardIndeling());
    const i = leesIndeling({ v: 1, tegels: [{ id: 'kern', x: 0, y: 0, w: 6, h: 6 }, { id: 'bestaatniet', x: 0, y: 0, w: 1, h: 1 }, { id: 'kern', x: 9, y: 9, w: 6, h: 6 }], verborgen: ['mail'] });
    expect(i.tegels.filter((t) => t.id === 'kern')).toHaveLength(1);
    expect(i.tegels.some((t) => t.id === 'mail')).toBe(false);
    expect(i.tegels).toHaveLength(HOME_MODULES.length - 1);
    expect(overlapt(i.tegels)).toBe(false);
  });

  it('schaalNaar 12 kolommen: binnen het raster en zonder overlap', () => {
    const s = schaalNaar(STANDAARD_TEGELS, 12);
    expect(s.every((t) => t.x >= 0 && t.x + t.w <= 12)).toBe(true);
    expect(overlapt(s)).toBe(false);
    expect(rasterRijen(s)).toBeGreaterThanOrEqual(rasterRijen(STANDAARD_TEGELS));
  });
});
