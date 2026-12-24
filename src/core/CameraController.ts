/**
 * CameraController - All camera behaviour for the game.
 *
 * - Five gameplay views (keys 1-5), smoothly blended with lerp
 * - Screen shake (call shake() from gameplay events)
 * - The cinematic orbit used during the end-of-job inspection pass
 *
 * Everything is positioned relative to the grinder's distance along the
 * track spline, using RailTrack.getTrackPoint().
 */

import * as THREE from 'three';
import type { RailTrack } from '../rail/RailTrack';

export type CameraAngle = 'chase' | 'side' | 'cab' | 'overview' | 'grind' | 'director';

/** The director's shots, cut between every few seconds (camera 6) */
type Shot = 'trackside' | 'drone' | 'wheels' | 'flyby' | 'high';
const SHOTS: Shot[] = ['trackside', 'drone', 'wheels', 'flyby', 'high'];
const SHOT_SECONDS = 6.5;

/**
 * Chase camera (view 1) framing, in metres relative to grinderPosition.
 * behind: along the track (negative = behind); side: out from the track
 * centre; height: above the rail. The camera looks at a point lookAhead
 * along the track, lookSide across it and lookHeight above the rail.
 * The grinding cars are at -12, 0, +12 and +24, so these frame all four
 * with the stones and sparks in the middle of the screen.
 */
const CHASE = { behind: -8, side: 16, height: 2.4, lookAhead: 9, lookSide: 0, lookHeight: 1.3 };

/**
 * Keeping the chase camera out of the scenery (see keepClear):
 *   CLEARANCE  headroom it wants above the ground / a hill (m)
 *   MAX_LIFT   a bump lower than this: just rise over it (m)
 *   MIN_SIDE   closest it steps in toward the track (m): inside a tunnel's bore
 *   STEP       how far it steps in per try (m)
 */
const CHASE_CLEAR = { CLEARANCE: 1.1, MAX_LIFT: 2, MIN_SIDE: 2.5, STEP: 1.5 };

export class CameraController {
  angle: CameraAngle = 'chase';

  private camera: THREE.PerspectiveCamera;
  private smoothPos = new THREE.Vector3(-3, 5, -10);
  private smoothTarget = new THREE.Vector3(0, 1, 12);
  private shakeAmount = 0;

  // Pre-allocated so update() creates no garbage each frame
  private _pos = new THREE.Vector3();
  private _look = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  /**
   * 0..1 scale on all camera motion effects (shake, punch). Set from the
   * "reduced motion" accessibility option.
   */
  motionScale = 1;
  private punchAmount = 0;
  /** Lean into curves (radians, smoothed) and pull back with speed (0..1, smoothed) */
  private lean = 0;
  private pullBack = 0;
  /** Seconds left of the close-call replay shot */
  private replay = 0;

  /**
   * A short dramatic replay shot: low beside the track ahead, looking back
   * at the grinding cars. Game slows time while it runs.
   */
  startReplay(seconds: number): void { this.replay = seconds; this.replayCut = true; }
  get replaying(): boolean { return this.replay > 0; }
  private replayCut = false;

  /** Add screen shake. Uses the larger of the current and requested amount. */
  /** 0 = no camera shake at all (Settings → Screen shake) */
  shakeScale = 1;

  shake(amount: number): void {
    this.shakeAmount = Math.max(this.shakeAmount, amount * this.motionScale * this.shakeScale);
  }

  /**
   * Punch in: the camera darts `metres` toward what it's looking at and eases
   * back — makes a big moment (section complete) land.
   */
  punch(metres: number): void {
    this.punchAmount = Math.max(this.punchAmount, metres * this.motionScale);
  }

  /** Set a steady shake level (e.g. continuous rumble while grinding) */
  setShake(amount: number): void {
    this.shakeAmount = amount * this.motionScale * this.shakeScale;
  }

  /**
   * How high anything solid reaches at a world spot (x, z → metres): the
   * ground (cutting banks, hills) or a tunnel's hill. WorldBuilder sets it
   * when it builds a world. The chase and side views use it so the camera
   * never ends up inside a bank or a hillside (it lifts a little, or steps in closer).
   */
  solidHeightAt: ((x: number, z: number) => number) | null = null;

  /** Real time (ms) of the last shake step: a hit-stop slows the world, not the jolt */
  private lastShakeAt = 0;

  /**
   * Screen shake: a quick smooth wobble (two waves whose rhythms never line up).
   *
   * It used to jump to a new random spot every frame. With the small steady
   * rumble while grinding, that nudged the whole picture by about half a game
   * pixel 60 times a second, so every edge shimmered and smooth 60 fps looked
   * like stutter. The wobble moves just as far, but reads as a heavy machine.
   * It also fades by time, not per frame, so it's the same on every screen.
   */
  private applyShake(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastShakeAt) / 1000);
    this.lastShakeAt = now;
    if (this.shakeAmount <= 0.001) return;
    const t = (now / 1000) * Math.PI * 2;
    const reach = this.shakeAmount * 0.5;
    this.camera.position.x += reach * (0.6 * Math.sin(t * 5.3) + 0.4 * Math.sin(t * 8.9 + 1.7));
    this.camera.position.y += reach * (0.6 * Math.sin(t * 6.1 + 0.8) + 0.4 * Math.sin(t * 9.7 + 4.1));
    this.shakeAmount *= Math.exp(-6.3 * dt); // (0.9 per frame at 60 fps)
  }

  /** "In the groove" wanted (0/1) and the eased amount the chase view uses */
  private flowTarget = 0;
  private flow = 0;

  /**
   * "In the groove" (#43): the chase camera (view 1) moves in a little
   * closer while you're on a roll, and eases back out when it ends.
   * Gentle on purpose; smaller still with Settings → Reduced motion.
   */
  setFlow(on: boolean): void {
    this.flowTarget = on ? 1 : 0;
  }

  /**
   * Director view (6) only: cut to the next shot right now (a set piece just
   * started, so show it fresh). Does nothing in the other views.
   * @returns true if it cut
   */
  directorCut(): boolean {
    if (this.angle !== 'director') return false;
    this.shotTimer = 0;
    return true;
  }

  /**
   * Gameplay camera — call once per frame.
   * @param speed - the consist's speed (m/s): the chase view pulls back when fast
   */
  update(dt: number, track: RailTrack, grinderPosition: number, speed = 0): void {
    const len = track.totalLength;
    const clamp = (d: number) => Math.max(0.1, Math.min(len - 0.1, d));
    // How hard the line curves here (heading change over 20 m) → lean
    const a = track.getTrackPoint(clamp(grinderPosition - 10)).forward;
    const ax = a.x, az = a.z;
    const b = track.getTrackPoint(clamp(grinderPosition + 10)).forward;
    let turn = Math.atan2(b.x, b.z) - Math.atan2(ax, az);
    if (turn > Math.PI) turn -= Math.PI * 2;
    if (turn < -Math.PI) turn += Math.PI * 2;
    this.lean += (THREE.MathUtils.clamp(-turn * 0.8, -0.06, 0.06) * this.motionScale - this.lean) * Math.min(1, dt * 1.5);
    this.pullBack += (Math.min(1, Math.abs(speed) / 12) - this.pullBack) * Math.min(1, dt * 1.2);
    // Groove tightening eases in slowly (~2 s) so it feels like a lean-in, not a jump.
    // Reduced motion (motionScale 0.3) makes it smaller still.
    this.flow += (this.flowTarget * this.motionScale - this.flow) * Math.min(1, dt * 0.7);

    const tp =track.getTrackPoint(clamp(grinderPosition));
    const pos = this._pos;
    const look = this._look;

    if (this.replay > 0) {
      this.replay -= dt;
      const shotPt = track.getTrackPoint(clamp(grinderPosition + 22));
      pos.copy(shotPt.position).addScaledVector(shotPt.right, -3.2);
      pos.y += 0.7;
      const lookPt = track.getTrackPoint(clamp(grinderPosition + 3));
      look.copy(lookPt.position);
      look.y += 1.2;
      if (this.replayCut) { this.replayCut = false; this.smoothPos.copy(pos); this.smoothTarget.copy(look); }
      this.camera.position.copy(pos);
      this.camera.lookAt(look);
      this.smoothPos.copy(pos);
      this.smoothTarget.copy(look);
      if (this.replay <= 0) { this.replay = 0; }
      return;
    }

    switch (this.angle) {
      case 'chase': {
        // Low 3/4 view from beside and behind the grinding cars. The camera
        // stands well out to the side, about knee-to-deck height, and looks
        // across at the grinding section — so the stone carriages under the
        // cars and the sparks are in the middle of the frame, with the
        // consist running diagonally away into the distance.
        // (a little further back and higher when travelling fast)
        const back = this.pullBack;
        // In the groove: step in a little closer and lower (see setFlow)
        const fl = this.flow;
        const camPt = track.getTrackPoint(clamp(grinderPosition + CHASE.behind - back * 6 + fl * 1.5));
        const side = CHASE.side + back * 2 - fl * 2.5;
        pos.copy(camPt.position).addScaledVector(camPt.right, -side);
        pos.y += CHASE.height + back * 1.5 - fl * 0.3;
        const lookPt = track.getTrackPoint(clamp(grinderPosition + CHASE.lookAhead + back * 6));
        look.copy(lookPt.position).addScaledVector(lookPt.right, CHASE.lookSide);
        look.y += CHASE.lookHeight;
        // Deep cutting or tunnel hill where the camera wants to be? Lift or step in.
        this.keepClear(track, clamp, grinderPosition + CHASE.behind - back * 6 + fl * 1.5, -side, speed, pos);
        break;
      }
      case 'side':
        // Square-on from beside the track, low enough to see under the decks
        // (centred between two grinding cars, so two carriages are in view)
        {
          const sidePt = track.getTrackPoint(clamp(grinderPosition + 6));
          pos.copy(sidePt.position).addScaledVector(sidePt.right, 13);
          pos.y += 2.2;
          look.copy(sidePt.position);
          look.y += 1.2;
          this.keepClear(track, clamp, grinderPosition + 6, 13, speed, pos);
        }
        break;
      case 'cab': {
        const ahead = track.getTrackPoint(clamp(grinderPosition + 15));
        pos.copy(tp.position).addScaledVector(tp.forward, -7);
        pos.y += 4.3; // just over the grinding cars' roofs (3.35 m) and roof gear
        look.copy(ahead.position);
        look.y += 0.5;
        break;
      }
      case 'overview': {
        // High 3/4 "drone" view of the whole working end of the consist and
        // the track ahead. Not straight down from 25 m any more: from that high
        // you saw mostly dark ground at night. This sits lower and further
        // out, so the cars, sparks, glow pools and lit rails fill the frame.
        const ahead = track.getTrackPoint(clamp(grinderPosition + 22));
        pos.copy(tp.position)
          .addScaledVector(tp.forward, -24)
          .addScaledVector(tp.right, -15);
        pos.y += 14;
        look.copy(ahead.position);
        look.y += 0.5;
        break;
      }
      case 'director':
        if (this.directorShot(dt, track, grinderPosition, clamp, pos, look)) {
          // a cut: jump there instead of gliding
          this.smoothPos.copy(pos);
          this.smoothTarget.copy(look);
        }
        break;
      case 'grind': {
        // Down by the right-hand rail, just outside the car, looking back
        // along the stones of the middle grinding car's front carriage
        // (they sit 0.9 .. 3.3 m ahead of its centre) — sparks fly toward you.
        const grindPt = track.getTrackPoint(clamp(grinderPosition + 4.0));
        pos.copy(grindPt.position).addScaledVector(grindPt.right, 2.5);
        pos.y += 0.65;
        const stonePt = track.getTrackPoint(clamp(grinderPosition + 0.6));
        look.copy(stonePt.position).addScaledVector(stonePt.right, 0.7);
        look.y += 0.3;
        break;
      }
    }

    const lerp = Math.min(1, 4 * dt);
    this.smoothPos.lerp(pos, lerp);
    this.smoothTarget.lerp(look, lerp);
    this.camera.position.copy(this.smoothPos);

    this.applyShake();
    if (this.punchAmount > 0.01) {
      this._pos.subVectors(this.smoothTarget, this.camera.position).normalize();
      this.camera.position.addScaledVector(this._pos, this.punchAmount);
      this.punchAmount *= Math.exp(-7 * dt); // ease back out
    }

    this.camera.lookAt(this.smoothTarget);
    // Lean into the curve (not in the views that sit low by the rail)
    if (this.angle === 'chase' || this.angle === 'cab' || this.angle === 'overview') this.camera.rotateZ(this.lean);
  }

  /**
   * Chase and side views: make sure the camera spot `pos` (`lateral` metres to
   * the right of track distance `d`, negative = left) is not inside the ground
   * or a hill.
   *   - clear already: nothing to do
   *   - a small bump (under MAX_LIFT): rise over it
   *   - a bank or a tunnel hill: step in toward the track, 1.5 m at a time,
   *     until there's room (a tunnel's bore is open, so in a tunnel the
   *     camera ends up inside it, beside the cars)
   *   - nowhere clear: rise over it after all
   * It checks a few metres behind and ahead too (more when moving fast), so
   * the camera moves aside BEFORE the grinder carries it into a hillside.
   * The usual smoothing (the lerp in update) makes every move a glide.
   */
  private keepClear(track: RailTrack, clamp: (d: number) => number, d: number, lateral: number,
                    speed: number, pos: THREE.Vector3): void {
    const solid = this.solidHeightAt;
    if (!solid) return;
    const ahead = 5 + Math.abs(speed) * 0.6;
    const side = Math.abs(lateral);
    const dir = Math.sign(lateral);
    /** The highest solid point near the camera spot `s` metres out (plus headroom) */
    const needAt = (s: number): number => {
      let top = -Infinity;
      for (const dd of [-3, 0, ahead]) {
        const p = track.getTrackPoint(clamp(d + dd));
        top = Math.max(top, solid(p.position.x + dir * p.right.x * s, p.position.z + dir * p.right.z * s));
      }
      return top + CHASE_CLEAR.CLEARANCE;
    };
    const need = needAt(side);
    if (need <= pos.y) return;
    if (need - pos.y <= CHASE_CLEAR.MAX_LIFT) { pos.y = need; return; }
    // Step in toward the track (same height above the rail). getTrackPoint
    // hands out recycled objects, so copy what we need out of it first.
    const camPt = track.getTrackPoint(clamp(d));
    const cx = camPt.position.x, cy = camPt.position.y, cz = camPt.position.z;
    const rx = camPt.right.x * dir, ry = camPt.right.y * dir, rz = camPt.right.z * dir;
    // On a banked curve "right" tilts, so a spot further out sits lower (or
    // higher): work out the height the camera had at the rail (h0) first
    const h0 = pos.y - cy - ry * side;
    for (let s = side - CHASE_CLEAR.STEP; ; s -= CHASE_CLEAR.STEP) {
      s = Math.max(s, CHASE_CLEAR.MIN_SIDE); // the last try is right at MIN_SIDE
      const y = cy + h0 + ry * s;
      if (needAt(s) <= y) {
        pos.set(cx + rx * s, y, cz + rz * s);
        return;
      }
      if (s === CHASE_CLEAR.MIN_SIDE) break;
    }
    pos.y = need; // no room anywhere: rise over it
  }

  // ---- Photo mode: free orbit around a point ----
  private orbitYaw = 0;
  private orbitPitch = 0.3;
  private orbitDist = 18;

  /** Start orbiting from wherever the camera is now, so entering photo mode doesn't jump */
  beginOrbit(target: THREE.Vector3): void {
    const offset = this._pos.copy(this.camera.position).sub(target);
    this.orbitDist = THREE.MathUtils.clamp(offset.length(), 3, 80);
    this.orbitPitch = THREE.MathUtils.clamp(Math.asin(offset.y / Math.max(0.001, offset.length())), 0.03, 1.45);
    this.orbitYaw = Math.atan2(offset.x, offset.z);
  }

  /**
   * Orbit camera for photo mode.
   * @param yawDelta / pitchDelta - radians to rotate this frame
   * @param zoomFactor - multiply distance (>1 = further away)
   */
  updateOrbit(target: THREE.Vector3, yawDelta: number, pitchDelta: number, zoomFactor: number): void {
    this.orbitYaw += yawDelta;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + pitchDelta, 0.03, 1.45);
    this.orbitDist = THREE.MathUtils.clamp(this.orbitDist * zoomFactor, 3, 80);
    const cp = Math.cos(this.orbitPitch);
    this.camera.position.set(
      target.x + Math.sin(this.orbitYaw) * cp * this.orbitDist,
      target.y + Math.sin(this.orbitPitch) * this.orbitDist,
      target.z + Math.cos(this.orbitYaw) * cp * this.orbitDist,
    );
    this.camera.lookAt(target);
    // Keep gameplay smoothing in sync so leaving photo mode glides back
    this.smoothPos.copy(this.camera.position);
    this.smoothTarget.copy(target);
  }

  // ---- Director: cinematic shots that cut every few seconds ----
  private shotIndex = -1;
  private shotTimer = 0;
  /** Fixed spot for shots where the camera stands still and the consist passes */
  private shotAnchor = 0;
  private shotSide = 1;

  /** @returns true on the frame of a cut */
  private directorShot(dt: number, track: RailTrack, g: number, clamp: (d: number) => number,
    pos: THREE.Vector3, look: THREE.Vector3): boolean {
    this.shotTimer -= dt;
    let cut = false;
    if (this.shotTimer <= 0 || this.shotIndex < 0) {
      this.shotIndex = (this.shotIndex + 1) % SHOTS.length;
      this.shotTimer = SHOT_SECONDS;
      this.shotAnchor = g + 45;
      this.shotSide = Math.random() < 0.5 ? -1 : 1;
      cut = true;
    }
    const t = 1 - this.shotTimer / SHOT_SECONDS; // 0..1 through the shot
    const tp = track.getTrackPoint(clamp(g));
    switch (SHOTS[this.shotIndex]) {
      case 'trackside': {
        // low, standing by the track ahead; the consist rolls past
        const a = track.getTrackPoint(clamp(this.shotAnchor));
        pos.copy(a.position).addScaledVector(a.right, this.shotSide * 5.5);
        pos.y += 0.9;
        const f = track.getTrackPoint(clamp(g + 30));
        look.copy(f.position);
        look.y += 1.6;
        break;
      }
      case 'drone': {
        // slow high orbit
        const ang = t * 1.4 + this.shotSide;
        pos.copy(tp.position).addScaledVector(tp.right, Math.cos(ang) * 22).addScaledVector(tp.forward, Math.sin(ang) * 22);
        pos.y += 14;
        look.copy(tp.position);
        look.y += 1;
        break;
      }
      case 'wheels': {
        // down at the stones, sliding along the consist
        const w = track.getTrackPoint(clamp(g + 2 + t * 18));
        pos.copy(w.position).addScaledVector(w.right, this.shotSide * 2.2);
        pos.y += 0.45;
        look.copy(w.position).addScaledVector(w.forward, -6);
        look.y += 0.3;
        break;
      }
      case 'flyby': {
        // sweep along the side, overtaking the consist
        const w = track.getTrackPoint(clamp(g - 40 + t * 120));
        pos.copy(w.position).addScaledVector(w.right, this.shotSide * 9);
        pos.y += 3.5;
        look.copy(tp.position);
        look.y += 1.5;
        break;
      }
      case 'high': {
        // the long view: rising up behind the consist
        const b = track.getTrackPoint(clamp(g - 60));
        pos.copy(b.position).addScaledVector(b.right, this.shotSide * 12);
        pos.y += 10 + t * 25;
        const f = track.getTrackPoint(clamp(g + 40));
        look.copy(f.position);
        break;
      }
    }
    return cut;
  }

  /**
   * End-of-job vista: crane up and back from the consist until the whole
   * restored line is in view. t: 0..1 through the shot.
   */
  updateVista(track: RailTrack, fromDist: number, consistDist: number, t: number): void {
    const len = track.totalLength;
    const clamp = (d: number) => Math.max(0.1, Math.min(len - 0.1, d));
    const e = t * t * (3 - 2 * t); // ease in-out
    if (t < this.vistaT) { this.vistaFrom.copy(this.camera.position); this.vistaLookFrom.copy(this.smoothTarget); }
    this.vistaT = t;
    const c = track.getTrackPoint(clamp(consistDist));
    // Look back down the line just ground (but not so far the fog hides it)
    const back = track.getTrackPoint(clamp(Math.max(fromDist, consistDist - 90)));
    this._pos.copy(c.position).addScaledVector(c.forward, 14 + e * 22).addScaledVector(c.right, -6 - e * 18);
    this._pos.y += 3 + e * 24;
    this._look.copy(c.position).lerp(back.position, e * 0.8);
    // Leave from wherever the inspection pass left the camera (no jump)
    const join = Math.min(1, t / 0.45);
    const j = join * join * (3 - 2 * join);
    this._pos.lerpVectors(this.vistaFrom, this._pos, j);
    this._look.lerpVectors(this.vistaLookFrom, this._look, j);
    this.camera.position.copy(this._pos);
    this.camera.lookAt(this._look);
    this.smoothPos.copy(this._pos);
    this.smoothTarget.copy(this._look);
  }

  private vistaT = 1;
  private vistaFrom = new THREE.Vector3();
  private vistaLookFrom = new THREE.Vector3();

  /** The inspection pass is about to start: forget where the camera was */
  beginInspection(): void {
    this.inspectSide = NaN;
    this.punchAmount = 0;
    this.shakeAmount = 0;
    this.vistaT = 1;
  }
  /** Camera's distance from the track (m, negative = left) and height, eased */
  private inspectSide = NaN;
  private inspectHeight = 0;

  /**
   * The inspection pass: one long tracking shot down the LEFT side of the
   * consist (the freight passes on the right, and nothing tall stands this
   * close on the left). It starts behind the last car, low over the gleaming
   * rails, climbs as it overtakes the grinding cars, and ends ahead of them
   * looking back. The path is INSPECT_PATH; the camera follows it by
   * `progress` (0..1), so every route gets the whole shot, long or short.
   *
   * (It used to circle the grinding cars at 6 m. The consist is 126 m long,
   * so the circle went straight through the cars.)
   */
  updateInspection(dt: number, track: RailTrack, grinderPosition: number, progress: number, speed: number): void {
    const len = track.totalLength;
    const clamp = (d: number) => Math.max(0.1, Math.min(len - 0.1, d));
    const [along, side, height, lookAlong, lookHeight] = inspectPathAt(progress);
    const d = grinderPosition + along;
    const at = track.getTrackPoint(clamp(d));
    this._pos.copy(at.position).addScaledVector(at.right, side);
    this._pos.y = at.position.y + height;
    this.keepClear(track, clamp, d, side, speed, this._pos);
    // Ease sideways and up / down only (easing all of it would leave the
    // camera metres behind at this speed)
    const tp = track.getTrackPoint(clamp(d));
    const off = this._look.subVectors(this._pos, tp.position);
    const wantSide = off.x * tp.right.x + off.z * tp.right.z, wantHeight = off.y;
    if (Number.isNaN(this.inspectSide)) { this.inspectSide = wantSide; this.inspectHeight = wantHeight; }
    const k = 1 - Math.exp(-5 * dt);
    this.inspectSide += (wantSide - this.inspectSide) * k;
    this.inspectHeight += (wantHeight - this.inspectHeight) * k;
    this.camera.position.copy(tp.position).addScaledVector(tp.right, this.inspectSide);
    this.camera.position.y = tp.position.y + this.inspectHeight;

    const look = track.getTrackPoint(clamp(grinderPosition + lookAlong));
    this._look.copy(look.position);
    this._look.y += lookHeight;
    this.camera.lookAt(this._look);

    // Keep the smoothed state in sync so the next camera starts from here
    this.smoothPos.copy(this.camera.position);
    this.smoothTarget.copy(this._look);
  }
}

/**
 * The inspection pass's camera path. Each row, evenly spaced in time:
 *   along     metres ahead of the middle of the consist (it spans -50 .. +76)
 *   side      metres to the right of the track (negative = left)
 *   height    above the rails
 *   lookAlong, lookHeight   the point on the track it looks at
 */
const INSPECT_PATH = [
  [-72, -3.4, 2.0, -30, 0.6],
  [-58, -5.5, 2.6, -14, 1.0],
  [-24, -9.5, 4.4, 14, 1.4],
  [18, -10.5, 5.2, 24, 1.4],
  [48, -9.5, 3.8, 22, 1.4],
  [58, -8.0, 3.0, 20, 1.6],
];

/** The path at `t` (0..1): a smooth curve through the rows (Catmull-Rom) */
export function inspectPathAt(t: number): number[] {
  const n = INSPECT_PATH.length - 1;
  const x = Math.max(0, Math.min(1, t)) * n;
  const i = Math.min(n - 1, Math.floor(x));
  const f = x - i;
  const row = (k: number) => INSPECT_PATH[Math.max(0, Math.min(n, k))];
  const [a, b, c, d] = [row(i - 1), row(i), row(i + 1), row(i + 2)];
  return b.map((_, j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * f
    + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * f * f
    + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * f * f * f));
}
