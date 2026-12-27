/**
 * RailGrinder - The rail grinding consist: 9 cars, built from ~4,000 simple
 * boxes and cylinders, then merged so the whole train is only a few draw calls
 * (see core/movingParts.ts).
 *
 * Order along the track, front (+z, direction of travel) to back:
 *
 *   [lead power car] [generator] [water] [grind ×4] [water] [rear cab]
 *       +67             +52        +38    +24 +12 0 -12  -26     -42
 *   (numbers = metres from grinderPosition to the car's centre)
 *
 * Each car type has its own outline so you can tell them apart at a glance:
 *   - lead power car: tall cab with raked windscreen up front, a narrower
 *     engine hood behind it with walkways and handrails either side
 *   - generator car: boxy, louvred sides, big radiator housing on the roof
 *   - water cars: a round tank lying on a flat deck
 *   - grinding cars: tapered roof, raised deck, and the two stone carriages
 *     hanging OPEN underneath so you can see the stones meet the rail
 *   - rear cab: cab facing backward plus a crew section with a row of windows
 *
 * Local car axes: x = right, y = up (0 = top of the rail), z = forward.
 */

import * as THREE from 'three';
import { createVertexPbrMaterial } from '../core/bakeStatic';
import { MovingParts } from '../core/movingParts';
import { part, type Steps } from '../core/slices';

/** Half the distance between the wheels' running circles (m) */
const WG = 0.72;
/** Top of the deck (floor) on every car, metres above the rail */
const DECK_Y = 1.2;

/**
 * Where the 8 stones of each grinding car sit along the car (metres from the
 * car's centre). Two carriages of 4, between the trucks. GrindEffects uses
 * the same numbers so the sparks come out exactly under the stones.
 */
export const STONE_Z = [-3.3, -2.5, -1.7, -0.9, 0.9, 1.7, 2.5, 3.3];
/** Stones sit over the rail heads: this far either side of the track centre (m) */
export const STONE_X = 0.8;
/** Height of the stone pivot when the stones are up (they drop this far onto the rail) */
const STONE_REST_Y = 0.25;
/** How far the stone carriages drop while grinding (m) */
const GRIND_DROP = 0.25;
/** Centres of the two stone carriages under each grinding car */
const CARRIAGE_Z = [-2.1, 2.1];

/**
 * Car numbers painted on the side plates and lit number boards (one row of
 * the label texture each). Index = car index in `cars`.
 */
const CAR_NUMBERS = ['RG 401', 'RG 402', 'RG 403', 'RG 404', 'RG 405', 'RG 406', 'RG 407', 'RG 408', 'RG 409'];
const LABEL_ROWS = 16;

export interface GrinderCar { group: THREE.Group; offset: number; halfLength: number; }

/**
 * The paint job, worked out in the shader from each part's height and place
 * along the car. It costs nothing extra to draw, works on merged meshes, and
 * lines up from car to car, so the whole train reads as one design:
 *
 *   lining   (body paint only) a charcoal band along the bottom of every car
 *            with a white pinstripe above it
 *   panels   (body paint only) each steel sheet is a touch lighter or darker
 *            than the next, with a soft shine near its top
 *   grime    brown toward the bottom, where brake dust, ballast dust and
 *            grinding fines collect, in streaks; a little soot on the roof
 *
 * Which of these a piece gets is stored in its corners, in `aPaint`: see PAINT.
 * `position` in the shader is the place inside the car (each part's corners are
 * stored in its own space), so the paint stays put however the car moves.
 */
const PAINT = {
  /** The stones: always freshly worn, and their height isn't height in the car */
  clean: 0,
  /** Everything else: grime */
  parts: 1,
  /** Body paint and trim: lining, panels and grime */
  body: 2,
};
function addPaint(mat: THREE.MeshStandardMaterial): void {
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile.call(mat, shader, renderer);
    shader.vertexShader = 'attribute float aPaint;\nvarying float vPaint;\nvarying vec3 vCarPos;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n  vCarPos = position;\n  vPaint = aPaint;');
    shader.fragmentShader = `varying vec3 vCarPos;
      varying float vPaint;
      float carHash(float n) { return fract(sin(n * 91.7) * 4375.5); }
      ` + shader.fragmentShader.replace(
      '#include <color_fragment>', `#include <color_fragment>
      if (vPaint > 1.5) {
        // Steel sheets 1.9 m long, none quite the same shade
        float sheet = floor(vCarPos.z / 1.9 + 0.5);
        diffuseColor.rgb *= 0.95 + 0.09 * carHash(sheet + 3.0);
        diffuseColor.rgb *= 1.0 + 0.1 * smoothstep(2.3, 2.85, vCarPos.y);
        // Charcoal band and white pinstripe
        float band = step(${DECK_Y.toFixed(2)}, vCarPos.y) * step(vCarPos.y, 1.58);
        float pin = step(1.58, vCarPos.y) * step(vCarPos.y, 1.66);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.038, 0.048), band);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.86, 0.82), pin);
      }
      // 1 at the bottom of the body, 0 from about 2.6 m up, running down in streaks
      float dirty = step(0.5, vPaint);
      float streak = carHash(floor(vCarPos.z * 5.0)) * 0.5 + carHash(floor(vCarPos.z * 1.7) + 40.0) * 0.5;
      float grime = 1.0 - smoothstep(0.9, 1.9 + 0.9 * streak, vCarPos.y);
      // a little exhaust soot on the roofs
      float soot = smoothstep(3.5, 4.3, vCarPos.y) * 0.22;
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.66, 0.56, 0.45), grime * 0.7 * dirty);
      diffuseColor.rgb *= 1.0 - soot * dirty;`);
  };
  // A different shader from the plain version: give it its own cache key
  mat.customProgramCacheKey = () => prevKey() + '|paint';
}

/** Texture with every car number on it (rows), for side plates and number boards */
function createLabelTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 32 * LABEL_ROWS;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#111111';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 22px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  CAR_NUMBERS.forEach((text, row) => {
    const y = row * 32;
    ctx.strokeStyle = '#d8c060';
    ctx.lineWidth = 2;
    ctx.strokeRect(3, y + 3, canvas.width - 6, 26);
    ctx.fillStyle = '#f4f0e0';
    ctx.fillText(text, canvas.width / 2, y + 17);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class RailGrinder {
  readonly cars: GrinderCar[] = [];
  readonly group: THREE.Group;
  private beaconPhase = 0;
  /** One group per grinding car holding its two stone carriages (they drop together) */
  private grindModules: THREE.Object3D[] = [];
  /**
   * The stones themselves, one group per rail per grinding car, pivoting on
   * the rail head: they tilt to the angle you set and lift when you take the
   * pressure off.
   */
  private stoneSets: { group: THREE.Object3D; side: -1 | 1; restY: number }[] = [];
  private stoneAngle = { left: 0, right: 0 };
  private stoneLift = { left: 0, right: 0 };
  /** Seconds left of the little hop the stones make crossing into a new section */
  private hop = 0;
  /** The whole train, drawn as a few meshes (one per kind of paint) */
  private merged!: MovingParts;
  private grindModuleRestY: number[] = [];
  private _grinding = false;
  private m: Record<string, THREE.Material>;
  /** Which car is being built (picks its number on the label texture) */
  private carIndex = 0;

  /** It still has to be built: call build() (all at once with runNow, or a bit per frame) */
  constructor() {
    this.group = new THREE.Group();
    const labelTex = createLabelTexture();

    this.m = {
      body: new THREE.MeshStandardMaterial({ color: 0xeed202, metalness: 0.05, roughness: 0.5 }),
      bodyDk: new THREE.MeshStandardMaterial({ color: 0xccb502, metalness: 0.12, roughness: 0.6 }),
      frame: new THREE.MeshStandardMaterial({ color: 0x1e1e1e, metalness: 0.5, roughness: 0.7 }),
      fmid: new THREE.MeshStandardMaterial({ color: 0x3a3a3a, metalness: 0.35, roughness: 0.65 }),
      // roof equipment housings: lighter weathered grey so they read against the sky
      roofGear: new THREE.MeshStandardMaterial({ color: 0x8a8a84, metalness: 0.1, roughness: 0.8 }),
      grille: new THREE.MeshStandardMaterial({ color: 0x141414, metalness: 0.3, roughness: 0.8 }),
      pipe: new THREE.MeshStandardMaterial({ color: 0x9a9a9a, metalness: 0.7, roughness: 0.3 }),
      win: new THREE.MeshStandardMaterial({ color: 0x3a5c74, emissive: 0x101e28, metalness: 0.9, roughness: 0.1 }),
      skirt: new THREE.MeshStandardMaterial({ color: 0x121212, roughness: 0.95 }),
      rail: new THREE.MeshStandardMaterial({ color: 0xddcc00, metalness: 0.2, roughness: 0.45 }),
      hl: new THREE.MeshStandardMaterial({ color: 0xffffee, emissive: 0xffff88, emissiveIntensity: 3 }),
      beacon: new THREE.MeshStandardMaterial({ color: 0xffaa00, emissive: 0xffaa00, emissiveIntensity: 1, transparent: true, opacity: 0.9 }),
      red: new THREE.MeshStandardMaterial({ color: 0xcc1111 }),
      white: new THREE.MeshStandardMaterial({ color: 0xe8e8e8 }),
      redPipe: new THREE.MeshStandardMaterial({ color: 0xbb2222, metalness: 0.4, roughness: 0.5 }),
      orange: new THREE.MeshStandardMaterial({ color: 0xdd6600, metalness: 0.15, roughness: 0.5 }),
      redLt: new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, emissiveIntensity: 0.8 }),
      wheel: new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.85, roughness: 0.3 }),
      lens: new THREE.MeshStandardMaterial({ color: 0x44aa66, emissive: 0x22aa44, emissiveIntensity: 0.3 }),
      // Grinding stones: safety-orange motor housings (so they read from far
      // away), grey abrasive wheel, polished steel face
      motor: new THREE.MeshStandardMaterial({ color: 0xe0620e, metalness: 0.3, roughness: 0.45 }),
      stone: new THREE.MeshStandardMaterial({ color: 0x6e655c, metalness: 0.1, roughness: 0.95 }),
      // Car numbers: one texture for all cars (each plate uses its own row).
      // Slightly self-lit so the number boards read at night.
      label: new THREE.MeshStandardMaterial({ map: labelTex, emissiveMap: labelTex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.6 }),
    };

  }

  /** Make its ~4,000 pieces and merge them (in steps: see core/slices.ts) */
  *build(): Steps {
    // Built back to front: the order (and so the index in `cars`) matters to
    // setUpgrades and the car numbers
    const cars: [(z: number) => void, number][] = [
      [this.buildRearCab, -42], [this.buildWater, -26], [this.buildGrind, -12], [this.buildGrind, 0],
      [this.buildGrind, 12], [this.buildGrind, 24], [this.buildWater, 38], [this.buildGen, 52], [this.buildLead, 67],
    ];
    for (const [i, [make, z]] of cars.entries()) {
      make.call(this, z);
      yield 0.05 * (i + 1);
    }
    this.buildUpgradeParts();

    // Now merge all of it. The cars, the stone carriages and the stones each
    // move on their own; every piece inside them stays put.
    // Without this the consist alone was ~4,000 draw calls; now it is 5.
    const vertexMaterial = createVertexPbrMaterial();
    addPaint(vertexMaterial);
    const m = this.m;
    this.merged = new MovingParts(this.group,
      [...this.cars.map((c) => c.group), ...this.grindModules, ...this.stoneSets.map((s) => s.group)], {
        // ~20 plain paint/metal materials → one draw call
        vertexMaterial,
        // headlights and beacons change brightness every frame: keep their materials
        animated: new Set<THREE.Material>([m.hl, m.beacon]),
        extra: { name: 'aPaint', value: (from) => (from === m.body || from === m.bodyDk ? PAINT.body : this.stoneColours.has(from) ? PAINT.clean : PAINT.parts) },
      }, true);
    yield* part(this.merged.build(), 0.5, 1);
  }

  /** The stones' materials: copies of the train's, so they can be told apart when merging */
  private readonly stoneColours = new Set<THREE.Material>();
  private readonly stoneCopies = new Map<THREE.Material, THREE.Material>();
  private cleanCopy(m: THREE.Material): THREE.Material {
    let copy = this.stoneCopies.get(m);
    if (!copy) { copy = m.clone(); this.stoneCopies.set(m, copy); this.stoneColours.add(copy); }
    return copy;
  }

  setGrinding(a: boolean) { this._grinding = a; }

  /**
   * Where the stones are aimed (game angle, degrees: ±40) and whether each
   * rail's stones are lifted (pressure at zero).
   */
  setStones(angleL: number, angleR: number, liftedL: boolean, liftedR: boolean): void {
    this.stoneAngle.left = angleL; this.stoneAngle.right = angleR;
    this.stoneLift.left = liftedL ? 1 : 0; this.stoneLift.right = liftedR ? 1 : 0;
  }

  /** A quick lift-and-drop (crossing into the next section while grinding) */
  hopStones(): void { this.hop = 0.35; }

  /** Repaint the consist (career → paint schemes) */
  setLivery(bodyHex: string, trim: number): void {
    const body = this.m.body as THREE.MeshStandardMaterial, dark = this.m.bodyDk as THREE.MeshStandardMaterial;
    body.color.set(bodyHex);
    dark.color.setHex(trim);
    this.merged.repaint(body);
    this.merged.repaint(dark);
  }

  /**
   * Show the bought upgrades on the consist:
   *   cooling     - radiator units on the water cars' tank tops (one per level)
   *   compound    - orange "hard-cut" stripes along the grinding cars
   *   wideStones  - hazard-striped plates along the stone carriages
   */
  setUpgrades(levels: { cooling: number; compound: number; wideStones: number }): void {
    for (const id of ['cooling', 'compound', 'wideStones'] as const) {
      for (let level = 0; level < 3; level++) this.merged.show(id + level, level < (levels[id] ?? 0));
    }
  }

  /** The parts for every level of every upgrade. They start hidden: setUpgrades shows them */
  private buildUpgradeParts(): void {
    const make = (car: THREE.Group, name: string, fill: (g: THREE.Group) => void) => {
      const g = new THREE.Group();
      fill(g);
      for (const piece of g.children) piece.userData.optional = name; // (see MovingParts.show)
      car.add(g);
    };
    const water = [this.cars[1].group, this.cars[6].group];
    const grind = [2, 3, 4, 5].map((i) => this.cars[i].group);
    for (let level = 0; level < 3; level++) {
      const z = -3 + level * 3;
      for (const car of water) {
        make(car, `cooling${level}`, (g) => {
          // sits on the catwalk along the top of the tank
          this.B(g, 1.3, 0.32, 1.1, this.m.roofGear, 0, 4.11, z);
          this.C(g, 0.38, 0.38, 0.06, 14, this.m.frame, 0, 4.29, z);
          this.C(g, 0.06, 0.06, 0.08, 8, this.m.pipe, 0, 4.34, z);
        });
      }

      for (const car of grind) {
        make(car, `compound${level}`, (g) => {
          for (const s of [-1, 1]) this.B(g, 0.03, 0.07, 10, this.m.orange, s * 1.515, 1.75 - level * 0.12, 0);
        });
      }

      // Hazard plates hang just under the deck edge, above the stones (so
      // they don't hide them)
      for (const car of grind) {
        make(car, `wideStones${level}`, (g) => {
          for (const s of [-1, 1]) for (let k = 0; k < 4; k++) {
            this.B(g, 0.04, 0.16, 0.5, (k + level) % 2 ? this.m.frame : this.m.orange, s * 1.5, 0.86, -3.6 + level * 0.6 + k * 2.2);
          }
        });
      }
    }
  }

  /**
   * @param darkness - 0 (day) .. 1 (night): beacons flash brighter in the dark
   */
  update(dt: number, darkness = 0) {
    // Rotating-beacon look: a sharp bright flash, then dim, twice a second or so.
    // (All beacons share one material, so setting it once updates them all.)
    this.beaconPhase += dt * 4.5;
    const flash = Math.pow(Math.abs(Math.sin(this.beaconPhase)), 6);
    const beaconMat = this.m.beacon as THREE.MeshStandardMaterial;
    beaconMat.emissiveIntensity = 0.4 + flash * (2.5 + darkness * 4);
    // Headlight lenses glow harder at night (bloom turns them into halos)
    (this.m.hl as THREE.MeshStandardMaterial).emissiveIntensity = 2 + darkness * 4;
    this.hop = Math.max(0, this.hop - dt);
    const hopUp = this.hop > 0 ? Math.sin((this.hop / 0.35) * Math.PI) * 0.12 : 0;
    const drop = this._grinding ? GRIND_DROP - hopUp : 0;
    for (let i = 0; i < this.grindModules.length; i++)
      this.grindModules[i].position.y += (this.grindModuleRestY[i] - drop - this.grindModules[i].position.y) * Math.min(1, 6 * dt);
    // Stones: tilt to the set angle (a little less than the game's ±40°, so
    // they stay over the rail) and lift clear when their pressure is off
    const k = Math.min(1, dt * 8);
    for (const s of this.stoneSets) {
      const rail = s.side < 0 ? 'left' : 'right';
      const tilt = THREE.MathUtils.degToRad(this.stoneAngle[rail] * 0.6) * (s.side < 0 ? 1 : -1);
      s.group.rotation.z += (tilt - s.group.rotation.z) * k;
      const y = s.restY - drop + this.stoneLift[rail] * 0.12;
      s.group.position.y += (y - s.group.position.y) * k;
    }
  }

  // ---- Primitives (each makes one small mesh; reg() merges them later) ----
  /** Box: size w × h × d, centred at x, y, z */
  private B(g: THREE.Object3D, w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.castShadow = true; g.add(o); return o;
  }
  /** Cylinder: top/bottom radius, height h (along y before rotating), s sides */
  private C(g: THREE.Object3D, rt: number, rb: number, h: number, s: number, m: THREE.Material, x: number, y: number, z: number, rx = 0, rz = 0) {
    const o = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, s), m); o.position.set(x, y, z); o.rotation.x = rx; o.rotation.z = rz; o.castShadow = true; g.add(o); return o;
  }
  private S(g: THREE.Object3D, r: number, s: number, m: THREE.Material, x: number, y: number, z: number) {
    const o = new THREE.Mesh(new THREE.SphereGeometry(r, s, s), m); o.position.set(x, y, z); g.add(o); return o;
  }
  /** Cylinder lying along the car (z axis) */
  private CZ(g: THREE.Object3D, r: number, len: number, s: number, m: THREE.Material, x: number, y: number, z: number) {
    return this.C(g, r, r, len, s, m, x, y, z, Math.PI / 2, 0);
  }

  // ---- Reusable assemblies ----

  /**
   * Underframe: the steel deck everything stands on, with a trim strip along
   * the edge, buffer beams at the ends and corner steps.
   */
  private deck(g: THREE.Group, len: number) {
    // main frame and side sills
    this.B(g, 3.1, 0.22, len, this.m.frame, 0, DECK_Y - 0.11, 0);
    for (const s of [-1, 1]) this.B(g, 0.05, 0.1, len - 0.2, this.m.bodyDk, s * 1.56, DECK_Y - 0.08, 0);
    // buffer (end) beams with yellow/black hazard stripes
    for (const e of [-1, 1]) {
      this.B(g, 3.0, 0.3, 0.12, this.m.frame, 0, DECK_Y - 0.2, e * (len / 2 - 0.06));
      for (let i = 0; i < 5; i++) {
        const st = this.B(g, 0.22, 0.07, 0.02, this.m.rail, -1.0 + i * 0.5, DECK_Y - 0.2, e * (len / 2 + 0.01));
        st.rotation.z = 0.6;
      }
    }
    // corner steps (two treads hanging under the deck) + grab irons
    for (const e of [-1, 1]) for (const s of [-1, 1]) {
      const z = e * (len / 2 - 0.35);
      for (const y of [DECK_Y - 0.45, DECK_Y - 0.8]) this.B(g, 0.4, 0.03, 0.3, this.m.fmid, s * 1.38, y, z);
      for (const dz of [-0.16, 0.16]) this.B(g, 0.03, 0.75, 0.03, this.m.fmid, s * 1.58, DECK_Y - 0.5, z + dz);
      this.C(g, 0.015, 0.015, 0.7, 4, this.m.rail, s * 1.6, DECK_Y + 0.5, e * (len / 2 - 0.15));
    }
  }

  /** One truck (bogie): two wheelsets, side frames, bolster, springs, brakes */
  private truck(g: THREE.Group, tz: number, halfBase = 0.9) {
    const wG = new THREE.CylinderGeometry(0.45, 0.45, 0.14, 18);
    for (const s of [-1, 1]) {
      // side frame outside the wheels
      this.B(g, 0.12, 0.3, halfBase * 2 + 0.7, this.m.frame, s * 0.98, 0.52, tz);
      // coil springs in the middle of the side frame
      for (const dz of [-0.18, 0.18]) this.C(g, 0.08, 0.08, 0.22, 8, this.m.pipe, s * 0.98, 0.76, tz + dz);
      for (const wz of [-halfBase, halfBase]) {
        // axle box
        this.B(g, 0.2, 0.22, 0.26, this.m.fmid, s * 0.98, 0.46, tz + wz);
        // wheel: a cylinder turned so its flat face points sideways
        const w = new THREE.Mesh(wG, this.m.wheel); w.rotation.z = Math.PI / 2;
        w.position.set(s * WG, 0.45, tz + wz); w.castShadow = true; g.add(w);
        this.C(g, 0.2, 0.2, 0.02, 12, this.m.pipe, s * (WG + 0.075), 0.45, tz + wz, 0, Math.PI / 2);
        // brake shoe
        this.B(g, 0.08, 0.3, 0.1, this.m.fmid, s * WG, 0.45, tz + wz + (wz > 0 ? 0.5 : -0.5));
      }
    }
    for (const wz of [-halfBase, halfBase]) this.C(g, 0.06, 0.06, 1.7, 8, this.m.frame, 0, 0.45, tz + wz, 0, Math.PI / 2);
    // bolster: the beam the car body sits on
    this.B(g, 2.1, 0.22, 0.5, this.m.fmid, 0, 0.82, tz);
    this.B(g, 0.6, 0.18, 0.6, this.m.frame, 0, DECK_Y - 0.3, tz);
  }

  private coupler(g: THREE.Group, z: number, d: number) {
    const y = DECK_Y - 0.32;
    this.B(g, 0.5, 0.3, 0.5, this.m.frame, 0, y, z);
    this.B(g, 0.25, 0.2, 0.4, this.m.fmid, 0, y, z + d * 0.2);
    this.B(g, 0.35, 0.25, 0.2, this.m.fmid, 0, y, z + d * 0.5);
    // glad hand air hoses
    this.C(g, 0.03, 0.02, 0.3, 6, this.m.frame, -0.35, y - 0.15, z + d * 0.4, 0.5, 0);
    this.C(g, 0.03, 0.02, 0.3, 6, this.m.frame, 0.35, y - 0.15, z + d * 0.4, 0.5, 0);
  }

  /** Ladder up the side of a car, from the deck to height `top` */
  private ladder(g: THREE.Group, x: number, z: number, top: number) {
    const h = top - DECK_Y;
    for (const dz of [-0.17, 0.17]) this.C(g, 0.018, 0.018, h, 4, this.m.rail, x, DECK_Y + h / 2, z + dz);
    for (let y = DECK_Y + 0.3; y < top - 0.05; y += 0.3) this.CZ(g, 0.014, 0.34, 4, this.m.rail, x, y, z);
  }

  /** Handrail along a walkway: a top rail on posts standing on `base`, from z0 to z1 */
  private handrail(g: THREE.Group, x: number, z0: number, z1: number, top = DECK_Y + 1.0, base = DECK_Y) {
    const len = z1 - z0;
    this.CZ(g, 0.02, len, 6, this.m.rail, x, top, (z0 + z1) / 2);
    if (top - base > 0.6) this.CZ(g, 0.015, len, 4, this.m.rail, x, top - 0.45, (z0 + z1) / 2);
    const n = Math.max(1, Math.round(len / 1.6));
    for (let i = 0; i <= n; i++) this.B(g, 0.03, top - base, 0.03, this.m.rail, x, (top + base) / 2, z0 + (len / n) * i);
  }

  /** Vertical grab irons on a wall (x = wall surface) */
  private grabIrons(g: THREE.Group, x: number, zs: number[], y = DECK_Y + 0.9) {
    for (const z of zs) this.C(g, 0.015, 0.015, 0.6, 4, this.m.rail, x, y, z);
  }

  /**
   * Panel seams on both side walls: thin dark joints every `n`th of the
   * length, and one horizontal joint. Tiny, but they break up the big flat
   * paint areas so the cars stop looking like one block.
   */
  private seams(g: THREE.Group, x: number, z0: number, z1: number, y0: number, y1: number, n: number) {
    const sp = (z1 - z0) / n;
    for (const s of [-1, 1]) {
      for (let i = 1; i < n; i++) this.B(g, 0.02, y1 - y0, 0.035, this.m.fmid, s * x, (y0 + y1) / 2, z0 + sp * i);
      this.B(g, 0.02, 0.03, z1 - z0, this.m.fmid, s * x, y0 + (y1 - y0) * 0.62, (z0 + z1) / 2);
    }
  }

  /** Louvred grille panel on both sides: dark backing + horizontal slats */
  private louvres(g: THREE.Group, x: number, z: number, y: number, w: number, h: number) {
    for (const s of [-1, 1]) {
      this.B(g, 0.02, h, w, this.m.grille, s * x, y, z);
      for (let yy = y - h / 2 + 0.08; yy < y + h / 2 - 0.04; yy += 0.11) {
        const slat = this.B(g, 0.05, 0.03, w - 0.06, this.m.fmid, s * (x + 0.02), yy, z);
        slat.rotation.x = 0; slat.rotation.z = s * 0.5;
      }
    }
  }

  /** Red/white chevron stripes across an end face (the classic MOW warning end) */
  private endStripes(g: THREE.Group, z: number, y: number, h: number) {
    for (let i = 0; i < 6; i++) this.B(g, 0.45, h, 0.025, i % 2 === 0 ? this.m.red : this.m.white, -1.25 + i * 0.5, y, z);
  }

  private beacon(g: THREE.Group, x: number, y: number, z: number) {
    this.C(g, 0.08, 0.1, 0.06, 12, this.m.frame, x, y - 0.03, z);
    this.S(g, 0.11, 12, this.m.beacon, x, y + 0.06, z);
  }

  /** Air horns: a little cluster of trumpets on a stand */
  private horns(g: THREE.Group, x: number, y: number, z: number, dir: number) {
    this.B(g, 0.08, 0.15, 0.08, this.m.fmid, x, y + 0.07, z);
    for (const [dx, l] of [[-0.12, 0.42], [0, 0.32], [0.12, 0.5]]) {
      this.C(g, 0.06, 0.025, l, 10, this.m.pipe, x + dx, y + 0.18, z + dir * l / 2, Math.PI / 2 * dir, 0);
    }
  }

  /** Car number plate on both sides (uses this car's row of the label texture) */
  private sidePlates(g: THREE.Group, x: number, y: number, z: number, w = 1.1) {
    for (const s of [-1, 1]) {
      const p = this.label(g, w, w / 8, x * s + s * 0.012, y, z);
      p.rotation.y = s * Math.PI / 2;
    }
  }

  /** A flat plate showing this car's number (lit number board) */
  private label(g: THREE.Group, w: number, h: number, x: number, y: number, z: number) {
    const geo = new THREE.PlaneGeometry(w, h);
    // point the UVs at this car's row of the label texture
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const v0 = 1 - (this.carIndex + 1) / LABEL_ROWS, v1 = 1 - this.carIndex / LABEL_ROWS;
    for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) > 0.5 ? v1 : v0);
    const o = new THREE.Mesh(geo, this.m.label); o.position.set(x, y, z); g.add(o); return o;
  }

  private exhaust(g: THREE.Group, x: number, y: number, z: number, h: number) {
    const pts = [new THREE.Vector2(0.16, 0), new THREE.Vector2(0.12, h * 0.2), new THREE.Vector2(0.11, h * 0.6), new THREE.Vector2(0.13, h * 0.85), new THREE.Vector2(0.18, h)];
    const m = new THREE.Mesh(new THREE.LatheGeometry(pts, 12), this.m.fmid); m.position.set(x, y, z); m.castShadow = true; g.add(m);
    this.C(g, 0.15, 0.15, 0.02, 10, this.m.skirt, x, y + h - 0.005, z); // sooty opening
  }

  /** Round radiator fan in a grille on a roof */
  private fan(g: THREE.Group, x: number, y: number, z: number, r: number) {
    this.C(g, r + 0.05, r + 0.05, 0.06, 18, this.m.fmid, x, y, z);
    this.C(g, r, r, 0.07, 18, this.m.grille, x, y + 0.01, z);
    for (const a of [0, Math.PI / 3, (2 * Math.PI) / 3]) { const bl = this.B(g, r * 1.9, 0.02, 0.07, this.m.fmid, x, y + 0.05, z); bl.rotation.y = a; }
    this.C(g, 0.08, 0.08, 0.08, 8, this.m.frame, x, y + 0.05, z);
  }

  /** Small sealed lamp (headlight / work light) with a black housing */
  private lamp(g: THREE.Group, x: number, y: number, z: number, dir: number, w = 0.26, h = 0.2) {
    this.B(g, w + 0.08, h + 0.08, 0.12, this.m.frame, x, y, z);
    this.B(g, w, h, 0.03, this.m.hl, x, y, z + dir * 0.06);
  }

  /**
   * A driving cab at one end of a car. dir = +1: windscreen faces forward
   * (+z); dir = -1: faces backward. Occupies |z| from 4.4 to 7.6.
   */
  private cab(g: THREE.Group, dir: 1 | -1) {
    const face = dir * 7.6;
    const top = 3.95;
    // the cab box and an overhanging roof cap in the trim colour
    this.B(g, 3.0, top - DECK_Y, 3.2, this.m.body, 0, (top + DECK_Y) / 2, dir * 6.0);
    this.B(g, 3.12, 0.12, 3.34, this.m.bodyDk, 0, top + 0.04, dir * 6.0);
    // windscreen: two raked panes in a black surround, with a centre post
    this.B(g, 2.8, 1.0, 0.04, this.m.frame, 0, 3.2, face + dir * 0.02);
    for (const x of [-0.68, 0.68]) {
      const w = this.B(g, 1.22, 0.82, 0.04, this.m.win, x, 3.2, face + dir * 0.05);
      w.rotation.x = -dir * 0.16; // tops lean back toward the cab
      this.B(g, 0.5, 0.02, 0.02, this.m.frame, x - 0.1, 2.86, face + dir * 0.08); // wiper
    }
    // sun visor over the windscreen
    this.B(g, 2.8, 0.05, 0.3, this.m.frame, 0, 3.7, face + dir * 0.14);
    // side windows: a big sliding window and a small one, both sides
    for (const s of [-1, 1]) {
      this.B(g, 0.04, 0.75, 1.1, this.m.frame, s * 1.505, 3.15, dir * 6.6);
      this.B(g, 0.04, 0.65, 1.0, this.m.win, s * 1.52, 3.15, dir * 6.6);
      this.B(g, 0.04, 0.6, 0.7, this.m.win, s * 1.52, 3.15, dir * 5.2);
      // cab door below/behind the windows
      this.B(g, 0.025, 1.9, 0.75, this.m.bodyDk, s * 1.51, DECK_Y + 1.0, dir * 4.9);
      this.B(g, 0.03, 0.12, 0.03, this.m.pipe, s * 1.53, DECK_Y + 1.0, dir * 4.65);
    }
    // end face: lit number boards up top, twin headlights, red markers, chevrons
    for (const x of [-1.05, 1.05]) this.label(g, 0.7, 0.18, x, 3.82, face + dir * 0.17).rotation.y = dir > 0 ? 0 : Math.PI;
    for (const x of [-0.5, 0.5]) this.lamp(g, x, 2.42, face + dir * 0.06, dir);
    for (const x of [-1.22, 1.22]) {
      this.B(g, 0.2, 0.2, 0.1, this.m.frame, x, 2.42, face + dir * 0.05);
      this.C(g, 0.07, 0.07, 0.04, 10, this.m.redLt, x, 2.42, face + dir * 0.11, Math.PI / 2, 0);
    }
    this.endStripes(g, face + dir * 0.03, 1.7, 0.9);
    // pilot (snow plough) under the end, with ditch lights on its corners
    const pilot = this.B(g, 3.0, 0.5, 0.25, this.m.frame, 0, 0.62, face + dir * 0.35);
    pilot.rotation.x = dir * 0.35;
    for (const x of [-1.2, 1.2]) this.lamp(g, x, DECK_Y - 0.05, face + dir * 0.12, dir, 0.18, 0.14);
    // roof: horns, beacon, antennas, a little air-con box
    this.horns(g, 0.55, top + 0.1, dir * 6.6, dir);
    this.beacon(g, -0.6, top + 0.2, dir * 6.3);
    this.C(g, 0.012, 0.012, 0.9, 4, this.m.frame, 0.9, top + 0.5, dir * 5.0);
    this.C(g, 0.012, 0.012, 0.6, 4, this.m.frame, -1.0, top + 0.35, dir * 5.2);
    this.B(g, 0.9, 0.22, 0.9, this.m.roofGear, 0, top + 0.2, dir * 5.1);
    this.B(g, 0.7, 0.04, 0.7, this.m.grille, 0, top + 0.32, dir * 5.1);
    // seams around the cab sides
    this.seams(g, 1.505, dir > 0 ? 4.4 : -7.6, dir > 0 ? 7.6 : -4.4, DECK_Y + 0.05, 2.7, 2);
  }

  /** Register a finished car (the constructor merges them all at the end) */
  private reg(g: THREE.Group, off: number, hl: number) {
    this.cars.push({ group: g, offset: off, halfLength: hl });
    this.group.add(g);
    this.carIndex++;
  }

  // ======== CAR BUILDERS ========

  /** Rear cab (back of the consist): cab facing backward + a crew section with windows */
  private buildRearCab(off: number) {
    const g = new THREE.Group(); const hl = 8; const len = 16;
    this.deck(g, len);
    this.cab(g, -1);
    // crew / workshop section, a bit lower than the cab
    const top = 3.7;
    this.B(g, 3.0, top - DECK_Y, 11.6, this.m.body, 0, (top + DECK_Y) / 2, 1.4); // z -4.4 .. 7.2
    this.B(g, 3.06, 0.08, 11.6, this.m.bodyDk, 0, top + 0.02, 1.4);
    this.seams(g, 1.505, -4.4, 7.2, DECK_Y + 0.05, top - 0.1, 6);
    for (const s of [-1, 1]) {
      // a row of crew windows with dark frames
      for (let z = -2.8; z <= 6.2; z += 1.5) {
        this.B(g, 0.03, 0.62, 0.92, this.m.frame, s * 1.5, 2.75, z);
        this.B(g, 0.04, 0.52, 0.8, this.m.win, s * 1.515, 2.75, z);
      }
      // trim stripe under the windows
      this.B(g, 0.03, 0.12, 11.4, this.m.bodyDk, s * 1.51, 2.2, 1.4);
      this.grabIrons(g, s * 1.53, [-4.1, 6.9]);
    }
    this.sidePlates(g, 1.5, 1.75, 1.4);
    // roof: two air-con units, a vent, antenna
    for (const z of [0.5, 4.5]) { this.B(g, 1.0, 0.3, 1.3, this.m.roofGear, 0, top + 0.17, z); this.fan(g, 0, top + 0.34, z, 0.3); }
    this.B(g, 0.5, 0.15, 0.5, this.m.frame, 0.8, top + 0.1, -2.5);
    this.C(g, 0.012, 0.012, 0.8, 4, this.m.frame, -0.9, top + 0.4, 2.5);
    // back door + platform railing at the +z end (coupled to the water car)
    this.B(g, 0.8, 1.9, 0.04, this.m.bodyDk, 0, DECK_Y + 0.95, 7.22);
    for (const x of [-1.4, 1.4]) this.B(g, 0.03, 1.0, 0.03, this.m.rail, x, DECK_Y + 0.5, 7.85);
    this.B(g, 2.8, 0.03, 0.03, this.m.rail, 0, DECK_Y + 1.0, 7.85);
    // under the deck: fuel tank and air reservoirs between the trucks
    this.B(g, 2.3, 0.6, 5.0, this.m.frame, 0, 0.72, 0.5);
    for (const z of [-1.2, 0.5, 2.2]) this.B(g, 2.36, 0.62, 0.08, this.m.fmid, 0, 0.72, z);
    this.CZ(g, 0.14, 2.4, 10, this.m.fmid, 1.3, 0.75, -3.2);
    this.CZ(g, 0.14, 2.4, 10, this.m.fmid, -1.3, 0.75, 4.2);
    this.truck(g, -5.6); this.truck(g, 5.6);
    this.coupler(g, -hl - 0.2, -1); this.coupler(g, hl + 0.2, 1);
    this.reg(g, off, hl);
  }

  /** Water car: a round tank lying on a flat deck */
  private buildWater(off: number) {
    const g = new THREE.Group(); const hl = 7; const len = 14;
    this.deck(g, len);
    const r = 1.3, cy = 2.6, tankLen = 11.6;
    // tank: a cylinder along the car with shallow domed ends
    this.CZ(g, r, tankLen, 28, this.m.body, 0, cy, 0);
    for (const e of [-1, 1]) {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), this.m.body);
      dome.rotation.x = e * Math.PI / 2; dome.scale.set(1, 0.28, 1);
      dome.position.set(0, cy, e * tankLen / 2); dome.castShadow = true; g.add(dome);
    }
    // bands round the tank (trim colour) and saddles holding it on the deck
    for (const z of [-4.2, -1.4, 1.4, 4.2]) this.CZ(g, r + 0.025, 0.14, 28, this.m.bodyDk, 0, cy, z);
    for (const z of [-3.6, 3.6]) this.B(g, 2.5, 0.35, 0.5, this.m.frame, 0, DECK_Y + 0.15, z);
    // catwalk along the top, with low railings, and two fill hatches
    this.B(g, 0.7, 0.04, 10, this.m.fmid, 0, cy + r + 0.03, 0);
    for (const x of [-0.42, 0.42]) this.handrail(g, x, -4.8, 4.8, cy + r + 0.35, cy + r - 0.05);
    for (const z of [-4.6, 4.6]) {
      this.C(g, 0.32, 0.32, 0.12, 14, this.m.fmid, 0, cy + r + 0.08, z);
      this.C(g, 0.12, 0.12, 0.06, 8, this.m.pipe, 0, cy + r + 0.16, z);
    }
    // ladder up the side to the catwalk
    for (const s of [-1, 1]) this.ladder(g, s * 1.4, 5.7 * s, cy + r);
    // side gear: valve manifold, level gauge, drains, number plate
    for (const s of [-1, 1]) {
      this.CZ(g, 0.05, 8, 8, this.m.pipe, s * 1.36, DECK_Y + 0.22, 0);
      for (const z of [-3, -1, 1, 3]) this.C(g, 0.08, 0.08, 0.03, 10, this.m.redPipe, s * 1.4, DECK_Y + 0.3, z, 0, Math.PI / 2);
    }
    this.B(g, 0.06, 1.6, 0.06, this.m.frame, -1.31, cy, 2.6);
    this.C(g, 0.02, 0.02, 1.4, 6, this.m.win, -1.33, cy, 2.6);
    this.sidePlates(g, 1.31, cy - 0.3, -2.7, 1.3);
    // end platforms: hose reels and a fire extinguisher
    for (const e of [-1, 1]) {
      for (const s of [-1, 1]) {
        this.C(g, 0.25, 0.25, 0.14, 16, this.m.red, s * 0.9, DECK_Y + 0.4, e * 6.35, 0, Math.PI / 2);
        this.C(g, 0.07, 0.07, 0.16, 8, this.m.fmid, s * 0.9, DECK_Y + 0.4, e * 6.35, 0, Math.PI / 2);
      }
      this.B(g, 2.9, 0.03, 0.03, this.m.rail, 0, DECK_Y + 0.95, e * 6.9);
      for (const x of [-1.4, 1.4]) this.B(g, 0.03, 0.95, 0.03, this.m.rail, x, DECK_Y + 0.48, e * 6.9);
    }
    this.C(g, 0.05, 0.05, 0.35, 10, this.m.red, 1.3, DECK_Y + 0.2, 6.0);
    // air reservoir under the deck
    this.CZ(g, 0.15, 3, 10, this.m.fmid, 0.6, 0.8, 0);
    this.CZ(g, 0.12, 2, 10, this.m.fmid, -0.6, 0.8, 0.5);
    this.truck(g, -4.9); this.truck(g, 4.9);
    this.coupler(g, -hl - 0.2, -1); this.coupler(g, hl + 0.2, 1);
    this.reg(g, off, hl);
  }

  /**
   * Grinding car: tapered body on a raised deck. Under it, between the trucks,
   * hang two OPEN stone carriages (4 stones a rail each) — the whole point of
   * the train, so they're painted bright and nothing hides them.
   */
  private buildGrind(off: number) {
    const g = new THREE.Group(); const hl = 6; const len = 12;
    this.deck(g, len);

    // BODY: one extruded cross-section with a tapered roof.
    // Vertical sides up to 75% of the height, then sloping in to a narrower roof.
    const bodyH = 2.15, botHW = 1.5, topHW = 1.1, taperStart = 0.75, bodyLen = 11.4;
    const shape = new THREE.Shape();
    shape.moveTo(-botHW, 0);
    shape.lineTo(-botHW, bodyH * taperStart);
    shape.lineTo(-topHW, bodyH);
    shape.lineTo(topHW, bodyH);
    shape.lineTo(botHW, bodyH * taperStart);
    shape.lineTo(botHW, 0);
    shape.lineTo(-botHW, 0);
    const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: bodyLen, bevelEnabled: false }), this.m.body);
    body.position.set(0, DECK_Y, -bodyLen / 2);
    body.castShadow = true;
    g.add(body);
    const roofY = DECK_Y + bodyH;
    const wallTop = DECK_Y + bodyH * taperStart;

    // Side walls: seams, red stripe, stone-access doors, observation ports
    this.seams(g, 1.505, -bodyLen / 2, bodyLen / 2, DECK_Y + 0.05, wallTop - 0.05, 6);
    for (const s of [-1, 1]) {
      this.B(g, 0.03, 0.1, bodyLen - 0.6, this.m.red, s * 1.515, DECK_Y + 1.42, 0);
      for (const z of CARRIAGE_Z) {
        // big hinged door over each carriage (for changing stones)
        this.B(g, 0.025, 1.05, 2.4, this.m.bodyDk, s * 1.51, DECK_Y + 0.68, z);
        for (const dz of [-1.0, 1.0]) this.C(g, 0.02, 0.02, 0.1, 6, this.m.fmid, s * 1.53, DECK_Y + 0.68, z + dz);
        this.B(g, 0.03, 0.14, 0.04, this.m.pipe, s * 1.53, DECK_Y + 0.68, z + 0.95);
      }
      for (const z of [-4.6, 0, 4.6]) this.B(g, 0.04, 0.22, 0.34, this.m.win, s * 1.51, DECK_Y + 1.25, z);
      // orange "DANGER" placards near the ends
      for (const z of [-5.1, 5.1]) this.B(g, 0.03, 0.16, 0.3, this.m.orange, s * 1.515, DECK_Y + 1.0, z);
      this.grabIrons(g, s * 1.53, [-5.5, 5.5]);
      // work lamps under the deck edge, shining down on the stones
      for (const z of CARRIAGE_Z) {
        this.B(g, 0.14, 0.1, 0.22, this.m.frame, s * 1.42, DECK_Y - 0.28, z);
        this.B(g, 0.1, 0.02, 0.16, this.m.hl, s * 1.42, DECK_Y - 0.34, z);
      }
    }
    this.sidePlates(g, 1.5, DECK_Y + 1.15, -2.3, 1.0);

    // Roof: dust collector with a grille, a small exhaust, a vent and a beacon
    // (kept low and toward the front half: the cab view looks over this roof)
    this.B(g, 1.7, 0.38, 2.8, this.m.roofGear, 0, roofY + 0.19, 2.6);
    this.B(g, 1.4, 0.04, 2.4, this.m.grille, 0, roofY + 0.39, 2.6);
    for (const s of [-1, 1]) this.B(g, 0.04, 0.26, 2.6, this.m.grille, s * 0.86, roofY + 0.17, 2.6);
    this.C(g, 0.22, 0.28, 0.4, 10, this.m.fmid, 0.5, roofY + 0.2, -1.2); // dust outlet
    this.exhaust(g, -0.45, roofY, 4.6, 0.45);
    this.B(g, 0.6, 0.12, 0.9, this.m.roofGear, 0, roofY + 0.06, -4.4);
    this.beacon(g, 0, roofY + 0.1, 0.4);

    // Under the deck, fixed to the car: lift cylinders and dust-extraction
    // ducts for each carriage, a speed-sensor wheel, the laser profile box
    for (const zc of CARRIAGE_Z) {
      for (const s of [-1, 1]) for (const dz of [-1.25, 1.25]) this.C(g, 0.07, 0.07, 0.3, 8, this.m.fmid, s * 1.05, DECK_Y - 0.36, zc + dz);
      this.C(g, 0.16, 0.16, 0.35, 10, this.m.frame, 0, DECK_Y - 0.36, zc);
    }
    for (const s of [-1, 1]) {
      this.B(g, 0.22, 0.14, 0.32, this.m.frame, s * 0.5, DECK_Y - 0.4, -hl + 1.0);
      this.B(g, 0.1, 0.04, 0.02, this.m.lens, s * 0.5, DECK_Y - 0.48, -hl + 0.83);
    }
    this.C(g, 0.07, 0.07, 0.03, 12, this.m.fmid, 0.4, 0.2, hl - 0.7, 0, Math.PI / 2);
    this.C(g, 0.015, 0.015, 0.8, 4, this.m.pipe, 0.4, 0.6, hl - 0.7);

    // The two stone carriages. Both drop together when grinding, so they are
    // one group, moved as one.
    const modules = new THREE.Group();
    g.add(modules);
    for (const zc of CARRIAGE_Z) {
      for (const s of [-1, 1]) {
        this.B(modules, 0.12, 0.16, 3.0, this.m.frame, s * 1.15, 0.88, zc);        // side beam
        this.C(modules, 0.035, 0.035, 0.4, 6, this.m.pipe, s * 1.05, 1.0, zc - 1.25); // lift rods
        this.C(modules, 0.035, 0.035, 0.4, 6, this.m.pipe, s * 1.05, 1.0, zc + 1.25);
        // water spray bar along each rail, with nozzles
        this.CZ(modules, 0.025, 2.9, 6, this.m.pipe, s * 0.42, 0.62, zc);
        for (let k = -1; k <= 1; k++) this.C(modules, 0.03, 0.02, 0.08, 6, this.m.fmid, s * 0.42, 0.56, zc + k * 1.0);
        // hydraulic tilt rams between the beam and each stone
        for (const z of STONE_Z) if (Math.sign(z) === Math.sign(zc)) {
          const ram = this.C(modules, 0.03, 0.03, 0.45, 6, this.m.pipe, s * 1.0, 0.72, z, 0, s * 1.1);
          ram.castShadow = false;
        }
      }
      for (const e of [-1, 1]) {
        this.B(modules, 2.42, 0.14, 0.14, this.m.frame, 0, 0.88, zc + e * 1.45); // cross beams
        // short rubber spark curtain across each end of the carriage
        this.B(modules, 2.2, 0.32, 0.03, this.m.skirt, 0, 0.66, zc + e * 1.56);
      }
    }
    modules.traverse((o) => { o.castShadow = false; }); // under the car: shadow never visible
    this.grindModules.push(modules); this.grindModuleRestY.push(0);

    // The stones over each rail: an orange motor on top of a grey abrasive
    // wheel. All 8 of a side are one group pivoting on the rail head, so they
    // can tilt to the angle you set (camera 5 shows it close up).
    for (const s of [-1, 1] as const) {
      const set = new THREE.Group();
      set.position.set(s * STONE_X, STONE_REST_Y, 0);
      g.add(set);
      for (const z of STONE_Z) {
        this.C(set, 0.21, 0.21, 0.08, 14, this.m.stone, 0, 0.05, z);   // abrasive wheel
        this.C(set, 0.17, 0.17, 0.012, 14, this.m.pipe, 0, 0.006, z);  // worn steel-bright face
        this.C(set, 0.15, 0.15, 0.4, 12, this.m.motor, 0, 0.3, z);     // motor
        this.C(set, 0.165, 0.165, 0.03, 12, this.m.frame, 0, 0.2, z);   // cooling ribs
        this.C(set, 0.165, 0.165, 0.03, 12, this.m.frame, 0, 0.36, z);
        this.C(set, 0.17, 0.17, 0.05, 12, this.m.frame, 0, 0.52, z);    // motor cap
        this.B(set, 0.08, 0.12, 0.08, this.m.fmid, s * 0.15, 0.45, z);  // cable box
      }
      // (materials of their own, so they stay clean: see PAINT)
      set.traverse((o) => { o.castShadow = false; const mesh = o as THREE.Mesh; if (mesh.isMesh) mesh.material = this.cleanCopy(mesh.material as THREE.Material); });
      this.stoneSets.push({ group: set, side: s, restY: STONE_REST_Y });
    }

    // End platforms: hand brake wheel, walkway plates, safety chains
    for (const e of [-1, 1]) {
      this.C(g, 0.17, 0.17, 0.03, 14, this.m.fmid, 0.6, DECK_Y + 0.9, e * (bodyLen / 2 + 0.02), Math.PI / 2, 0);
      this.B(g, 1.8, 0.04, 0.5, this.m.fmid, 0, DECK_Y + 0.02, e * (hl + 0.1));
      for (const x of [-1.4, 1.4]) this.B(g, 0.03, 0.9, 0.03, this.m.rail, x, DECK_Y + 0.45, e * 5.85);
    }
    this.truck(g, -4.75, 0.75); this.truck(g, 4.75, 0.75);
    this.coupler(g, -hl - 0.2, -1); this.coupler(g, hl + 0.2, 1);
    this.reg(g, off, hl);
  }

  /** Generator (power) car: boxy, louvred, a big radiator housing on the roof */
  private buildGen(off: number) {
    const g = new THREE.Group(); const hl = 7; const len = 14;
    this.deck(g, len);
    const top = 3.65;
    this.B(g, 3.0, top - DECK_Y, 12.8, this.m.body, 0, (top + DECK_Y) / 2, 0);
    this.B(g, 3.06, 0.08, 12.8, this.m.bodyDk, 0, top + 0.02, 0);
    this.seams(g, 1.505, -6.4, 6.4, DECK_Y + 0.05, top - 0.1, 8);
    // louvred cooling-air intakes along both sides
    for (const z of [-4.2, -1.4, 1.4]) this.louvres(g, 1.505, z, 2.65, 2.2, 1.2);
    for (const s of [-1, 1]) {
      // access doors with handles
      for (const z of [3.6, 5.3]) {
        this.B(g, 0.025, 1.8, 1.4, this.m.bodyDk, s * 1.51, DECK_Y + 1.05, z);
        this.B(g, 0.03, 0.2, 0.03, this.m.pipe, s * 1.53, DECK_Y + 1.05, z + 0.55);
      }
      this.B(g, 0.03, 0.12, 12.4, this.m.bodyDk, s * 1.51, DECK_Y + 0.35, 0);
      this.grabIrons(g, s * 1.53, [-6.2, 6.2]);
    }
    this.sidePlates(g, 1.5, DECK_Y + 0.65, -2.8, 1.2);
    // roof: raised radiator housing with two big fans, twin exhausts, beacon
    this.B(g, 2.7, 0.45, 4.6, this.m.bodyDk, 0, top + 0.25, -3.0);
    this.fan(g, 0, top + 0.5, -4.1, 0.55); this.fan(g, 0, top + 0.5, -1.9, 0.55);
    for (const s of [-1, 1]) this.B(g, 0.03, 0.35, 4.2, this.m.grille, s * 1.36, top + 0.25, -3.0);
    this.exhaust(g, -0.4, top, 2.3, 0.6); this.exhaust(g, 0.4, top, 2.3, 0.6);
    this.B(g, 1.4, 0.18, 1.2, this.m.roofGear, 0, top + 0.1, 4.4); // silencer box
    this.beacon(g, 0, top + 0.1, 5.8);
    this.C(g, 0.012, 0.012, 0.8, 4, this.m.frame, 1.0, top + 0.4, 0.5);
    // under the deck: big fuel tank, battery boxes
    this.B(g, 2.4, 0.65, 5.0, this.m.frame, 0, 0.7, 0);
    for (const z of [-1.6, 0, 1.6]) this.B(g, 2.46, 0.67, 0.08, this.m.fmid, 0, 0.7, z);
    for (const s of [-1, 1]) this.B(g, 0.3, 0.4, 1.2, this.m.fmid, s * 1.25, 0.85, 3.2);
    // end railings
    for (const e of [-1, 1]) {
      this.B(g, 2.9, 0.03, 0.03, this.m.rail, 0, DECK_Y + 0.95, e * 6.9);
      for (const x of [-1.4, 1.4]) this.B(g, 0.03, 0.95, 0.03, this.m.rail, x, DECK_Y + 0.48, e * 6.9);
    }
    this.truck(g, -4.9); this.truck(g, 4.9);
    this.coupler(g, -hl - 0.2, -1); this.coupler(g, hl + 0.2, 1);
    this.reg(g, off, hl);
  }

  /**
   * Lead power car (front of the consist): cab up front with the raked
   * windscreen, then a narrower engine hood with walkways and handrails.
   */
  private buildLead(off: number) {
    const g = new THREE.Group(); const hl = 8; const len = 16;
    this.deck(g, len);
    this.cab(g, 1);
    // engine hood: narrower than the cab, so you see walkways either side
    const top = 3.45, hw = 1.15, z0 = -7.5, z1 = 4.4;
    this.B(g, hw * 2, top - DECK_Y, z1 - z0, this.m.body, 0, (top + DECK_Y) / 2, (z0 + z1) / 2);
    this.B(g, hw * 2 + 0.06, 0.06, z1 - z0, this.m.bodyDk, 0, top + 0.02, (z0 + z1) / 2);
    this.seams(g, hw + 0.005, z0, z1, DECK_Y + 0.05, top - 0.05, 8);
    for (const s of [-1, 1]) {
      // walkway tread plate and handrail along it
      this.B(g, 0.38, 0.03, z1 - z0, this.m.fmid, s * 1.36, DECK_Y + 0.015, (z0 + z1) / 2);
      this.handrail(g, s * 1.52, z0 + 0.1, z1 - 0.1);
      // hood doors with latches
      for (let z = z0 + 1.2; z < z1 - 0.5; z += 1.5) this.B(g, 0.03, 0.14, 0.03, this.m.pipe, s * (hw + 0.02), DECK_Y + 1.1, z);
    }
    // radiator section at the back of the hood: louvres + big roof fans
    this.louvres(g, hw + 0.005, -5.6, 2.55, 3.2, 1.3);
    this.B(g, hw * 2, 0.25, 3.8, this.m.bodyDk, 0, top + 0.12, -5.5);
    this.fan(g, 0, top + 0.27, -6.4, 0.5); this.fan(g, 0, top + 0.27, -4.6, 0.5);
    // exhaust stacks and the dynamic-brake blister nearer the cab
    this.exhaust(g, 0, top, -1.6, 0.55); this.exhaust(g, 0, top, -0.6, 0.55);
    this.B(g, 1.8, 0.22, 1.8, this.m.roofGear, 0, top + 0.11, 2.2);
    this.B(g, 1.5, 0.03, 1.5, this.m.grille, 0, top + 0.23, 2.2);
    this.label(g, 1.1, 1.1 / 8, hw + 0.012, 2.3, 0.4).rotation.y = Math.PI / 2;
    this.label(g, 1.1, 1.1 / 8, -hw - 0.012, 2.3, 0.4).rotation.y = -Math.PI / 2;
    // rear platform railing
    this.B(g, 2.9, 0.03, 0.03, this.m.rail, 0, DECK_Y + 0.95, -7.85);
    // under the deck: fuel tank between the trucks
    this.B(g, 2.4, 0.7, 6.0, this.m.frame, 0, 0.7, 0);
    for (const z of [-2, 0, 2]) this.B(g, 2.46, 0.72, 0.08, this.m.fmid, 0, 0.7, z);
    this.C(g, 0.07, 0.07, 0.04, 8, this.m.pipe, 1.21, 0.85, 1.0, 0, Math.PI / 2); // filler cap
    this.truck(g, -5.6); this.truck(g, 5.6);
    this.coupler(g, -hl - 0.2, -1); this.coupler(g, hl + 0.2, 1);
    this.reg(g, off, hl);
  }
}
