import { describe, expect, it } from 'vitest';
import { kiesScene3d, wantsScene3d, resolveScene3d } from './scene3dResolver';

describe('kiesScene3d: alleen als de vraag er echt om vraagt', () => {
  it('kent de vier vaste scènes', () => {
    expect(kiesScene3d('laat de core in 3D zien')).toBe('core');
    expect(kiesScene3d('laat de opstelling zien')).toBe('fleet');
    expect(kiesScene3d('toon de studio')).toBe('studio');
    expect(kiesScene3d('laat de wereldbol met de NorthSea-routes zien')).toBe('northsea-globe');
    expect(kiesScene3d('zet de macs en VPS in 3d in het vak')).toBe('fleet');
    expect(kiesScene3d('show me the globe')).toBe('northsea-globe');
    expect(kiesScene3d('laat de NorthSea routes in 3D zien')).toBe('northsea-globe');
  });

  it('doet niets bij gewone vragen en andere projecties', () => {
    for (const t of [
      'laat de kaart van New York zien',
      'toon de grafiek van goud',
      'laat het nieuws zien',
      'show me BTC chart',
      'wat is de status van de vps',
      'de studio was vroeger een fabriek',
      'laat de northsea routes zien', // zonder 3d/wereldbol: dat is de kaart-resolver
      'hoe laat is het',
    ]) {
      expect(kiesScene3d(t), t).toBeNull();
      expect(wantsScene3d(t), t).toBe(false);
    }
  });

  it('een mededeling is geen scènevraag', () => {
    expect(kiesScene3d('de opstelling draait weer')).toBeNull();
  });
});

describe('resolveScene3d: de eigen scène bij id, nooit een adres (2 dec)', () => {
  it('geeft een scene3d-projectie met het scène-id', () => {
    const p = resolveScene3d('laat de opstelling zien');
    expect(p).toMatchObject({ mode: 'scene3d', title: 'Macs and servers', data: { scene: 'fleet' }, source: 'director' });
    expect(p?.mediaUrl).toBeUndefined();
  });

  it('geeft null zonder scènevraag', () => {
    expect(resolveScene3d('hoe laat is het')).toBeNull();
  });
});

describe('director: een scènevraag valt nooit terug op iets anders', () => {
  it('de wereldbol wordt de scène, geen kaart', async () => {
    const { directFromChat } = await import('@/application/sphere/sphereDirector');
    const p = await directFromChat({ text: 'laat de wereldbol met de NorthSea-routes zien' });
    expect(p).toMatchObject({ mode: 'scene3d', data: { scene: 'northsea-globe' } });
  });

  it('kaart- en grafiekvragen gaan nog steeds naar hun eigen resolver', async () => {
    const { directFromChat } = await import('@/application/sphere/sphereDirector');
    const kaart = await directFromChat({ text: 'laat de kaart van Rotterdam zien' });
    expect(kaart?.mode).toBe('map');
  });
});
