/**
 * SparkSystem - Grinding sparks from every grindstone at once.
 *
 * The consist has 4 grinding cars × 16 stones (8 over each rail). Sparks
 * spray from all of them, mostly out to the side of each rail and trailing
 * backward, with the odd bigger "fountain" pop — the signature river of fire.
 *
 * Drawn twice from ONE shared buffer (no extra uploads):
 *   - `streaks`: each spark is a short line, bright hot head → dim tail
 *   - `heads`:   a soft glowing dot on each bright head, so the sparks read
 *                as more than 1-pixel lines (bloom turns them into halos)
 * The first CONTACT_SLOTS entries are not flying sparks but the white-hot
 * contact patches where each stone meets the rail (see setContactGlow).
 */

import * as THREE from 'three';

/** Most sparks that can fly at once (the buffers are this big) */
const MAX_SPARKS = 1600;
/** Reserved slots at the start of the buffers for the stone contact glows */
export const CONTACT_SLOTS = 64;
const GRAVITY = -9.8;
const SPARK_LIFETIME = 1.1;
/** Sparks per second from the whole consist at intensity 1 (~50% pressure) */
const SPARK_RATE = 1100;
/** Fountain pops per second (a stone throws a big spray now and then) */
const POP_RATE = 5;
/** Streak length: the tail trails this many seconds of travel behind the head */
const TRAIL_SECONDS = 0.06;
/** New sparks are brighter than white so the bloom pass makes them glow */
const HEAT_GLOW = 2.6;
/** Sparks land on the ballast this far below the rail top they came from */
const FLOOR_BELOW_RAIL = 0.28;

interface Spark {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  alive: boolean;
  /** Height of the ballast under this spark (world y) */
  floor: number;
}

export interface EmitPoint {
  position: THREE.Vector3;
  forward: THREE.Vector3;
  right: THREE.Vector3;
  /** Which rail: -1 left, +1 right (sparks fly mostly outward), 0 = either way */
  side?: number;
}

// Glowing dots for the spark heads. Point size grows with the colour's
// brightness, so dim tails and cooled sparks shrink away to nothing.
const headVertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform float uScale;   // render pixels per metre at distance 1
  uniform float uSize;    // dot size (m) of a spark at brightness 1
  varying vec3 vColor;
  void main() {
    vColor = color;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
    float bright = max(color.r, max(color.g, color.b));
    float px = uSize * bright * uScale / max(0.5, -mv.z);
    gl_PointSize = bright < 0.45 ? 0.0 : clamp(px, 1.0, 7.0);
  }
`;
const headFragment = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>
  varying vec3 vColor;
  void main() {
    #include <logdepthbuf_fragment>
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.05, d);
    if (a < 0.02) discard;
    gl_FragColor = vec4(vColor * a * 0.55, 1.0); // additive
  }
`;

export class SparkSystem {
  /**
   * Sparks are drawn as short line streaks (head → tail along the direction
   * of travel), 2 vertices each: a bright hot head and a dim fading tail.
   */
  readonly streaks: THREE.LineSegments;
  /** Glow dots on the spark heads and contact patches (same buffers) */
  readonly heads: THREE.Points;
  private sparks: Spark[] = [];
  private positions: Float32Array;
  private colors: Float32Array;
  private geometry: THREE.BufferGeometry;
  private headUniforms = { uScale: { value: 470 }, uSize: { value: 0.035 } };

  /** How brightly the sparks would light their surroundings (see GrindEffects) */
  readonly sparkLight = { position: new THREE.Vector3(), intensity: 0 };

  /** Multiple emit points along the grinding section */
  private emitPoints: EmitPoint[] = [];
  private emitting = false;
  private intensity = 1;
  /** 0..1 stone heat (see setEmitPoints) */
  private heat = 0;
  /** Sparks owed but not emitted yet (emission is per second, not per frame) */
  private emitDebt = 0;
  private popDebt = 0;
  /** Round-robin position in emitPoints */
  private nextPoint = 0;
  /** Indices of dead sparks, ready to reuse (no searching through all of them) */
  private freeIdx: number[] = [];
  private aliveCount = 0;
  /** Sparks in use for this quality level (≤ MAX_SPARKS) */
  private limit = MAX_SPARKS;
  /** The buffers already show no sparks: nothing to update or upload */
  private idle = true;
  /** Contact glows currently written into the reserved slots */
  private contactCount = 0;

  constructor() {
    // 2 vertices (head + tail) per spark
    this.positions = new Float32Array(MAX_SPARKS * 6);
    this.colors = new Float32Array(MAX_SPARKS * 6);

    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        position: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        age: 0,
        maxAge: SPARK_LIFETIME,
        alive: false,
        floor: -100,
      });
      // Hide all initially (park both ends far below the ground)
      this.positions[i * 6 + 1] = -1000;
      this.positions[i * 6 + 4] = -1000;
    }
    this.rebuildFreeList();

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));

    const material = new THREE.LineBasicMaterial({
      vertexColors: true,
      blending: THREE.AdditiveBlending, // overlapping sparks add up to white-hot
      transparent: true,
      depthWrite: false,
    });
    this.streaks = new THREE.LineSegments(this.geometry, material);
    this.streaks.frustumCulled = false;

    this.heads = new THREE.Points(this.geometry, new THREE.ShaderMaterial({
      uniforms: this.headUniforms,
      vertexShader: headVertex,
      fragmentShader: headFragment,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    this.heads.frustumCulled = false;
    this.heads.renderOrder = 6;
  }

  /** Spark slots handed out: everything after the contact slots, up to `limit` */
  private rebuildFreeList(): void {
    this.freeIdx.length = 0;
    for (let i = this.limit - 1; i >= CONTACT_SLOTS; i--) this.freeIdx.push(i); // pop() hands out low numbers first
  }

  /**
   * Graphics quality: 0.25 (Low) … 1 (High). Fewer sparks on slow machines,
   * and no glow dots on Low (the streaks alone still read fine).
   */
  setQuality(amount: number): void {
    const limit = Math.round(MAX_SPARKS * THREE.MathUtils.clamp(0.4 + amount * 0.6, 0.4, 1));
    this.headsEnabled = amount >= 0.5;
    if (limit === this.limit) return;
    this.limit = limit;
    // Kill everything in flight and start again with the new budget
    for (let i = CONTACT_SLOTS; i < MAX_SPARKS; i++) {
      this.sparks[i].alive = false;
      this.positions[i * 6 + 1] = -1000;
      this.positions[i * 6 + 4] = -1000;
    }
    this.aliveCount = 0;
    this.rebuildFreeList();
    this.idle = false; // upload the parked positions once
  }
  private headsEnabled = true;

  /** Render pixels per metre at 1 m (same number as the dust uses) */
  setPixelScale(scale: number): void { this.headUniforms.uScale.value = scale; }

  /**
   * @param intensity - ~pressure / 50: more pressure, more sparks
   * @param heat - 0..1 stone heat: hot stones throw longer, whiter-hot sparks
   */
  setEmitPoints(points: EmitPoint[], intensity: number, heat = 0): void {
    this.emitPoints = points;
    this.intensity = intensity;
    this.heat = heat;
    this.emitting = true;
  }

  /** Spark colour: 'good' orange-white, 'off' dull red, 'over' blue-white */
  mode: 'good' | 'off' | 'over' = 'good';
  /** 0..1 "in the groove" amount: tints on-target sparks gold (GrindEffects eases it) */
  flow = 0;

  stopEmitting(): void {
    this.emitting = false;
    this.emitPoints = [];
    this.emitDebt = 0;
    this.setContactGlow(null, 0, 0);
  }

  /**
   * The white-hot patch where each stone touches the rail: a glowing dot per
   * point (first `count` of `points`), `brightness` ~1..3. null/0 = off.
   */
  setContactGlow(points: EmitPoint[] | null, count: number, brightness: number): void {
    const n = points ? Math.min(count, CONTACT_SLOTS) : 0;
    for (let i = 0; i < Math.max(n, this.contactCount); i++) {
      const v = i * 6;
      if (i >= n || !points) {
        this.positions[v + 1] = -1000; this.positions[v + 4] = -1000;
        continue;
      }
      const p = points[i].position;
      // flicker each patch a little on its own
      const b = brightness * (0.75 + Math.random() * 0.5);
      // zero-length line (invisible as a streak) — the glow dot draws it
      this.positions[v] = p.x; this.positions[v + 1] = p.y + 0.02; this.positions[v + 2] = p.z;
      this.positions[v + 3] = p.x; this.positions[v + 4] = p.y + 0.02; this.positions[v + 5] = p.z;
      this.colors[v] = b; this.colors[v + 1] = b * 0.62; this.colors[v + 2] = b * 0.25;
      this.colors[v + 3] = 0; this.colors[v + 4] = 0; this.colors[v + 5] = 0;
    }
    if (n !== this.contactCount || n > 0) this.idle = false;
    this.contactCount = n;
  }

  update(dt: number): void {
    // Emit new sparks: a steady rate per second, shared round the stones
    if (this.emitting && this.emitPoints.length > 0) {
      this.emitDebt += SPARK_RATE * this.intensity * dt;
      const pts = this.emitPoints;
      while (this.emitDebt >= 1) {
        this.emitDebt--;
        this.nextPoint = (this.nextPoint + 1) % pts.length;
        this.emitSpark(pts[this.nextPoint], 1);
      }
      // Now and then one stone throws a big fountain
      this.popDebt += POP_RATE * Math.min(1.5, this.intensity) * dt;
      while (this.popDebt >= 1) {
        this.popDebt--;
        const ep = pts[Math.floor(Math.random() * pts.length)];
        const n = 10 + Math.floor(Math.random() * 10);
        for (let i = 0; i < n; i++) this.emitSpark(ep, 1.5);
      }
    }

    // Nothing alive and nothing on screen: skip the loop and the GPU upload
    if (this.aliveCount === 0 && this.contactCount === 0 && this.idle) {
      this.sparkLight.intensity *= 0.9;
      this.streaks.visible = false;
      this.heads.visible = false;
      return;
    }
    this.streaks.visible = true;
    this.heads.visible = this.headsEnabled;

    // Update the flying sparks
    for (let i = CONTACT_SLOTS; i < this.limit; i++) {
      const spark = this.sparks[i];
      if (!spark.alive) continue; // parked when it died
      const v = i * 6; // head vertex at v, tail vertex at v + 3

      spark.age += dt;
      if (spark.age >= spark.maxAge) {
        spark.alive = false;
        this.freeIdx.push(i);
        this.aliveCount--;
        this.positions[v + 1] = -1000;
        this.positions[v + 4] = -1000;
        continue;
      }

      // Physics (a little air drag so the fast ones slow and curve down)
      spark.velocity.y += GRAVITY * dt;
      spark.velocity.multiplyScalar(1 - dt * 0.5);
      spark.position.addScaledVector(spark.velocity, dt);

      // Hitting the ballast: about half die in the stones, the rest bounce
      // and skitter on (so the ground doesn't fill up with a glowing carpet)
      if (spark.position.y < spark.floor) {
        spark.position.y = spark.floor;
        spark.velocity.y *= -0.35;
        spark.velocity.x *= 0.6;
        spark.velocity.z *= 0.6;
        spark.maxAge = Math.random() < 0.5 ? spark.age : spark.maxAge - 0.2;
      }

      // Colour: white → yellow → orange → red → dark
      const t = spark.age / spark.maxAge;
      let r: number, g: number, b: number;
      if (t < 0.1) {
        r = 1.0; g = 0.95; b = 0.7;
      } else if (t < 0.3) {
        r = 1.0; g = 0.75; b = 0.25;
      } else if (t < 0.6) {
        const s = (t - 0.3) / 0.3;
        r = 1.0; g = 0.75 - s * 0.5; b = 0.25 - s * 0.2;
      } else {
        const s = (t - 0.6) / 0.4;
        r = 1.0 - s * 0.6; g = 0.25 - s * 0.25; b = 0.05;
      }

      if (this.mode === 'over') { const k = 1 - t; r = r * 0.6 + 0.3 * k; g = g * 0.6 + 0.4 * k; b = Math.max(b, 0.95 * k); }
      else if (this.mode === 'off') { g *= 0.55; b *= 0.4; }
      else if (this.flow > 0) {
        // "In the groove": rich gold sparks that stay golden as they cool
        // (instead of fading to red). flow eases 0..1 (see setFlow in GrindEffects)
        const f = this.flow;
        r += (1.0 - r) * f;
        g += (0.82 - t * 0.3 - g) * f;
        b += (0.28 * (1 - t) - b) * f;
      }

      // Head: hot (brighter than white early on → bloom), cooling with age.
      // Hotter stones: sparks stay white-hot longer (and glow harder)
      const heat = 1 + (HEAT_GLOW * (1 + this.heat * 0.6) - 1) * (1 - t);
      this.colors[v] = r * heat;
      this.colors[v + 1] = g * heat;
      this.colors[v + 2] = b * heat;
      // Tail: same hue, much dimmer, so each streak fades out behind
      this.colors[v + 3] = r * 0.12;
      this.colors[v + 4] = g * 0.12;
      this.colors[v + 5] = b * 0.12;

      this.positions[v] = spark.position.x;
      this.positions[v + 1] = spark.position.y;
      this.positions[v + 2] = spark.position.z;
      this.positions[v + 3] = spark.position.x - spark.velocity.x * TRAIL_SECONDS;
      this.positions[v + 4] = spark.position.y - spark.velocity.y * TRAIL_SECONDS;
      this.positions[v + 5] = spark.position.z - spark.velocity.z * TRAIL_SECONDS;
    }

    this.send();
    this.idle = this.aliveCount === 0 && this.contactCount === 0; // this upload shows them all gone
    if (this.idle) { this.rebuildFreeList(); this.used = CONTACT_SLOTS; }

    // Spark light follows the middle emit point
    if (this.emitting && this.emitPoints.length > 0) {
      const mid = this.emitPoints[Math.floor(this.emitPoints.length / 2)];
      this.sparkLight.position.copy(mid.position);
      this.sparkLight.position.y += 0.5;
      this.sparkLight.intensity = this.intensity * (2.5 + Math.random() * 2);
    } else {
      this.sparkLight.intensity *= 0.9;
    }
  }

  /**
   * One-off celebratory fountain: `count` sparks shooting up and outward
   * from `origin` (used when a section or block is completed).
   */
  burst(origin: THREE.Vector3, count: number, up = 1): void {
    for (let i = 0; i < count; i++) {
      const spark = this.freeSpark();
      if (!spark) return;
      spark.alive = true;
      spark.age = 0;
      spark.maxAge = SPARK_LIFETIME * (0.7 + Math.random() * 0.6);
      spark.position.copy(origin);
      spark.floor = origin.y - FLOOR_BELOW_RAIL;
      const a = Math.random() * Math.PI * 2;
      const out = 0.5 + Math.random() * 1.5;
      spark.velocity.set(Math.cos(a) * out, (4 + Math.random() * 4) * up, Math.sin(a) * out);
    }
  }

  /**
   * Send the sparks to the graphics card and have it draw them: only the front
   * part of the buffers that has been in use since the last quiet moment.
   * (Usually a third of it or less, and this happens every frame of grinding.)
   */
  private send(): void {
    for (const name of ['position', 'color']) {
      const a = this.geometry.attributes[name] as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.used * 6);
      a.needsUpdate = true;
    }
    this.geometry.setDrawRange(0, this.used * 2);
  }
  /** Slots from here on haven't been used since the last quiet moment */
  private used = CONTACT_SLOTS;

  /** A dead spark to reuse (the caller makes it alive), or null if all are flying */
  private freeSpark(): Spark | null {
    const i = this.freeIdx.pop();
    if (i === undefined) return null;
    this.used = Math.max(this.used, i + 1);
    this.aliveCount++;
    return this.sparks[i];
  }

  /**
   * One spark from a stone. They leave the rail head mostly out to the
   * field side (away from the track centre), trailing backward, in low
   * arcs; a few go inward under the car. `boost` > 1 = a fountain pop.
   */
  private emitSpark(ep: EmitPoint, boost: number): void {
    const spark = this.freeSpark();
    if (!spark) return;

    spark.alive = true;
    spark.age = 0;
    spark.maxAge = SPARK_LIFETIME * (0.35 + Math.random() * 0.65) * (0.85 + this.heat * 0.5);

    spark.position.copy(ep.position);
    spark.position.addScaledVector(ep.forward, (Math.random() - 0.5) * 0.3);
    spark.floor = ep.position.y - FLOOR_BELOW_RAIL;

    const speed = (4.5 + Math.random() * 8) * (boost > 1 ? 1.15 : 1);
    const out = ep.side ? (Math.random() < 0.75 ? ep.side : -ep.side * 0.6) : (Math.random() < 0.5 ? -1 : 1);
    const lateral = speed * (0.35 + Math.random() * 0.65) * out;
    const back = -speed * (0.15 + Math.random() * 0.6);
    const up = speed * (boost > 1 ? 0.5 + Math.random() * 0.6 : 0.05 + Math.random() * 0.35);

    spark.velocity.set(0, up, 0);
    spark.velocity.addScaledVector(ep.right, lateral);
    spark.velocity.addScaledVector(ep.forward, back);
  }

  dispose(): void {
    this.geometry.dispose();
    (this.streaks.material as THREE.Material).dispose();
    (this.heads.material as THREE.Material).dispose();
  }
}
