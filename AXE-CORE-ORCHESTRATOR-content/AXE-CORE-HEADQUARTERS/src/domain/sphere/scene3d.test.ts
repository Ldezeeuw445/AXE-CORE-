import { describe, expect, it } from 'vitest';
import { CORE_SCENE_URL, isSplineUrl, rustScene, splineVorm, SCENE3D_TABEL, scene3dById, scene3dGepubliceerd } from './scene3d';

describe('scene3d: alleen Spline-scènes in het vak', () => {
  it('laat gepubliceerde Spline-adressen toe', () => {
    expect(isSplineUrl('https://my.spline.design/axecorecore-abc123/')).toBe(true);
    expect(isSplineUrl('https://prod.spline.design/Ab12Cd34/scene.splinecode')).toBe(true);
    expect(splineVorm('https://prod.spline.design/Ab12Cd34/scene.splinecode')).toBe('scene');
    expect(splineVorm('https://my.spline.design/x-1/')).toBe('pagina');
  });

  it('weigert al het andere', () => {
    for (const u of ['http://my.spline.design/x/', 'https://evil.com/my.spline.design/x', 'https://my.spline.design.evil.com/x', 'javascript:alert(1)', 42, null]) {
      expect(isSplineUrl(u), String(u)).toBe(false);
    }
  });
});

describe('AXE kondigt een 3D-scène aan', () => {
  it('[PROJECT: scene3d] met een Spline-adres wordt een projectie, zonder niet', async () => {
    const { parseProjectMarker } = await import('@/application/sphere/sphereDirector');
    const p = parseProjectMarker('Hier: [PROJECT: {"mode":"scene3d","title":"AXE core","url":"https://my.spline.design/axe-core-1/"}]');
    expect(p).toMatchObject({ mode: 'scene3d', mediaUrl: 'https://my.spline.design/axe-core-1/' });
    expect(parseProjectMarker('[PROJECT: {"mode":"scene3d","url":"https://evil.com/x"}]')).toBeNull();
    const { soortVanMode, podiumMaatVoor } = await import('./podium');
    expect(podiumMaatVoor(soortVanMode('scene3d'))).toBe('vol');
  });
});

describe('de vaste-scènetabel', () => {
  it('heeft de vier scènes uit de Spline-opdracht, elk met titel en omschrijving', () => {
    expect(SCENE3D_TABEL.map((s) => s.id)).toEqual(['core', 'northsea-globe', 'fleet', 'studio']);
    for (const s of SCENE3D_TABEL) {
      expect(s.titel.length).toBeGreaterThan(2);
      expect(s.omschrijving.length).toBeGreaterThan(10);
      expect(scene3dById(s.id)).toBe(s);
    }
  });

  it('een adres in de tabel is leeg of een geldig Spline-adres — nooit iets anders', () => {
    for (const s of SCENE3D_TABEL) {
      if (s.url == null) continue;
      expect(isSplineUrl(s.url), `${s.id}: ${s.url}`).toBe(true);
    }
  });

  it('gepubliceerd betekent: adres aanwezig én geldig', () => {
    const core = scene3dById('core');
    expect(scene3dGepubliceerd(core)).toBe(core?.url != null && isSplineUrl(core.url));
    expect(scene3dGepubliceerd(null)).toBe(false);
    expect(scene3dGepubliceerd({ id: 'core', titel: 'x', omschrijving: 'y', url: 'https://evil.com/x' })).toBe(false);
    expect(scene3dGepubliceerd({ id: 'core', titel: 'x', omschrijving: 'y', url: 'https://my.spline.design/axe-core-1/' })).toBe(true);
  });
});

describe('de vier vaste scènes zijn gepubliceerd (1 dec)', () => {
  it('elke scène in de tabel heeft een echt Spline-adres', () => {
    for (const s of SCENE3D_TABEL) expect(scene3dGepubliceerd(s), s.id).toBe(true);
    expect(CORE_SCENE_URL).toBe(scene3dById('core')?.url);
  });
});

describe('het podium in rust', () => {
  const url = 'https://my.spline.design/axecore-1/';
  it('core-scène alleen in rust, met volle kracht, en verborgen tijdens een spraakbeurt', () => {
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'vol', webgpu: 'ja', url })).toEqual({ laden: true, zichtbaar: true });
    expect(rustScene({ heeftInhoud: false, spraakActief: true, kracht: 'vol', webgpu: 'ja', url })).toEqual({ laden: true, zichtbaar: false });
    expect(rustScene({ heeftInhoud: true, spraakActief: false, kracht: 'vol', webgpu: 'ja', url }).laden).toBe(false);
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'plat', webgpu: 'ja', url }).laden).toBe(false);
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'vol', webgpu: 'ja', url: null }).laden).toBe(false);
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'vol', webgpu: 'ja', url: 'https://evil.com/' }).laden).toBe(false);
  });

  // 1 dec: zonder WebGPU toont Spline alleen "requires a WebGPU-capable browser"
  // op zwart, en de bol was dan al weg. Geen WebGPU (of nog onbekend) = de bol blijft.
  it('laadt de scène niet zonder WebGPU, en ook niet zolang dat nog onbekend is', () => {
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'vol', webgpu: 'nee', url })).toEqual({ laden: false, zichtbaar: false });
    expect(rustScene({ heeftInhoud: false, spraakActief: false, kracht: 'vol', webgpu: 'onbekend', url })).toEqual({ laden: false, zichtbaar: false });
  });
});

describe('de vraagrouter (Home en notch) gebruikt dezelfde scèneherkenning', () => {
  it('"laat de opstelling zien" wordt een scene3d-projectie, niet een kaart', async () => {
    const { projectieUitVraag } = await import('@/application/sphere/vraagRouter');
    const p = await projectieUitVraag('laat de opstelling zien');
    expect(p).toMatchObject({ mode: 'scene3d', mediaUrl: scene3dById('fleet')?.url });
  });
});
