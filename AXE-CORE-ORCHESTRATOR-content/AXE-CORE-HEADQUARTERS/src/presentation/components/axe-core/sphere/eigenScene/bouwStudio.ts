/**
 * De lege productstudio: hoekloze achtergrond (cyclorama), een plint met een
 * cyaan rand, en twee softboxen die echt licht geven (RectAreaLight).
 */
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { CYAAN, vlek, type Bouw, type BouwContext } from './gemeen';

let rectAreaKlaar = false;

/** Vloer die via een kwartcirkel overgaat in de achterwand: geen hoek, geen horizon. */
function cyclorama(): THREE.Mesh {
  const breed = 16, vloer = 6, boog = 2.2, wand = 7;
  const profiel: [number, number][] = []; // [z, y]
  for (let i = 0; i <= 8; i++) profiel.push([vloer - (i / 8) * vloer, 0]);
  for (let i = 1; i <= 16; i++) {
    const a = (i / 16) * (Math.PI / 2);
    profiel.push([-Math.sin(a) * boog, boog - Math.cos(a) * boog]);
  }
  for (let i = 1; i <= 6; i++) profiel.push([-boog, boog + (i / 6) * wand]);
  const kolommen = 2;
  const pos: number[] = [];
  const idx: number[] = [];
  profiel.forEach(([z, y]) => { for (let c = 0; c < kolommen; c++) pos.push(-breed / 2 + c * breed, y, z); });
  for (let r = 0; r < profiel.length - 1; r++) {
    const a = r * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#1d1e22', roughness: 0.95, metalness: 0, side: THREE.DoubleSide }));
}

function softbox(): THREE.Group {
  const g = new THREE.Group();
  const kap = new THREE.Mesh(
    new THREE.BoxGeometry(1.1, 1.5, 0.45),
    new THREE.MeshStandardMaterial({ color: '#0d0e10', roughness: 0.95 }),
  );
  kap.position.z = -0.24;
  g.add(kap);
  const doek = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.4), new THREE.MeshBasicMaterial({ color: '#f6f8fa', toneMapped: false }));
  doek.position.z = 0.001;
  g.add(doek);
  const licht = new THREE.RectAreaLight('#ffffff', 9, 1.0, 1.4);
  licht.position.z = 0.01;
  // RectAreaLight schijnt langs zijn -z; draai hem naar voren, de kant van het doek.
  licht.rotation.y = Math.PI;
  g.add(licht);
  return g;
}

function statief(hoogte: number): THREE.Group {
  const g = new THREE.Group();
  const zwart = new THREE.MeshStandardMaterial({ color: '#16181b', metalness: 0.7, roughness: 0.45 });
  const paal = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, hoogte, 10), zwart);
  paal.position.y = hoogte / 2;
  g.add(paal);
  for (let i = 0; i < 3; i++) {
    const poot = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.75, 8), zwart);
    const a = (i / 3) * Math.PI * 2;
    poot.position.set(Math.cos(a) * 0.3, 0.3, Math.sin(a) * 0.3);
    poot.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
    g.add(poot);
  }
  return g;
}

export function bouwStudio({ scene }: BouwContext): Bouw {
  if (!rectAreaKlaar) { RectAreaLightUniformsLib.init(); rectAreaKlaar = true; }

  scene.add(cyclorama());
  scene.add(new THREE.HemisphereLight('#dfe8f2', '#0a0b0d', 0.12));
  const top = new THREE.SpotLight('#ffffff', 14, 12, 0.45, 0.85, 2);
  top.position.set(0, 6, 1.5);
  top.target.position.set(0, 0.7, 0);
  scene.add(top, top.target);

  const plint = new THREE.Mesh(
    new THREE.CylinderGeometry(0.9, 0.9, 0.7, 96),
    new THREE.MeshStandardMaterial({ color: '#1b1d21', roughness: 0.38, metalness: 0.25 }),
  );
  plint.position.y = 0.35;
  scene.add(plint);
  const randMat = new THREE.MeshStandardMaterial({ color: CYAAN, emissive: CYAAN, emissiveIntensity: 1.6 });
  const rand = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.012, 12, 160), randMat);
  rand.rotation.x = Math.PI / 2;
  rand.position.y = 0.7;
  scene.add(rand);
  const schaduw = vlek(1.4, '#000000', 0.7);
  schaduw.position.y = 0.003;
  scene.add(schaduw);

  for (const kant of [-1, 1]) {
    const st = statief(2.2);
    // Naast en iets achter de plint: dan kijkt de camera op het doek en niet op de achterkant.
    st.position.set(kant * 2.5, 0, -0.4);
    scene.add(st);
    const sb = softbox();
    sb.position.set(kant * 2.5, 2.3, -0.4);
    sb.lookAt(0, 0.8, 0);
    scene.add(sb);
  }

  return {
    kader: { midden: new THREE.Vector3(0, 1.3, 0.3), straal: 3.4 },
    camera: { hoogte: 9, azimut: 0, zwaai: 4 },
    update(t) {
      randMat.emissiveIntensity = 1.3 + 0.5 * (0.5 + 0.5 * Math.sin(t * 1.3));
    },
  };
}
