/**
 * PassingTrain - Freight trains on the parallel track next to yours.
 * Includes a visible second set of rails with ballast shoulder.
 *
 * Trains run in both directions. They come out of the haze far down the line
 * and leave into it again: the line goes on past the job (RUN_ON in
 * RailTrack), so nobody ever sees one appear or vanish. Three kinds:
 *   ordinary     every minute or two, on its own
 *   revenue      the one on the countdown (see RevenueTrainDeadline): comes
 *                toward you, timed to reach you as the clock hits zero
 *   celebration  overtakes at full track speed after good work
 */

import * as THREE from 'three';
import { RUN_ON, type RailTrack } from '../rail/RailTrack';
import { createBallastGeometry, createBallastMaterial } from './trackBed';
import { createVertexPbrMaterial } from '../core/bakeStatic';
import { MovingParts } from '../core/movingParts';
import { fitCopies } from '../core/inView';

const ADJACENT_OFFSET = 5; // meters to the side
const GAUGE_HALF = 0.8;

/** From the middle of the locomotive to its nose, and to the tail of the last car (m) */
const NOSE = 9;
const TAIL = 103;
/** A train starts, and is finished, this far from the grinder (m): deep in the haze */
const OUT_OF_SIGHT = 580;
/** The work zone around the grinder: this far behind and ahead of it (m) */
const ZONE_BEHIND = 80;
const ZONE_AHEAD = 100;
/** Ties are drawn this far past the ends of the job (m) */
const TIES_OUT = 260;
/** Keep the line clear for a revenue train due within this time (s) */
const CLEAR_FOR_REVENUE = 85;

/** Where a train is: its ends as distances along the track, and which way it runs */
export interface TrainSpan { front: number; rear: number; speed: number; dir: 1 | -1 }

/** Trains on the next track pass the work crew at restricted speed (~25 mph) */
export const WORK_ZONE_SPEED = 11;   // m/s
const FREIGHT_BRAKE = 1.5;           // m/s² — gentle, like a heavy train
const FREIGHT_ACCEL = 0.5;           // m/s²

/**
 * Fastest the freight may go right now. Railroads slow trains on the adjacent
 * track while a work crew is out, so the train brakes before it reaches the
 * work zone (the grinder plus a margin), crawls past, then speeds back up.
 *
 * @param front / rear - the train's ends (distance along the track)
 * @param zoneStart / zoneEnd - the work zone (distance along the track)
 * @param cruise - the train's normal speed
 */
export function freightAllowedSpeed(
  front: number, rear: number, zoneStart: number, zoneEnd: number, cruise: number,
): number {
  if (rear > zoneEnd) return cruise;               // fully past the work zone
  if (front >= zoneStart) return WORK_ZONE_SPEED;  // some of it is in the zone
  // Approaching: the speed that can still brake down to WORK_ZONE_SPEED in time
  const room = zoneStart - front;
  return Math.min(cruise, Math.sqrt(WORK_ZONE_SPEED ** 2 + 2 * FREIGHT_BRAKE * room));
}

/** Add a part to a car, its middle `y` metres up and `z` metres forward. (`add` returns the car, not the part) */
function addPart(car: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, y: number, z = 0): void {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(0, y, z);
  car.add(mesh);
}

/**
 * How far from the work zone a train must start to reach its edge in
 * `seconds`, braking on the way in like freightAllowedSpeed says.
 */
export function approachDistance(seconds: number, cruise: number): number {
  const dt = 0.05;
  let room = 0;
  // (played backwards from the edge of the zone)
  for (let t = 0; t < seconds; t += dt) room += Math.min(cruise, Math.sqrt(WORK_ZONE_SPEED ** 2 + 2 * FREIGHT_BRAKE * room)) * dt;
  return room;
}

export class PassingTrain {
  readonly group: THREE.Group;
  readonly adjacentTrack: THREE.Group;

  // Pre-allocated temps for per-frame car positioning
  private _tv1 = new THREE.Vector3();
  private _tv2 = new THREE.Vector3();
  private _tv3 = new THREE.Vector3();
  private _tm = new THREE.Matrix4();
  private _wu = new THREE.Vector3(0, 1, 0);

  private active = false;
  /** Middle of the locomotive (distance along the track) */
  private position = -100;
  /** Which way it runs: 1 = the way the job goes, -1 = toward you */
  private dir: 1 | -1 = 1;
  private speed = 25;
  /** Normal line speed for this pass (it slows below this near the work crew) */
  private cruiseSpeed = 25;
  private timer = 0;
  private nextEventIn = 30 + Math.random() * 30;
  private hornPlayed = false;
  private audioCtx: AudioContext | null = null;
  private track: RailTrack | null = null;
  private totalLength = 300;

  /** Pool of headlight on the ground ahead of the locomotive (brighter at night) */
  private headlightPool: THREE.Mesh;

  /** Individual car groups for articulated curve following */
  private cars: { group: THREE.Group; offset: number; halfLen: number }[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.adjacentTrack = new THREE.Group();

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x444488, metalness: 0.2, roughness: 0.5 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.4, roughness: 0.7 });
    const wheelGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.15, 16);
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.85, roughness: 0.3 });
    const cabMat = new THREE.MeshStandardMaterial({ color: 0x3333aa, metalness: 0.2, roughness: 0.5 });
    const hlMat = new THREE.MeshStandardMaterial({ color: 0xffffcc, emissive: 0xffff88, emissiveIntensity: 2 });

    const addWheels = (g: THREE.Group, len: number) => {
      const off = len * 0.35;
      for (const tz of [-off, off]) {
        for (const s of [-1, 1]) {
          const w = new THREE.Mesh(wheelGeo, wheelMat);
          w.rotation.z = Math.PI / 2; w.position.set(s * GAUGE_HALF, 0.45, tz); g.add(w); // (axle across the track)
        }
        const uf = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.12, 1.4), frameMat);
        uf.position.set(0, 0.32, tz); g.add(uf);
      }
    };

    const addCar = (g: THREE.Group, offset: number, halfLen: number) => {
      this.cars.push({ group: g, offset, halfLen });
      this.group.add(g);
    };

    // Locomotive
    const loco = new THREE.Group();
    const locoBody = new THREE.Mesh(new THREE.BoxGeometry(3.0, 3.0, 18), bodyMat);
    locoBody.position.y = 2.2; locoBody.castShadow = true; loco.add(locoBody);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(3.1, 1.2, 4.5), cabMat);
    cab.position.set(0, 4.1, -5); loco.add(cab);
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), hlMat);
    hl.position.set(0, 3.0, 9.1); loco.add(hl);
    // Stripe
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffcc00, metalness: 0.15, roughness: 0.5 });
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(3.05, 0.15, 18.05), stripeMat);
    stripe.position.y = 1.5; loco.add(stripe);
    addPart(loco, new THREE.BoxGeometry(2.6, 0.15, 18), frameMat, 0.6);
    addWheels(loco, 18);
    addCar(loco, 0, 9);
    // Headlight on the ground: a soft pool of light ahead of the locomotive.
    // (A real PointLight would cost something on every lit pixel of the whole
    // scene all the time, even with the train out of sight; this is one quad.)
    this.headlightPool = this.createHeadlightPool();
    loco.add(this.headlightPool);

    // Freight cars
    const colors = [0xaa3333, 0x33aa33, 0x888833, 0x884422, 0x336688, 0x448844, 0x886644, 0x445588];
    for (let i = 0; i < 8; i++) {
      const car = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: colors[i], metalness: 0.15, roughness: 0.55 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.8, 10), mat);
      body.position.y = 2.1; body.castShadow = true; car.add(body);
      addPart(car, new THREE.BoxGeometry(2.6, 0.12, 10), frameMat, 0.6);
      addWheels(car, 10);
      addPart(car, new THREE.BoxGeometry(0.25, 0.25, 2.2), frameMat, 0.75, 6); // coupler to the car in front
      addCar(car, -(14 + i * 12), 5);
    }
    // The whole train in one draw call (and one more for its shadow): each car
    // is a part that follows the curve on its own
    new MovingParts(this.group, this.cars.map((c) => c.group), {
      vertexMaterial: createVertexPbrMaterial(), keep: new Set([this.headlightPool]),
    });
  }

  setTrack(track: RailTrack): void {
    this.track = track;
    this.totalLength = track.totalLength;
    this.buildAdjacentTrack();
  }

  setAudioContext(ctx: AudioContext): void { this.audioCtx = ctx; }

  /**
   * Where the train is right now, as distances along the track
   * (null when no train is passing). Level crossings use this.
   */
  span(): TrainSpan | null {
    if (!this.active) return null;
    // (one reused object: this is asked every frame)
    this._span.front = this.position + this.dir * NOSE;
    this._span.rear = this.position - this.dir * TAIL;
    this._span.speed = this.speed;
    this._span.dir = this.dir;
    return this._span;
  }
  private _span: TrainSpan = { front: 0, rear: 0, speed: 0, dir: 1 };

  /** Seconds until the revenue train on the countdown arrives (null: none). Set by Game each frame */
  revenueIn: number | null = null;

  /**
   * A soft oval of light on the ground ahead of the locomotive, drawn with
   * additive blending so it brightens whatever is underneath (ballast, rails).
   */
  private createHeadlightPool(): THREE.Mesh {
    const LENGTH = 30, WIDTH = 9;
    const geo = new THREE.PlaneGeometry(WIDTH, LENGTH);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uStrength: { value: 0 }, uColor: { value: new THREE.Color(0xfff1d0) } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform float uStrength;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          // brightest just ahead of the nose (v = 1), fading forward and to the sides
          float along = vUv.y;
          float across = abs(vUv.x - 0.5) * 2.0;
          float spread = mix(0.35, 1.0, 1.0 - along);   // widens with distance
          float side = smoothstep(1.0, 0.0, across / spread);
          float fade = smoothstep(0.0, 0.85, along);
          gl_FragColor = vec4(uColor * uStrength * side * fade, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
    });
    const pool = new THREE.Mesh(geo, mat);
    // nose of the loco is at z = +9; the pool starts there and runs forward
    pool.position.set(0, 0.05, 9 + LENGTH / 2); // just above the ties and ballast
    pool.renderOrder = 2;
    return pool;
  }

  update(dt: number, grinderDist: number, darkness = 0): void {
    if (!this.active) {
      this.timer += dt;
      // (an ordinary train waits if the revenue train needs the line soon)
      const clear = this.revenueIn === null || this.revenueIn > CLEAR_FOR_REVENUE;
      if (this.timer >= this.nextEventIn && clear) this.startPass(grinderDist, Math.random() < 0.5 ? 1 : -1);
      return;
    }

    // Slow down past the work crew, speed back up afterwards (a celebration
    // run doesn't: the line is fixed, so it's allowed full track speed)
    const allowed = this.fullSpeed ? this.cruiseSpeed : this.allowedSpeed(grinderDist);
    this.speed = this.speed > allowed
      ? Math.max(allowed, this.speed - FREIGHT_BRAKE * 1.4 * dt)
      : Math.min(allowed, this.speed + FREIGHT_ACCEL * dt);
    const dir = this.dir;
    this.position += dir * this.speed * dt;

    // Position each car independently using front/rear bogie positions
    if (this.track) {
      this.group.position.set(0, 0, 0);
      this.group.quaternion.identity();

      for (const car of this.cars) {
        // (cars past the end of the line, deep in the haze, are hidden)
        const centre = this.position + dir * car.offset;
        car.group.visible = centre - car.halfLen > -RUN_ON && centre + car.halfLen < this.totalLength + RUN_ON;
        if (!car.group.visible) continue;
        const frontPt = this.track.getTrackPoint(centre + dir * car.halfLen);
        const rearPt = this.track.getTrackPoint(centre - dir * car.halfLen);

        // Reuse pre-allocated temps (avoids 55 objects/frame)
        car.group.position.lerpVectors(rearPt.position, frontPt.position, 0.5);
        this._tv1.lerpVectors(rearPt.right, frontPt.right, 0.5).normalize();
        car.group.position.addScaledVector(this._tv1, ADJACENT_OFFSET);

        const fwd = this._tv1.subVectors(frontPt.position, rearPt.position).normalize();
        const right = this._tv2.crossVectors(this._wu, fwd).normalize();
        const up = this._tv3.crossVectors(fwd, right).normalize();
        car.group.quaternion.setFromRotationMatrix(this._tm.makeBasis(right, up, fwd));
      }
      // Headlight pool: hardly visible by day, bright at night
      (this.headlightPool.material as THREE.ShaderMaterial).uniforms.uStrength.value = 0.06 + darkness * 0.42;
    }

    // How far past the grinder the locomotive is (negative = still to come)
    const past = (this.position - grinderDist) * dir;
    if (!this.hornPlayed && past > (dir > 0 ? -20 : -100)) {
      this.playHorn(this.fullSpeed);
      this.hornPlayed = true;
    }

    // Done once the last car is out of sight down the line
    if (past - TAIL > OUT_OF_SIGHT) {
      this.active = false;
      this.group.visible = false;
      this.timer = 0;
      this.nextEventIn = 40 + Math.random() * 60;
      this.fullSpeed = false;
    }
  }

  /** The fastest it may go right now (it slows for the work zone, whichever way it comes) */
  private allowedSpeed(grinderDist: number): number {
    const d = this.dir;
    // (seen from the train, "ahead" is always the way it runs)
    const zoneStart = d > 0 ? grinderDist - ZONE_BEHIND : -(grinderDist + ZONE_AHEAD);
    const zoneEnd = d > 0 ? grinderDist + ZONE_AHEAD : -(grinderDist - ZONE_BEHIND);
    return freightAllowedSpeed(d * this.position + NOSE, d * this.position - TAIL, zoneStart, zoneEnd, this.cruiseSpeed);
  }

  /** A train is on its way and will reach the grinder in the next few seconds */
  nearing(grinderDist: number): boolean {
    const gap = (grinderDist - this.position) * this.dir;
    return this.active && gap > 20 && gap < this.speed * 14;
  }

  /**
   * The revenue train on the countdown is due in `seconds`: send it, coming
   * toward the grinder, so that it gets there on time. (If a train is
   * already passing, that's the one.)
   */
  sendRevenueTrain(grinderDist: number, seconds: number): void {
    if (this.active) return;
    this.startPass(grinderDist, -1);
    this.cruiseSpeed = 24;
    const away = ZONE_AHEAD + NOSE + approachDistance(seconds, this.cruiseSpeed);
    this.position = grinderDist + Math.min(OUT_OF_SIGHT, away);
    this.speed = this.allowedSpeed(grinderDist);
  }

  /** This pass is a celebration run: full track speed, a friendly toot-toot */
  private fullSpeed = false;

  /**
   * A section was just finished (#46): send a freight past at full track
   * speed, with a toot-toot as it passes, so you see trains run fast on your
   * work. Does nothing if a train is already passing.
   * @param behind - how far behind the grinder it starts (m)
   * @param speed - its speed (m/s): ~33 is about 75 mph
   * @returns true if a train was sent
   */
  celebratePass(grinderDist: number, behind = 260, speed = 33): boolean {
    if (this.active || (this.revenueIn !== null && this.revenueIn < 40)) return false;
    this.startPass(grinderDist, 1);
    this.fullSpeed = true;
    this.position = grinderDist - behind;
    this.cruiseSpeed = speed;
    this.speed = speed;
    return true;
  }

  /** The opening film: put a train right here (m along the line), running forward at `speed` */
  film(position: number, speed: number): void {
    this.active = this.group.visible = this.fullSpeed = this.hornPlayed = true;
    this.dir = 1;
    this.position = position;
    this.cruiseSpeed = this.speed = speed;
  }

  /** Take the train away at once (nobody may be looking) */
  clear(): void {
    this.active = this.group.visible = this.fullSpeed = false;
    this.timer = 0;
  }

  private startPass(grinderDist: number, dir: 1 | -1): void {
    this.active = true;
    this.group.visible = true;
    this.fullSpeed = false;
    this.dir = dir;
    this.position = grinderDist - dir * OUT_OF_SIGHT;
    this.cruiseSpeed = 20 + Math.random() * 15;
    this.speed = this.allowedSpeed(grinderDist);
    this.hornPlayed = false;
  }

  /**
   * The horn as it passes the grinder: one long blast, or (celebration run)
   * two short friendly toots and a longer one.
   */
  private playHorn(toots = false): void {
    if (!this.audioCtx) return;
    const ctx = this.audioCtx;
    const now = ctx.currentTime;
    // [start, length] of each blast (s)
    const blasts: [number, number][] = toots ? [[0, 0.28], [0.42, 0.28], [0.9, 1.1]] : [[0, 1.5]];
    for (const [at, len] of blasts) {
      for (const freq of [220, 294]) {
        const t0 = now + at;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth'; osc.frequency.value = freq;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass'; filter.frequency.value = 600;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(0.08, t0 + 0.06);
        gain.gain.setValueAtTime(0.08, t0 + Math.max(0.08, len - 0.3));
        gain.gain.linearRampToValueAtTime(0, t0 + len);
        osc.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
        osc.start(t0); osc.stop(t0 + len);
      }
    }
  }

  /** Build visible adjacent track using InstancedMesh (~5 draw calls instead of ~800) */
  private buildAdjacentTrack(): void {
    if (!this.track) return;

    const railMat = new THREE.MeshStandardMaterial({ color: 0x7a7a88, metalness: 0.7, roughness: 0.4 });
    const tieMat = new THREE.MeshStandardMaterial({ color: 0x4a3828, roughness: 0.9 });
    // Same gravel bed as the main track, slightly darker (less maintained line)
    const ballastMat = createBallastMaterial(0xcfc8bc);
    const shoulderMat = createBallastMaterial(0xb4ab9c);

    const ballastGeo = createBallastGeometry(2.8, 4.4, 0.4, 5.3);
    const shoulderGeo = createBallastGeometry(1.0, 1.4, 0.12, 5.3);
    const railGeo = new THREE.BoxGeometry(0.07, 0.2, 5);
    const tieGeo = new THREE.BoxGeometry(2.6, 0.12, 0.18);

    // Bed and rails run all the way out into the haze; ties only as far as you can tell
    const first = -RUN_ON / 5;
    const chunkCount = Math.floor((this.totalLength + RUN_ON) / 5) - first;
    const firstTie = -Math.round(TIES_OUT / 0.6);
    const tieCount = Math.floor((this.totalLength + TIES_OUT) / 0.6) - firstTie;

    const ballastInst = new THREE.InstancedMesh(ballastGeo, ballastMat, chunkCount);
    const shoulderInst = new THREE.InstancedMesh(shoulderGeo, shoulderMat, chunkCount * 2);
    const railInst = new THREE.InstancedMesh(railGeo, railMat, chunkCount * 2);
    const tieInst = new THREE.InstancedMesh(tieGeo, tieMat, tieCount);

    ballastInst.receiveShadow = true;
    shoulderInst.receiveShadow = true;
    railInst.castShadow = true;
    tieInst.receiveShadow = true;

    const tmpPos = new THREE.Vector3();
    const tmpRight = new THREE.Vector3();
    const tmpMat4 = new THREE.Matrix4();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3(1, 1, 1);
    const worldUp = new THREE.Vector3(0, 1, 0);

    let shoulderIdx = 0;
    let railIdx = 0;

    for (let i = 0; i < chunkCount; i++) {
      const d = (first + i) * 5;
      const tp = this.track.getTrackPoint(d);

      tmpRight.crossVectors(worldUp, tp.forward).normalize();
      const orientMat = tmpMat4.makeBasis(tmpRight, worldUp, tp.forward);
      tmpQuat.setFromRotationMatrix(orientMat);

      tmpPos.copy(tp.position).addScaledVector(tp.right, ADJACENT_OFFSET);

      // Ballast
      tmpPos.y = -0.33; // top of the ballast bed
      ballastInst.setMatrixAt(i, tmpMat4.compose(tmpPos, tmpQuat, tmpScale));

      // Shoulders
      for (const side of [-1, 1]) {
        const sPos = tmpPos.clone().addScaledVector(tmpRight, side * 2.6);
        sPos.y = -0.52;
        shoulderInst.setMatrixAt(shoulderIdx++, tmpMat4.compose(sPos, tmpQuat, tmpScale));
      }

      // Rails
      for (const side of [-1, 1]) {
        const rPos = tmpPos.clone().addScaledVector(tmpRight, side * GAUGE_HALF);
        rPos.y = -0.22;
        railInst.setMatrixAt(railIdx++, tmpMat4.compose(rPos, tmpQuat, tmpScale));
      }
    }

    // Ties
    for (let i = 0; i < tieCount; i++) {
      const d = (firstTie + i) * 0.6;
      const tp = this.track.getTrackPoint(d);
      tmpRight.crossVectors(worldUp, tp.forward).normalize();
      tmpQuat.setFromRotationMatrix(tmpMat4.makeBasis(tmpRight, worldUp, tp.forward));
      tmpPos.copy(tp.position).addScaledVector(tp.right, ADJACENT_OFFSET);
      tmpPos.y = -0.30;
      tieInst.setMatrixAt(i, tmpMat4.compose(tmpPos, tmpQuat, tmpScale));
    }

    for (const inst of [ballastInst, shoulderInst, railInst, tieInst]) fitCopies(inst); // only draw what's in view
    this.adjacentTrack.add(ballastInst, shoulderInst, railInst, tieInst);
  }
}
