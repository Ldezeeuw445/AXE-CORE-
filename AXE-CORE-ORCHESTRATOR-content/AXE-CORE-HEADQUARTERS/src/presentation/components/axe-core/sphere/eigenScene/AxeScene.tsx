/**
 * Eén eigen 3D-scène (2 dec): één renderer, één lus, die we zelf stoppen.
 *
 * Licht voor de Mac: hoogstens 30 beelden per seconde, pixelratio begrensd op
 * 1,5, en niet tekenen als hij verborgen is (`actief`) of het venster uit beeld
 * is. Geen modellen of afbeeldingen van buiten; de omgevingsreflectie komt uit
 * RoomEnvironment (één keer, op de GPU).
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Scene3dId } from '@/domain/sphere/scene3d';
import { KAART_ZWART, ruimOp, type Bouw, type BouwContext } from './gemeen';
import { bouwCore } from './bouwCore';
import { bouwGlobe } from './bouwGlobe';
import { bouwOpstelling } from './bouwOpstelling';
import { bouwStudio } from './bouwStudio';

const BOUWERS: Record<Scene3dId, (ctx: BouwContext) => Bouw> = {
  core: bouwCore,
  'northsea-globe': bouwGlobe,
  fleet: bouwOpstelling,
  studio: bouwStudio,
};

const FPS = 30;

export interface AxeSceneProps {
  id: Scene3dId;
  /** false = niet tekenen (bv. de rustscène tijdens een spraakbeurt). */
  actief?: boolean;
  /** true = geen eigen achtergrond: de scène staat op het podium. */
  transparant?: boolean;
  /** Na het eerste getekende beeld. */
  onKlaar?: () => void;
  /** Geen WebGL of de scène viel om. */
  onFout?: () => void;
  className?: string;
}

/** Afstand zodat een bol met straal r horizontaal én verticaal in beeld past. */
function afstandVoor(r: number, fovGraden: number, aspect: number): number {
  const v = (fovGraden * Math.PI) / 180;
  const h = 2 * Math.atan(Math.tan(v / 2) * aspect);
  return r / Math.sin(Math.min(v, h) / 2);
}

export function AxeScene({ id, actief = true, transparant = false, onKlaar, onFout, className }: AxeSceneProps) {
  const vak = useRef<HTMLDivElement | null>(null);
  const actiefRef = useRef(actief);
  const klaarRef = useRef(onKlaar);
  const foutRef = useRef(onFout);
  useEffect(() => { actiefRef.current = actief; }, [actief]);
  useEffect(() => { klaarRef.current = onKlaar; foutRef.current = onFout; }, [onKlaar, onFout]);

  useEffect(() => {
    const el = vak.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: transparant, powerPreference: 'low-power' });
    } catch {
      foutRef.current?.();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(KAART_ZWART, transparant ? 0 : 1);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const kamer = new RoomEnvironment();
    scene.environment = pmrem.fromScene(kamer, 0.04).texture;
    kamer.traverse((o) => { (o as THREE.Mesh).geometry?.dispose(); });
    pmrem.dispose();

    let bouw: Bouw;
    try {
      bouw = BOUWERS[id]({ scene, renderer, transparant });
    } catch {
      renderer.dispose();
      el.removeChild(renderer.domElement);
      foutRef.current?.();
      return;
    }

    const fov = bouw.camera.fov ?? 35;
    const camera = new THREE.PerspectiveCamera(fov, 1, 0.05, 100);
    let afstand = 8;
    const pas = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      afstand = afstandVoor(bouw.kader.straal, fov, camera.aspect);
    };
    pas();
    const ro = new ResizeObserver(pas);
    ro.observe(el);

    const zet = (t: number) => {
      const az = ((bouw.camera.azimut + Math.sin(t * 0.1) * bouw.camera.zwaai) * Math.PI) / 180;
      const el2 = (bouw.camera.hoogte * Math.PI) / 180;
      const m = bouw.kader.midden;
      camera.position.set(
        m.x + afstand * Math.cos(el2) * Math.sin(az),
        m.y + afstand * Math.sin(el2),
        m.z + afstand * Math.cos(el2) * Math.cos(az),
      );
      camera.lookAt(m);
    };

    const start = performance.now();
    let vorige = 0;
    let eerste = true;
    let raf = 0;
    const lus = (nu: number) => {
      raf = requestAnimationFrame(lus);
      if (!actiefRef.current || document.hidden) return;
      if (nu - vorige < 1000 / FPS - 2) return;
      vorige = nu;
      const t = (nu - start) / 1000;
      bouw.update(t);
      zet(t);
      renderer.render(scene, camera);
      if (eerste) { eerste = false; klaarRef.current?.(); }
    };
    raf = requestAnimationFrame(lus);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      ruimOp(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentElement === el) el.removeChild(renderer.domElement);
    };
  }, [id, transparant]);

  return <div ref={vak} className={className} data-axe-eigen-scene={id} style={{ width: '100%', height: '100%' }} />;
}
