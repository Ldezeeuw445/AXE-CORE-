/**
 * De NorthSea-wereldbol: land als stippen, en alleen de corridors uit
 * domain/sphere/scene3d.ts (de deals van 26 nov). Geen andere havens.
 */
import * as THREE from 'three';
import { feature } from 'topojson-client';
import { geoEquirectangular, geoPath } from 'd3-geo';
import type { Topology, GeometryCollection } from 'topojson-specification';
import { lonLatNaarXyz, northseaBogen, northseaHavens, type CorridorProduct } from '@/domain/sphere/scene3d';
import { gloeiTextuur, label, type Bouw, type BouwContext } from './gemeen';

const R = 1.6;
export const PRODUCT_KLEUR: Record<CorridorProduct, string> = { rijst: '#f3e6c4', koper: '#e8884a' };

const ONDER = new Set(['Sohar']);
const wereld = new THREE.Vector3();
const v3 = (lon: number, lat: number, r = R) => new THREE.Vector3(...lonLatNaarXyz(lon, lat, r));

/**
 * Landstippen: de 110m-landvorm (klein, 50 KB) op een equirectangulair canvas,
 * dan per stip kijken of hij op land valt. Pas geladen als de bol getoond wordt.
 */
async function landStippen(): Promise<Float32Array> {
  const wereld = (await import('world-atlas/land-110m.json')).default as unknown as Topology<{ land: GeometryCollection }>;
  const land = feature(wereld, wereld.objects.land);
  const B = 1024, H = 512;
  const cv = document.createElement('canvas');
  cv.width = B; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  const proj = geoEquirectangular().scale(B / (2 * Math.PI)).translate([B / 2, H / 2]);
  g.fillStyle = '#fff';
  g.beginPath();
  geoPath(proj, g)(land);
  g.fill();
  const px = g.getImageData(0, 0, B, H).data;
  const uit: number[] = [];
  const stap = 1.25;
  for (let lat = -58; lat <= 82; lat += stap) {
    const n = Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / stap));
    for (let i = 0; i < n; i++) {
      const lon = -180 + (i * 360) / n;
      const x = Math.floor(((lon + 180) / 360) * B) % B;
      const y = Math.floor(((90 - lat) / 180) * H);
      if (px[(y * B + x) * 4 + 3] > 128) uit.push(...lonLatNaarXyz(lon, lat, R * 1.002));
    }
  }
  return new Float32Array(uit);
}

export function bouwGlobe({ scene }: BouwContext): Bouw {
  scene.add(new THREE.AmbientLight('#8fa6bf', 0.5));
  const zon = new THREE.DirectionalLight('#ffffff', 1.1);
  zon.position.set(-4, 3, 5);
  scene.add(zon);

  const bol = new THREE.Group();
  scene.add(bol);

  bol.add(new THREE.Mesh(
    new THREE.SphereGeometry(R, 96, 64),
    new THREE.MeshStandardMaterial({ color: '#07111b', roughness: 0.75, metalness: 0.05, envMapIntensity: 0.12 }),
  ));

  // Atmosfeer: een fresnel-rand aan de achterkant, additief.
  bol.add(new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.07, 64, 48),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: { kleur: { value: new THREE.Color('#22D3EE') } },
      vertexShader: 'varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 kleur; varying vec3 vN; void main(){ float f = pow(0.72 - dot(vN, vec3(0.0,0.0,1.0)), 3.0); gl_FragColor = vec4(kleur, clamp(f,0.0,1.0)*0.55); }',
    }),
  ));

  const stipTex = gloeiTextuur();
  landStippen().then((pos) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    bol.add(new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.03, map: stipTex, color: '#b7c9da', transparent: true, opacity: 0.9, depthWrite: false,
    })));
  }).catch(() => { /* zonder land blijft de bol met routes staan */ });

  // Corridors: bogen boven het oppervlak, met een lichtpuls die de richting toont.
  const pulsen: { curve: THREE.QuadraticBezierCurve3; sprite: THREE.Sprite; fase: number }[] = [];
  northseaBogen().forEach((b, i) => {
    const a = v3(...b.van.lonlat);
    const z = v3(...b.naar.lonlat);
    const afstand = a.distanceTo(z);
    const mid = a.clone().add(z).normalize().multiplyScalar(R * (1.04 + afstand * 0.16));
    const curve = new THREE.QuadraticBezierCurve3(a, mid, z);
    const kleur = PRODUCT_KLEUR[b.product];
    bol.add(new THREE.Mesh(
      new THREE.TubeGeometry(curve, 64, 0.0075, 8, false),
      new THREE.MeshBasicMaterial({ color: kleur, transparent: true, opacity: 0.9 }),
    ));
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: stipTex, color: kleur, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    sprite.scale.setScalar(0.07);
    bol.add(sprite);
    pulsen.push({ curve, sprite, fase: i * 0.37 });
  });

  const labels: THREE.Sprite[] = [];
  for (const h of northseaHavens()) {
    const p = v3(...h.lonlat, R * 1.003);
    const stip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
    stip.position.copy(p);
    bol.add(stip);
    const l = label(h.naam, null, 0.075);
    l.position.copy(v3(...h.lonlat, R * 1.03));
    // Sohar ligt vlak naast Jebel Ali: zijn naam onder de stip, anders overlappen ze.
    if (ONDER.has(h.naam)) l.center.set(0.5, 1.1);
    // Zonder dieptetoets: aan de rand van de bol sneed het oppervlak de naam
    // half weg ("hailand"). Achter de bol verbergt update() hem zelf.
    (l.material as THREE.SpriteMaterial).depthTest = false;
    l.renderOrder = 2;
    labels.push(l);
    bol.add(l);
  }

  // Midden van de corridors (~62° O, ~28° N) naar de camera: de bol draait om
  // dat punt heen en weer in plaats van rond, zodat de routes in beeld blijven.
  const basisY = -(62 * Math.PI) / 180;
  bol.rotation.x = (28 * Math.PI) / 180;

  return {
    kader: { midden: new THREE.Vector3(0, 0, 0), straal: R * 1.32 },
    camera: { hoogte: 0, azimut: 0, zwaai: 0 },
    update(t) {
      bol.rotation.y = basisY + Math.sin(t * 0.08) * 0.3;
      bol.updateMatrixWorld();
      for (const l of labels) {
        l.getWorldPosition(wereld);
        l.visible = wereld.z > 0.15;
      }
      for (const p of pulsen) {
        const u = (t * 0.22 + p.fase) % 1;
        p.sprite.position.copy(p.curve.getPoint(u));
        (p.sprite.material as THREE.SpriteMaterial).opacity = Math.sin(u * Math.PI);
      }
    },
  };
}
