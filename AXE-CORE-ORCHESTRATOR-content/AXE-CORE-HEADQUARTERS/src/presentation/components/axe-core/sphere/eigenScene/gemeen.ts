/**
 * Gedeelde bouwstenen voor de eigen 3D-scènes (2 dec, Three.js i.p.v. Spline).
 *
 * Plain three, net als de canvas-bol (HolographicSphere): geen react-three-fiber
 * in dit pad, zodat één scène één renderer en één lus is die we zelf stoppen.
 * Geen modellen of afbeeldingen van buiten: alles is geometrie plus kleine
 * canvas-texturen, zodat een scène direct staat en niets hoeft te downloaden.
 */
import * as THREE from 'three';

export const CYAAN = new THREE.Color('#22D3EE');
export const KAART_ZWART = '#0a0a0b';
const LETTER = '"Inter", -apple-system, "SF Pro Display", system-ui, sans-serif';

/** Wat een scènebouwer teruggeeft aan de motor (AxeScene). */
export interface Bouw {
  /** Per beeld; t in seconden sinds de start. */
  update(t: number): void;
  /** Wat in beeld moet passen: midden en straal, de motor kiest de afstand. */
  kader: { midden: THREE.Vector3; straal: number };
  /** Camerahoek: hoogte en azimut in graden, plus hoe ver hij langzaam heen en weer zwaait. */
  camera: { hoogte: number; azimut: number; zwaai: number; fov?: number };
}

export interface BouwContext {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  /** true = podium in rust: geen eigen achtergrond, de vloer vervaagt in het podium. */
  transparant: boolean;
}

/**
 * Vloer met een fijn raster dat naar de rand toe wegvalt. Eén canvas-textuur,
 * geen GridHelper: die heeft een harde rand en geen verloop, en in de ruststand
 * zou je dan een vierkant op het podium zien staan.
 */
export function rastervloer(straal: number, opties: { lijnen?: number; basis?: string; dekking?: number } = {}): THREE.Mesh {
  const maat = 1024;
  const cv = document.createElement('canvas');
  cv.width = cv.height = maat;
  const g = cv.getContext('2d')!;
  g.fillStyle = opties.basis ?? '#0d0f12';
  g.fillRect(0, 0, maat, maat);
  const n = opties.lijnen ?? 24;
  g.strokeStyle = 'rgba(160,190,210,0.16)';
  g.lineWidth = 1.5;
  for (let i = 0; i <= n; i++) {
    const p = (i / n) * maat;
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, maat); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(maat, p); g.stroke();
  }
  // Rond wegvallen: alles buiten de cirkel doorzichtig.
  g.globalCompositeOperation = 'destination-in';
  const r = g.createRadialGradient(maat / 2, maat / 2, 0, maat / 2, maat / 2, maat / 2);
  r.addColorStop(0, 'rgba(0,0,0,1)');
  r.addColorStop(0.55, 'rgba(0,0,0,0.85)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, maat, maat);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    transparent: true,
    opacity: opties.dekking ?? 1,
    roughness: 0.82,
    metalness: 0.15,
    depthWrite: false,
  });
  const vloer = new THREE.Mesh(new THREE.PlaneGeometry(straal * 2, straal * 2), mat);
  vloer.rotation.x = -Math.PI / 2;
  vloer.renderOrder = -1;
  return vloer;
}

/** Zachte radiale vlek: contactschaduw (donker) of gloed (licht, additief). */
export function vlek(straal: number, kleur: string, dekking: number, additief = false): THREE.Mesh {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.4, 'rgba(255,255,255,0.45)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    color: new THREE.Color(kleur),
    transparent: true,
    opacity: dekking,
    depthWrite: false,
    blending: additief ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(straal * 2, straal * 2), mat);
  m.rotation.x = -Math.PI / 2;
  return m;
}

/** Ronde gloei-stip voor sprites en punten. */
export function gloeiTextuur(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.3, 'rgba(255,255,255,0.6)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
}

/**
 * Een label als sprite: naam in wit, eventueel een tweede regel gedempt.
 * `hoogte` is de hoogte van de eerste regel in wereldeenheden.
 */
export function label(naam: string, rol: string | null, hoogte: number, kleur = '#f2f5f8'): THREE.Sprite {
  const px = 64;
  const rolPx = Math.round(px * 0.62);
  const meet = document.createElement('canvas').getContext('2d')!;
  meet.font = `600 ${px}px ${LETTER}`;
  const b1 = meet.measureText(naam).width;
  meet.font = `500 ${rolPx}px ${LETTER}`;
  const b2 = rol ? meet.measureText(rol).width : 0;
  const pad = 18;
  const w = Math.ceil(Math.max(b1, b2) + pad * 2);
  const h = Math.ceil(px * 1.25 + (rol ? rolPx * 1.35 : 0) + pad);
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'top';
  g.shadowColor = 'rgba(0,0,0,0.85)';
  g.shadowBlur = 10;
  g.font = `600 ${px}px ${LETTER}`;
  g.fillStyle = kleur;
  g.fillText(naam, w / 2, pad / 2);
  if (rol) {
    g.font = `500 ${rolPx}px ${LETTER}`;
    g.fillStyle = 'rgba(200,212,224,0.72)';
    g.fillText(rol, w / 2, pad / 2 + px * 1.25);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  const schaal = hoogte / (px * 1.25);
  s.scale.set(w * schaal, h * schaal, 1);
  s.center.set(0.5, 0);
  return s;
}

/** Alles wat een scène aanmaakte weer vrijgeven (GPU-geheugen op de Mac). */
export function ruimOp(scene: THREE.Scene): void {
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
      mat.dispose();
    }
  });
  if (scene.environment) scene.environment.dispose();
}
