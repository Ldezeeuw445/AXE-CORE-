/**
 * De core: glazen bol, chromen kern, ademende cyaan ring op een donkere
 * rastervloer met studiolicht. Het podium in rust en "laat de core in 3D zien".
 */
import * as THREE from 'three';
import { CYAAN, gloeiTextuur, rastervloer, vlek, type Bouw, type BouwContext } from './gemeen';

export function bouwCore({ scene, transparant }: BouwContext): Bouw {
  const hoogte = 1.25;

  scene.add(rastervloer(6, { dekking: transparant ? 0.7 : 1 }));
  const schaduw = vlek(1.25, '#000000', 0.75);
  schaduw.position.y = 0.002;
  scene.add(schaduw);
  const onderGloed = vlek(1.7, '#22D3EE', 0.22, true);
  onderGloed.position.y = 0.004;
  scene.add(onderGloed);

  // Licht: wit sleutellicht linksboven, koele randlicht achter, zachte vulling.
  scene.add(new THREE.HemisphereLight('#bcd6ff', '#050608', 0.35));
  const sleutel = new THREE.DirectionalLight('#ffffff', 2.2);
  sleutel.position.set(-3, 5, 3);
  scene.add(sleutel);
  const rand = new THREE.PointLight(CYAAN, 18, 8, 2);
  rand.position.set(1.6, 2.2, -2.2);
  scene.add(rand);

  const groep = new THREE.Group();
  groep.position.y = hoogte;
  scene.add(groep);

  // Glas: transmissie geeft echte breking van wat erachter staat (kern, ring).
  const glas = new THREE.Mesh(
    new THREE.SphereGeometry(1, 96, 64),
    new THREE.MeshPhysicalMaterial({
      color: '#ffffff',
      transmission: 1,
      thickness: 0.7,
      roughness: 0.04,
      ior: 1.45,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      attenuationColor: new THREE.Color('#c8f6ff'),
      attenuationDistance: 2.5,
      envMapIntensity: 1.3,
      transparent: transparant,
    }),
  );
  groep.add(glas);

  const kern = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.42, 6),
    new THREE.MeshStandardMaterial({ color: '#dfe4ea', metalness: 1, roughness: 0.12 }),
  );
  groep.add(kern);

  const kernGloed = new THREE.Sprite(new THREE.SpriteMaterial({
    map: gloeiTextuur(), color: CYAAN, transparent: true, opacity: 0.35,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  kernGloed.scale.setScalar(1.5);
  groep.add(kernGloed);

  const ringMat = new THREE.MeshStandardMaterial({ color: CYAAN, emissive: CYAAN, emissiveIntensity: 1.6, roughness: 0.3, metalness: 0.2 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.016, 16, 200), ringMat);
  const ringHouder = new THREE.Group();
  // Bijna vlak en licht schuin; hij draait in zijn eigen vlak, zodat hij nooit
  // op zijn kant komt te staan (gezien 2 dec: een verticale streep door de bol).
  ringHouder.rotation.x = Math.PI / 2 - 0.32;
  ringHouder.rotation.z = 0.16;
  ringHouder.add(ring);
  groep.add(ringHouder);

  const ring2 = new THREE.Mesh(
    new THREE.TorusGeometry(1.52, 0.005, 8, 200),
    new THREE.MeshBasicMaterial({ color: CYAAN, transparent: true, opacity: 0.35 }),
  );
  ringHouder.add(ring2);

  return {
    // In rust staat hij achter de tegels: kleiner, zodat hij tussen de kolommen past.
    kader: { midden: new THREE.Vector3(0, hoogte * 0.92, 0), straal: transparant ? 2.9 : 1.9 },
    camera: { hoogte: 10, azimut: 0, zwaai: 6 },
    update(t) {
      // Ademen: ongeveer 4,8 s per adem, rustig genoeg om niet af te leiden.
      const adem = 0.5 + 0.5 * Math.sin(t * 1.3);
      groep.position.y = hoogte + Math.sin(t * 0.65) * 0.04;
      ring.scale.setScalar(1 + adem * 0.025);
      ringMat.emissiveIntensity = 1.1 + adem * 1.1;
      ring.rotation.z = t * 0.12;
      ringHouder.rotation.z = 0.16 + Math.sin(t * 0.15) * 0.06;
      ring2.rotation.z = -t * 0.2;
      kern.rotation.set(t * 0.17, t * 0.23, 0);
      (kernGloed.material as THREE.SpriteMaterial).opacity = 0.22 + adem * 0.25;
      (onderGloed.material as THREE.MeshBasicMaterial).opacity = 0.12 + adem * 0.16;
      rand.intensity = 12 + adem * 10;
    },
  };
}
