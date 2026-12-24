/**
 * figures - The low-poly people: railfans, families on the platform, work crews.
 *
 * Everyone is built by addFigure(), so they share the same proportions:
 * tapered body, round head, sleeves and hands, shoes. About 1.75 m tall,
 * standing on y = 0 and facing +z. The parts are plain meshes; the caller
 * bakes them together (bakeStatic), so a whole crowd is still one draw call.
 *
 * The right arm is left out, because it moves: Bystanders and TrackCrews
 * draw it themselves, turning at SHOULDER.
 */

import * as THREE from 'three';

/** Where the right arm turns (metres, before scaling) */
export const SHOULDER = { x: 0.27, y: 1.38 };

export interface FigureLook {
  top: THREE.Material;
  legs: THREE.Material;
  skin: THREE.Material;
  shoes: THREE.Material;
  /** Reflective bands round a hi-vis vest */
  stripes?: THREE.Material;
  /** Hair, or what's on their head */
  hair?: THREE.Material;
  hat?: { material: THREE.Material; kind: 'cap' | 'hard hat' };
  /** Bare forearms (short sleeves) instead of long sleeves */
  shortSleeves?: boolean;
}

/** Shared shapes: made once, copied when they're baked */
const G = {
  torso: new THREE.CylinderGeometry(0.235, 0.185, 0.6, 8),
  hips: new THREE.CylinderGeometry(0.185, 0.2, 0.16, 8),
  leg: new THREE.CylinderGeometry(0.095, 0.07, 0.74, 6),
  shoe: new THREE.BoxGeometry(0.13, 0.09, 0.27),
  neck: new THREE.CylinderGeometry(0.06, 0.07, 0.1, 6),
  head: new THREE.SphereGeometry(0.135, 8, 6),
  hair: new THREE.SphereGeometry(0.148, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.52),
  dome: new THREE.SphereGeometry(0.165, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.5),
  brim: new THREE.CylinderGeometry(0.2, 0.2, 0.025, 10),
  peak: new THREE.BoxGeometry(0.2, 0.025, 0.16),
  band: new THREE.CylinderGeometry(0.232, 0.222, 0.05, 8),
  sleeve: new THREE.CylinderGeometry(0.072, 0.066, 0.26, 6),
  forearm: new THREE.CylinderGeometry(0.052, 0.044, 0.3, 6),
  hand: new THREE.SphereGeometry(0.056, 6, 5),
};

type Add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z?: number) => THREE.Mesh;
const adder = (parent: THREE.Object3D): Add => (geo, mat, x, y, z = 0) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
};

/** An arm hanging from (x, y): sleeve, forearm, hand */
export function addArm(parent: THREE.Object3D, sleeve: THREE.Material, forearm: THREE.Material, skin: THREE.Material, x = 0, y = 0): void {
  const add = adder(parent);
  add(G.sleeve, sleeve, x, y - 0.11);
  add(G.forearm, forearm, x, y - 0.38);
  add(G.hand, skin, x, y - 0.56);
}

/** Everything but the right arm */
export function addFigure(parent: THREE.Object3D, look: FigureLook): void {
  const add = adder(parent);
  for (const side of [-1, 1]) {
    add(G.leg, look.legs, side * 0.1, 0.44);
    add(G.shoe, look.shoes, side * 0.1, 0.045, 0.04);
  }
  add(G.hips, look.legs, 0, 0.85).scale.z = 0.68;
  add(G.torso, look.top, 0, 1.15).scale.z = 0.62;
  if (look.stripes) for (const y of [1.0, 1.24]) add(G.band, look.stripes, 0, y).scale.set(y > 1.1 ? 1.03 : 0.93, 1, 0.66);
  add(G.neck, look.skin, 0, 1.47);
  add(G.head, look.skin, 0, 1.6);
  if (look.hat) {
    if (look.hat.kind === 'hard hat') {
      add(G.dome, look.hat.material, 0, 1.63);
      add(G.brim, look.hat.material, 0, 1.64);
    } else {
      add(G.hair, look.hat.material, 0, 1.62).scale.setScalar(1.04);
      add(G.peak, look.hat.material, 0, 1.64, 0.17);
    }
  } else if (look.hair) add(G.hair, look.hair, 0, 1.615, -0.012);
  addArm(parent, look.top, look.shortSleeves ? look.skin : look.top, look.skin, -SHOULDER.x, SHOULDER.y);
}

/**
 * The waving arm for a crowd (one InstancedMesh, coloured per person): the
 * whole arm in one piece, hanging from the origin. The short sleeve at the
 * shoulder is part of the still body: see addSleeve.
 */
export function waveArmGeometry(): THREE.BufferGeometry {
  // (a lathe: one closed shape from shoulder to fingertips)
  const profile = [[0.001, -0.62], [0.05, -0.58], [0.056, -0.54], [0.044, -0.48], [0.052, -0.28], [0.06, -0.05], [0.001, 0.02]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(profile, 6);
}

/** The shoulder the waving arm comes out of */
export function addSleeve(parent: THREE.Object3D, top: THREE.Material): void {
  adder(parent)(SLEEVE_CAP, top, SHOULDER.x - 0.015, SHOULDER.y);
}
const SLEEVE_CAP = new THREE.SphereGeometry(0.088, 7, 5);
