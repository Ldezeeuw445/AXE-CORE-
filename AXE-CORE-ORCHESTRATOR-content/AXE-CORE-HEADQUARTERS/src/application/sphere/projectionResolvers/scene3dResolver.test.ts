import { afterEach, describe, expect, it } from 'vitest';
import { kiesScene3d, wantsScene3d, resolveScene3d } from './scene3dResolver';
import { SCENE3D_TABEL } from '@/domain/sphere/scene3d';

const BACKUP = SCENE3D_TABEL.map((s) => s.url);
afterEach(() => {
  SCENE3D_TABEL.forEach((s, i) => { (s as { url: string | null }).url = BACKUP[i]; });
});

function publiceer(id: string, url: string | null) {
  const s = SCENE3D_TABEL.find((x) => x.id === id);
  if (!s) throw new Error(`onbekende scène ${id}`);
  (s as { url: string | null }).url = url;
}

/** Sinds 1 dec zijn alle vier gepubliceerd; het lege pad blijft bewaakt. */
function ontpubliceer(id: string) {
  publiceer(id, null);
}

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

describe('resolveScene3d: gepubliceerd of eerlijk niets', () => {
  it('geeft null zolang de scène geen gepubliceerd adres heeft', () => {
    ontpubliceer('fleet');
    expect(resolveScene3d('laat de opstelling zien')).toBeNull();
  });

  it('geeft een scene3d-projectie zodra het adres in de tabel staat', () => {
    publiceer('fleet', 'https://my.spline.design/axe-fleet-1/');
    const p = resolveScene3d('laat de opstelling zien');
    expect(p).toMatchObject({
      mode: 'scene3d',
      title: 'Macs and servers',
      mediaUrl: 'https://my.spline.design/axe-fleet-1/',
      source: 'director',
    });
  });

  it('weigert een verkeerd adres in de tabel', () => {
    publiceer('studio', 'https://evil.com/studio');
    expect(resolveScene3d('toon de studio')).toBeNull();
  });
});

describe('director: een scènevraag valt nooit terug op iets anders', () => {
  it('ongepubliceerde scène → null, geen kaart of grafiek', async () => {
    const { directFromChat } = await import('@/application/sphere/sphereDirector');
    ontpubliceer('northsea-globe');
    ontpubliceer('fleet');
    expect(await directFromChat({ text: 'laat de wereldbol met de NorthSea-routes zien' })).toBeNull();
    expect(await directFromChat({ text: 'laat de opstelling zien' })).toBeNull();
  });

  it('kaart- en grafiekvragen gaan nog steeds naar hun eigen resolver', async () => {
    const { directFromChat } = await import('@/application/sphere/sphereDirector');
    const kaart = await directFromChat({ text: 'laat de kaart van Rotterdam zien' });
    expect(kaart?.mode).toBe('map');
  });
});
