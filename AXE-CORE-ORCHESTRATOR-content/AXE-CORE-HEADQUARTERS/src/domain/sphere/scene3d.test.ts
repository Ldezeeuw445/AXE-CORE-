import { describe, expect, it } from 'vitest';
import {
  IMAC_SCHERM_TEKST, isScene3dId, lonLatNaarXyz, northseaBogen, northseaHavens, NORTHSEA_CORRIDORS,
  OPSTELLING_KNOPEN, OPSTELLING_LIJNEN, rustScene, scene3dById, scene3dVanPayload, SCENE3D_TABEL,
} from './scene3d';
import { PLAATSEN } from '@/domain/northsea/plaatsen';

describe('de vaste-scènetabel', () => {
  it('heeft de vier scènes, elk met titel en omschrijving', () => {
    expect(SCENE3D_TABEL.map((s) => s.id)).toEqual(['core', 'northsea-globe', 'fleet', 'studio']);
    for (const s of SCENE3D_TABEL) {
      expect(s.titel.length).toBeGreaterThan(2);
      expect(s.omschrijving.length).toBeGreaterThan(10);
      expect(scene3dById(s.id)).toBe(s);
    }
  });

  // 2 dec: de scènes zijn van ons (Three.js). Geen adres meer in de tabel, dus
  // ook geen Spline-pagina met "Built with Spline" en geen WebGPU-eis.
  it('bevat geen adres meer, en een payload wijst een scène aan bij id', () => {
    expect(JSON.stringify(SCENE3D_TABEL)).not.toMatch(/https?:|spline/i);
    expect(scene3dVanPayload({ data: { scene: 'fleet' } })).toBe('fleet');
    expect(scene3dVanPayload({ data: { scene: 'https://my.spline.design/x/' } })).toBeNull();
    expect(scene3dVanPayload({})).toBeNull();
    expect(isScene3dId('studio')).toBe(true);
    expect(isScene3dId('mars')).toBe(false);
  });
});

describe('AXE kondigt een 3D-scène aan', () => {
  it('[PROJECT: scene3d] met een scène-id wordt een projectie; een adres niet meer', async () => {
    const { parseProjectMarker } = await import('@/application/sphere/sphereDirector');
    const p = parseProjectMarker('Hier: [PROJECT: {"mode":"scene3d","title":"AXE core","scene":"core"}]');
    expect(p).toMatchObject({ mode: 'scene3d', data: { scene: 'core' } });
    expect(parseProjectMarker('[PROJECT: {"mode":"scene3d","url":"https://my.spline.design/axe-core-1/"}]')).toBeNull();
    expect(parseProjectMarker('[PROJECT: {"mode":"scene3d","scene":"mars"}]')).toBeNull();
    const { soortVanMode, podiumMaatVoor } = await import('./podium');
    expect(podiumMaatVoor(soortVanMode('scene3d'))).toBe('vol');
  });
});

describe('het podium in rust', () => {
  it('core-scène alleen in rust, met volle kracht, en verborgen tijdens een spraakbeurt', () => {
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'vol' })).toEqual({ laden: true, zichtbaar: true });
    // De canvas-bol volgt de microfoon: tijdens een spraakbeurt komt hij terug.
    expect(rustScene({ heeftInhoud: false, spraakActief: true, kracht: 'vol' })).toEqual({ laden: true, zichtbaar: false });
    expect(rustScene({ heeftInhoud: true, spraakActief: false, kracht: 'vol' }).laden).toBe(false);
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'licht' }).laden).toBe(false);
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'plat' }).laden).toBe(false);
  });
});

describe('NorthSea-wereldbol: alleen havens en corridors uit de deals van 26 nov', () => {
  it('precies de zes corridors, elk met een bekende plaats', () => {
    expect(NORTHSEA_CORRIDORS.map((c) => `${c.product}:${c.van}>${c.naar}`)).toEqual([
      'rijst:bangkok>jebel ali',
      'koper:jebel ali>hamburg',
      'koper:sohar>hamburg',
      'koper:mersin>hamburg',
      'koper:novorossiysk>hamburg',
      'koper:dar es salaam>qinzhou',
    ]);
    for (const c of NORTHSEA_CORRIDORS) {
      expect(PLAATSEN.has(c.van), c.van).toBe(true);
      expect(PLAATSEN.has(c.naar), c.naar).toBe(true);
    }
  });

  it('havens één keer, coördinaten uit PLAATSEN, Thailand als naam voor de rijstbron', () => {
    const namen = northseaHavens().map((h) => h.naam).sort();
    expect(namen).toEqual(['Dar es Salaam', 'Hamburg', 'Jebel Ali', 'Mersin', 'Novorossiysk', 'Qinzhou', 'Sohar', 'Thailand']);
    expect(northseaBogen()[0].naar.lonlat).toEqual(PLAATSEN.get('jebel ali')!.lonlat);
  });

  it('lonLatNaarXyz legt de bol neer als een atlas', () => {
    const r = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);
    expect(r(lonLatNaarXyz(0, 0, 1))).toEqual([0, 0, 1]);
    expect(r(lonLatNaarXyz(90, 0, 2))).toEqual([2, 0, 0]);
    expect(r(lonLatNaarXyz(0, 90, 1))).toEqual([0, 1, 0]);
  });
});

describe('de opstelling', () => {
  it('Mac mini, iMac en drie VPS-en, zonder IP of hostnaam', () => {
    expect(OPSTELLING_KNOPEN.map((k) => k.id)).toEqual(['mac-mini', 'imac', 'api', 'strato', 'mt5']);
    expect(OPSTELLING_KNOPEN.filter((k) => k.soort === 'vps')).toHaveLength(3);
    const tekst = JSON.stringify([OPSTELLING_KNOPEN, OPSTELLING_LIJNEN]);
    expect(tekst).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
    expect(tekst).not.toMatch(/\.(com|net|de|nl|io)\b/i);
    const ids = new Set(OPSTELLING_KNOPEN.map((k) => k.id));
    for (const l of OPSTELLING_LIJNEN) { expect(ids.has(l.van)).toBe(true); expect(ids.has(l.naar)).toBe(true); }
  });

  it('"AXE" op het iMac-scherm is één woord, geen letter per regel', () => {
    expect(IMAC_SCHERM_TEKST).toBe('AXE');
    expect(IMAC_SCHERM_TEKST).not.toMatch(/\n/);
  });
});

describe('de vraagrouter (Home en notch) gebruikt dezelfde scèneherkenning', () => {
  it('"laat de opstelling zien" wordt een scene3d-projectie, niet een kaart', async () => {
    const { projectieUitVraag } = await import('@/application/sphere/vraagRouter');
    const p = await projectieUitVraag('laat de opstelling zien');
    expect(p).toMatchObject({ mode: 'scene3d', data: { scene: 'fleet' } });
  });
});
