/**
 * De opstelling: iMac en Mac mini op tafel, de drie VPS'en in een open rek,
 * lijnen ertussen. Namen uit OPSTELLING_KNOPEN; nooit een IP of hostnaam.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { IMAC_SCHERM_TEKST, OPSTELLING_KNOPEN, OPSTELLING_LIJNEN, type OpstellingKnoop } from '@/domain/sphere/scene3d';
import { CYAAN, gloeiTextuur, label, rastervloer, vlek, type Bouw, type BouwContext } from './gemeen';

const ALU = () => new THREE.MeshStandardMaterial({ color: '#c9cdd3', metalness: 1, roughness: 0.32 });

/**
 * Het iMac-scherm als één canvas: "AXE" in één regel, horizontaal. In Spline
 * stond het verticaal omdat de tekst per letter afbrak; hier is het gewoon tekst.
 */
function schermTextuur(): THREE.CanvasTexture {
  const B = 1024, H = 576;
  const cv = document.createElement('canvas');
  cv.width = B; cv.height = H;
  const g = cv.getContext('2d')!;
  const bg = g.createRadialGradient(B / 2, H * 0.45, 20, B / 2, H / 2, B * 0.7);
  bg.addColorStop(0, '#10232b');
  bg.addColorStop(1, '#050708');
  g.fillStyle = bg;
  g.fillRect(0, 0, B, H);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = 'rgba(34,211,238,0.65)';
  g.shadowBlur = 40;
  g.fillStyle = '#eafcff';
  g.font = '700 210px "Inter", -apple-system, system-ui, sans-serif';
  g.fillText(IMAC_SCHERM_TEKST, B / 2, H * 0.46);
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(34,211,238,0.85)';
  g.font = '600 38px "Inter", -apple-system, system-ui, sans-serif';
  g.fillText('C O R E', B / 2, H * 0.72);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function imac(): THREE.Group {
  const g = new THREE.Group();
  const lijf = new THREE.Mesh(new RoundedBoxGeometry(2.4, 1.62, 0.07, 4, 0.04), ALU());
  lijf.position.y = 1.62;
  g.add(lijf);
  // Zwarte rand plus scherm, iets voor het lijf; de kin (onderste strook) blijft alu.
  const rand = new THREE.Mesh(new THREE.PlaneGeometry(2.36, 1.36), new THREE.MeshStandardMaterial({ color: '#08090a', roughness: 0.2 }));
  rand.position.set(0, 1.74, 0.037);
  g.add(rand);
  const scherm = new THREE.Mesh(new THREE.PlaneGeometry(2.26, 1.27), new THREE.MeshBasicMaterial({ map: schermTextuur(), toneMapped: false }));
  scherm.position.set(0, 1.74, 0.038);
  g.add(scherm);
  const voet = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.03, 0.5), ALU());
  voet.position.set(0, 0.015, -0.12);
  g.add(voet);
  const steun = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.95, 0.04), ALU());
  steun.position.set(0, 0.48, -0.16);
  steun.rotation.x = -0.18;
  g.add(steun);
  return g;
}

function macMini(): THREE.Group {
  const g = new THREE.Group();
  const lijf = new THREE.Mesh(new RoundedBoxGeometry(0.9, 0.22, 0.9, 4, 0.06), ALU());
  lijf.position.y = 0.11;
  g.add(lijf);
  const led = new THREE.Mesh(new THREE.CircleGeometry(0.012, 12), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  led.position.set(0.36, 0.1, 0.451);
  g.add(led);
  return g;
}

function server(): { groep: THREE.Group; leds: THREE.MeshBasicMaterial } {
  const g = new THREE.Group();
  const lijf = new THREE.Mesh(
    new RoundedBoxGeometry(1.3, 0.26, 0.9, 3, 0.02),
    new THREE.MeshStandardMaterial({ color: '#25282d', metalness: 0.8, roughness: 0.42 }),
  );
  g.add(lijf);
  const front = new THREE.Mesh(new THREE.PlaneGeometry(1.22, 0.18), new THREE.MeshStandardMaterial({ color: '#121417', metalness: 0.5, roughness: 0.6 }));
  front.position.z = 0.452;
  g.add(front);
  // Ventilatiesleuven als dunne lijnen: geeft schaal zonder model.
  const sleuf = new THREE.MeshStandardMaterial({ color: '#2c3036', metalness: 0.6, roughness: 0.5 });
  for (let i = 0; i < 9; i++) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(0.012, 0.12), sleuf);
    s.position.set(-0.1 + i * 0.05, 0, 0.453);
    g.add(s);
  }
  const leds = new THREE.MeshBasicMaterial({ color: CYAAN });
  for (let i = 0; i < 3; i++) {
    const l = new THREE.Mesh(new THREE.CircleGeometry(0.016, 12), leds);
    l.position.set(-0.5 + i * 0.07, 0, 0.454);
    g.add(l);
  }
  return { groep: g, leds };
}

export function bouwOpstelling({ scene, transparant }: BouwContext): Bouw {
  scene.add(rastervloer(7, { lijnen: 28, dekking: transparant ? 0.7 : 1 }));
  scene.add(new THREE.HemisphereLight('#c8dcff', '#060708', 0.55));
  const sleutel = new THREE.DirectionalLight('#ffffff', 2.4);
  sleutel.position.set(-3, 6, 4);
  scene.add(sleutel);
  const rand = new THREE.PointLight(CYAAN, 10, 9, 2);
  rand.position.set(2.5, 3, -2.5);
  scene.add(rand);

  const plek: Record<OpstellingKnoop['id'], THREE.Vector3> = {
    imac: new THREE.Vector3(-1.5, 0, -0.4),
    'mac-mini': new THREE.Vector3(0.1, 0, 0.7),
    api: new THREE.Vector3(2.3, 1.2, -0.6),
    strato: new THREE.Vector3(2.3, 0.75, -0.6),
    mt5: new THREE.Vector3(2.3, 0.3, -0.6),
  };
  // Waar een lijn op het toestel aankomt.
  const poort: Record<OpstellingKnoop['id'], THREE.Vector3> = {
    imac: plek.imac.clone().add(new THREE.Vector3(0.6, 1.0, 0)),
    'mac-mini': plek['mac-mini'].clone().add(new THREE.Vector3(0, 0.22, 0)),
    api: plek.api.clone().add(new THREE.Vector3(-0.65, 0, 0)),
    strato: plek.strato.clone().add(new THREE.Vector3(-0.65, 0, 0)),
    mt5: plek.mt5.clone().add(new THREE.Vector3(-0.65, 0, 0)),
  };

  const im = imac();
  im.position.copy(plek.imac);
  im.rotation.y = 0.18;
  scene.add(im);
  const mini = macMini();
  mini.position.copy(plek['mac-mini']);
  mini.rotation.y = -0.2;
  scene.add(mini);
  for (const [p, r] of [[plek.imac, 1.5], [plek['mac-mini'], 0.7]] as const) {
    const s = vlek(r, '#000000', 0.6);
    s.position.set(p.x, 0.003, p.z);
    scene.add(s);
  }

  // Open rek: vier staanders en een bodemplaat.
  const rek = new THREE.Group();
  const staal = new THREE.MeshStandardMaterial({ color: '#3a3f46', metalness: 0.9, roughness: 0.4 });
  for (const [x, z] of [[-0.7, -0.5], [0.7, -0.5], [-0.7, 0.5], [0.7, 0.5]]) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.55, 0.04), staal);
    s.position.set(x, 0.775, z);
    rek.add(s);
  }
  const bodem = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.04, 1.04), staal);
  bodem.position.y = 0.04;
  rek.add(bodem);
  rek.position.set(plek.api.x, 0, plek.api.z);
  scene.add(rek);
  const rekSchaduw = vlek(1.1, '#000000', 0.6);
  rekSchaduw.position.set(plek.api.x, 0.003, plek.api.z);
  scene.add(rekSchaduw);

  const ledMats: THREE.MeshBasicMaterial[] = [];
  for (const id of ['api', 'strato', 'mt5'] as const) {
    const s = server();
    s.groep.position.copy(plek[id]);
    scene.add(s.groep);
    ledMats.push(s.leds);
  }

  // Labels: naam en rol, boven het toestel (servers: rechts van het rek).
  const labelPlek: Record<OpstellingKnoop['id'], THREE.Vector3> = {
    imac: plek.imac.clone().add(new THREE.Vector3(0, 2.62, 0)),
    'mac-mini': plek['mac-mini'].clone().add(new THREE.Vector3(0.62, 0.02, 0.5)),
    api: plek.api.clone().add(new THREE.Vector3(1.45, -0.14, 0.3)),
    strato: plek.strato.clone().add(new THREE.Vector3(1.45, -0.14, 0.3)),
    mt5: plek.mt5.clone().add(new THREE.Vector3(1.45, -0.14, 0.3)),
  };
  for (const k of OPSTELLING_KNOPEN) {
    const l = label(k.naam, k.rol, k.soort === 'vps' ? 0.17 : 0.17);
    l.position.copy(labelPlek[k.id]);
    // De Mac mini is laag: zijn naam staat rechts ernaast, niet erboven door de lijnen heen.
    if (k.id === 'mac-mini') l.center.set(0, 0);
    scene.add(l);
  }

  const stip = gloeiTextuur();
  const pulsen: { curve: THREE.QuadraticBezierCurve3; sprite: THREE.Sprite; fase: number }[] = [];
  OPSTELLING_LIJNEN.forEach((lijn, i) => {
    const a = poort[lijn.van];
    const z = poort[lijn.naar];
    const mid = a.clone().lerp(z, 0.5);
    mid.y = Math.max(a.y, z.y) + 0.35 + a.distanceTo(z) * 0.12;
    // Kwadratische boog door `mid`: CatmullRom met drie punten gooide in getPoint
    // (distanceToSquared op een ontbrekend punt) en hield de lus een beeld op.
    const steun = mid.clone().multiplyScalar(2).sub(a.clone().add(z).multiplyScalar(0.5));
    const curve = new THREE.QuadraticBezierCurve3(a, steun, z);
    scene.add(new THREE.Mesh(
      new THREE.TubeGeometry(curve, 48, 0.008, 8, false),
      new THREE.MeshBasicMaterial({ color: CYAAN, transparent: true, opacity: 0.55 }),
    ));
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: stip, color: CYAAN, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    sprite.scale.setScalar(0.13);
    scene.add(sprite);
    pulsen.push({ curve, sprite, fase: i * 0.29 });
    if (lijn.label) {
      const l = label(lijn.label, null, 0.1, '#9eeefc');
      l.position.copy(mid).add(new THREE.Vector3(0, 0.05, 0));
      scene.add(l);
    }
  });

  return {
    kader: { midden: new THREE.Vector3(0.75, 1.2, 0), straal: 3.3 },
    camera: { hoogte: 16, azimut: -8, zwaai: 5 },
    update(t) {
      for (const p of pulsen) {
        const u = (t * 0.3 + p.fase) % 1;
        p.sprite.position.copy(p.curve.getPoint(u));
        (p.sprite.material as THREE.SpriteMaterial).opacity = Math.sin(u * Math.PI);
      }
      ledMats.forEach((m, i) => m.color.copy(CYAAN).multiplyScalar(0.55 + 0.45 * Math.abs(Math.sin(t * 1.7 + i))));
    },
  };
}
