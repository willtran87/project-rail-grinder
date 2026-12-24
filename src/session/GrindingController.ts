/**
 * GrindingController - driving the consist and grinding the rail.
 *
 * What it does, every frame of play:
 *   - handleGrinderMovement(): W/S driving (with slow-order braking, fast
 *     travel, track-end braking), the driving assists (double-tap / hold W =
 *     cruise to the next section, Backspace = turn around for another pass),
 *     placing every car on its bogies, the stone angle / pressure controls
 *     for both rails (linked or independent, angle "detents", controller
 *     sticks), and the camera view keys
 *   - turning around: the stones cut in both directions. Backspace while
 *     grinding lifts them, reverses the train and drops them again; the
 *     rules (which way, which section) are in game/turning.ts
 *   - handleGrinding(): SPACE lowers the stones; removes metal from both
 *     rails, builds stone heat, catches over-grinding / chatter / switch
 *     strikes, counts passes, and completes sections when they pass
 *   - checkSignOff(): signs off a section that can't get any better
 *   - drawProfiles(): redraws both rail profile displays
 *
 * What it owns: the short cooldowns and timers of that work (sweet-spot tink,
 * chatter warning, over-grind alarm, rumble, mesh rebuild throttle, coaching
 * timers). The grinder's own state (position, speed, stone angle, pressure,
 * heat, life) lives on the Game, because so much else reads it.
 *
 * Tuning numbers live in game/rules.ts.
 */

import * as THREE from 'three';
import type { Game } from '../Game';
import type { ProfileRenderer } from '../rail/ProfileRenderer';
import type { RailProfile } from '../rail/RailProfile';
import { GRIND_CAR_OFFSETS } from '../effects/GrindEffects';
import { eventBus } from '../core/EventBus';
import {
  COMPLETION_ACCURACY, COOL_RATE, stoneGrindX, stoneContactWidth, heatRatePerSec, heatPenalty,
  removalRatePerSec, sectionProgress, approachSpeedLimit, STONE_WEAR, STONE_LIFT_PRESSURE,
  AUTOPILOT_STOP_INTO, AUTOPILOT_BRAKE, CRUISE_DOUBLE_TAP, autopilotSpeed, detentRate,
  DETENT_FAST_RATE, LINKED_SPLIT_HINT, fineAllowed, sectionPasses,
} from '../game/rules';
import {
  cutDirection, planTurn, MIN_PASS_METRES, OVERSHOOT, TURN_ACCEL, TURN_DROP_AT, TURN_REACH,
  type CutDir, type Stretch, type TurnPlan,
} from '../game/turning';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import { OVERGRIND_ALLOWANCE } from '../rail/RailProfile';
import { WORK_ZONE_SPEED, WORK_ZONE_HALF } from '../world/TrackCrews';
import { keyLabel, boundKey } from '../core/keymap';
import { sectionAccuracy, sectionMeanAccuracy, sectionHasExcess, sectionDeepestHump } from '../game/sectionMetrics';
import { getSettings } from '../core/settings';
import { STONE_GRADES } from '../game/depth';
import { PLATFORM_TILT, SWITCH_STRIKE } from '../game/ops';
import { CHATTER_PRESSURE, CHATTER_FACTOR } from '../game/defects';
import { OVERHEAT } from '../game/scoring';
import { RAILS } from './JobSession';

/** The consist reaches this far behind / ahead of grinderPosition (m), as the job events measure it */
const CONSIST_REAR = 50;
const CONSIST_FRONT = 76;

/**
 * The autopilot: drives by itself to a section's start and stops there.
 *   'cruise' - to the next unfinished section (double-tap W, hold W at full
 *              speed, or d-pad ↑ on a controller)
 *   'repeat' - stones up: to the nearer end of the section you're working on
 *              (Backspace / d-pad ↓), lined up for another pass
 */
interface Autopilot {
  kind: 'cruise' | 'repeat';
  /** The section it's heading for */
  section: number;
  /** Where it stops (grinderPosition, m): AUTOPILOT_STOP_INTO past the section start */
  stopAt: number;
  /** Which way to grind from there */
  dir: CutDir;
  /** true: keeps going by itself. false (hold-W cruise): only while W is held */
  latched: boolean;
}

/** Angle keys, for the detent timers */
const ANGLE_KEYS = ['q', 'e', 'u', 'o'] as const;
type AngleKey = typeof ANGLE_KEYS[number];

export class GrindingController {
  /** Grinding latched on (Settings → "Press to toggle") */
  private grindLatched = false;
  private rumbleTimer = 0;
  private endLiftCooldown = 0;
  private sweetSpotCooldown = 0;
  private chatterCooldown = 0;
  private overgrindCooldown: number = 0;
  /** Stones went over OVERHEAT this stretch (so the combo only breaks once per overheat) */
  overheated = false;
  private wasGrinding = false;
  private strikeCooldown = 0;
  /** Seconds the stones have been down (the switch warning needs time to be seen) */
  private grindingFor = 0;
  /** Coaching timers: grinding off the humps / too fast over deep ones */
  private offTargetTime = 0;
  private shallowSpeedTime = 0;
  /** When the section-can't-improve check last ran (it scans every point) */
  private excessCheckTimer = 0;

  // ---- Driving assists ----
  /** Cruise / back-up autopilot, or null when the player drives */
  private autopilot: Autopilot | null = null;
  /** playTime of the last W tap (for the double tap) */
  private lastWTap = -99;
  /** After the autopilot stops, a still-held W does nothing until it's released */
  private wWaitRelease = false;

  // ---- Grinding both ways (rules in game/turning.ts) ----
  /** Which way the stones cut: 1 = forward, -1 = backward */
  private cutDir: CutDir = 1;
  /**
   * The section you're working on: where the stones came down, until you've
   * cut well into another one. Turning around comes back to this one, even
   * if you rolled a few metres past its end.
   */
  private home = -1;
  /** Turning around right now: stones up, the train braking and pulling away the other way */
  private turn: TurnPlan | null = null;
  /** The player wants the stones down (SPACE held, or latched on), even if they're up for a turn */
  private stonesWanted = false;
  /** Finished a section while grinding backward: stones stay up until SPACE is pressed again */
  private waitRelease = false;
  /** S was already held (for backing up) when the stones came down: it's not "slower" until let go */
  private sWaitRelease = false;

  // ---- Stone controls ----
  /** Seconds each angle key has been held, and the part-degree not yet clicked */
  private angleHeld: Record<AngleKey, number> = { q: 0, e: 0, u: 0, o: 0 };
  private angleCarry: Record<AngleKey, number> = { q: 0, e: 0, u: 0, o: 0 };
  /** Keeps the detent ticks from turning into a buzz on a fast sweep */
  private tickCooldown = 0;
  /** Linked stones: the section where the right rail was last nudged on its own (-1 = none) */
  private offsetSection = -1;
  private linkHintCooldown = 0;
  /** "Rails re-linked" is worth saying once per job, not after every section */
  private relinkSaid = false;
  private linkHintTimer = 0;

  // Throttle for expensive geometry rebuilds
  private _rebuildTimer: number = 0;
  private _rebuildInterval: number = 0.15; // rebuild meshes at most ~7x/sec

  // Pre-allocated temp objects to avoid per-frame garbage
  private _tmpVec = new THREE.Vector3();
  private _tmpVec2 = new THREE.Vector3();
  private _tmpVec3 = new THREE.Vector3();
  private _tmpQuat = new THREE.Quaternion();
  private _tmpMat = new THREE.Matrix4();
  private _worldUp = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {}

  /**
   * Highest speed allowed right now because of slow orders: the limit itself
   * inside one, and ahead of one, the fastest speed that can still brake down
   * to the limit by the time the grinder reaches it (v² = limit² + 2·brake·distance).
   */
  private slowOrderSpeedLimit(limit: number, brake: number): number {
    const g = this.game;
    const slowOrder = g.session.segmentSlowOrder;
    const pos = g.grinderPosition;
    const slowAt = (d: number) => {
      const s = g.track.getSectionIndex(d);
      return s >= 0 && s < slowOrder.length && slowOrder[s];
    };
    if (slowAt(pos)) return limit;
    // Look ahead in the direction of travel, up to the longest braking distance
    const dir = g.grinderSpeed < 0 ? -1 : 1;
    const lookAhead = (30 * 30) / (2 * brake);
    for (let ahead = 1; ahead <= lookAhead; ahead += 1) {
      if (slowAt(pos + dir * ahead)) return approachSpeedLimit(limit, brake, ahead);
    }
    return Infinity;
  }

  /** Top reversing speed: half the forward top speed, but a slow order's limit isn't halved again */
  private reverseLimit(maxSpeed: number, slowOrderLimit: number): number {
    return slowOrderLimit <= maxSpeed ? maxSpeed : maxSpeed / 2;
  }

  /** A new job: tips that show once per job can show again */
  startJob(): void {
    this.relinkSaid = false;
    this.resetDriving();
  }

  /** The train was put somewhere else (new job, section retry): forget any turn or cruise in progress */
  resetDriving(): void {
    this.cutDir = 1;
    this.home = -1;
    this.turn = null;
    this.dropAfterTurn = false;
    this.autopilot = null;
    this.waitRelease = false;
  }

  /** Is the autopilot driving (cruising, or backing up)? For the status readout */
  get cruising(): boolean { return !!this.autopilot; }

  /** Which way the stones cut: 1 = forward, -1 = backward */
  get direction(): CutDir { return this.cutDir; }

  /** Stones up for a moment while the train turns around (they drop again by themselves) */
  get turning(): boolean { return !!this.turn; }

  /**
   * Is turning around worth suggesting right now (for the prompt bar)?
   * Grinding: near the end of an unfinished section, or just past it.
   * Stones up: when there's a started section to line up on again.
   */
  get turnUseful(): boolean {
    const g = this.game;
    if (this.turn) return false;
    const plan = this.planTurn(g.isGrinding);
    if (!plan) return false;
    const pos = g.grinderPosition;
    const here = g.track.getSectionIndex(pos);
    if (plan.section !== here) return true;
    const { from, to } = this.workable(here);
    if (g.isGrinding) return (this.cutDir > 0 ? to - pos : pos - from) < 6;
    // (already lined up: nothing to suggest)
    if (Math.abs(pos - plan.entry) < 1) return false;
    return Math.abs(g.grinderSpeed) < 3 && (pos - from > 4 || g.session.passMetres[here] > 0);
  }

  /** Driving, car placement, stone controls and camera keys */
  handleGrinderMovement(dt: number): void {
    const g = this.game;
    const s = g.session;
    const input = g.input;
    // Slow order enforcement: 2 m/s (~4.5 mph) in damaged sections. Like a real
    // train, the grinder starts braking *before* the slow order, so that it is
    // already down to the limit when it gets there.
    // 10 mph, as the boards and the track map say (the play-test found it was
    // really 4.5 mph, which made crossing finished ground a crawl)
    const SLOW_ORDER_SPEED = 4.47;
    const SLOW_ORDER_BRAKE = 10; // m/s²
    // (plan the approach with 20% braking in reserve, so it never arrives too fast)
    const slowOrderLimit = this.slowOrderSpeedLimit(SLOW_ORDER_SPEED, SLOW_ORDER_BRAKE * 0.8);

    // While grinding, auto-speed is handled in handleGrinding
    // While not grinding: the autopilot drives (cruise / back up), or the player does
    this.updateAutopilotKeys();
    if (!g.isGrinding) {
      // SHIFT = fast-travel (3x speed) when not grinding. The autopilot always
      // travels fast (it brakes for slow orders and work crews by itself).
      const noFast = s.mods.includes('noFastTravel');
      const fastTravel = (input.isKeyDown('shift') || !!this.autopilot) && !noFast;
      if (fastTravel && Math.abs(g.grinderSpeed) > 10.5) s.usedFastTravel = true;
      const speedMult = fastTravel ? 3.0 : 1.0;
      // Fast travel raises the top speed, but never the slow-order limit
      const maxSpeed = Math.min(10 * speedMult * s.machine.driveSpeed, slowOrderLimit);
      const accel = 5 * speedMult, friction = 3;
      // Controller triggers: how far they're squeezed sets the speed to aim for
      const throttle = input.analog.throttle;

      if (this.turn) {
        this.driveTurn(dt, maxSpeed);
      } else if (this.autopilot) {
        this.driveAutopilot(dt, maxSpeed, this.reverseLimit(maxSpeed, slowOrderLimit), accel, SLOW_ORDER_BRAKE);
      } else if (throttle !== 0) {
        const want = throttle > 0 ? throttle * maxSpeed : throttle * this.reverseLimit(maxSpeed, slowOrderLimit);
        g.grinderSpeed = want > g.grinderSpeed
          ? Math.min(want, g.grinderSpeed + accel * dt) : Math.max(want, g.grinderSpeed - accel * dt);
      } else if (this.wWaitRelease) {
        // Just arrived by autopilot with W still held: coast to rest, don't drive on
        if (g.grinderSpeed > 0) g.grinderSpeed = Math.max(0, g.grinderSpeed - friction * dt);
        else if (g.grinderSpeed < 0) g.grinderSpeed = Math.min(0, g.grinderSpeed + friction * dt);
      } else if (input.isKeyDown('w') || input.isKeyDown('arrowup')) {
        g.grinderSpeed = Math.min(maxSpeed, g.grinderSpeed + accel * dt);
      } else if (input.isKeyDown('s') || input.isKeyDown('arrowdown')) {
        // Reversing: half the top speed, but never below a slow order's limit
        g.grinderSpeed = Math.max(-this.reverseLimit(maxSpeed, slowOrderLimit), g.grinderSpeed - accel * dt);
      } else {
        if (g.grinderSpeed > 0) g.grinderSpeed = Math.max(0, g.grinderSpeed - friction * dt);
        else if (g.grinderSpeed < 0) g.grinderSpeed = Math.min(0, g.grinderSpeed + friction * dt);
      }
      // Too fast for the limit (e.g. coasting toward a slow order)? Brake firmly down to it.
      if (g.grinderSpeed > maxSpeed) {
        g.grinderSpeed = Math.max(maxSpeed, g.grinderSpeed - SLOW_ORDER_BRAKE * dt);
      } else if (g.grinderSpeed < -this.reverseLimit(maxSpeed, slowOrderLimit)) {
        g.grinderSpeed = Math.min(-this.reverseLimit(maxSpeed, slowOrderLimit), g.grinderSpeed + SLOW_ORDER_BRAKE * dt);
      }
    }

    // Held for the welders at a broken rail: no moving until it's fixed
    if (g.events.weldTimer >= 0) g.grinderSpeed = 0;
    g.grinderPosition += g.grinderSpeed * dt;
    // Clamp so entire consist stays on track (crew car at offset +67 is the longest)
    const maxPos = g.trackLength - 75;
    const minPos = 0;
    g.grinderPosition = Math.max(minPos, Math.min(maxPos, g.grinderPosition));

    // Gradual slowdown near track ends (brake feel, not abrupt wall)
    // (only when heading toward that end: reversing away from it must work,
    // or the grinder could never leave the end of the track)
    const endProximity = g.grinderSpeed > 0 ? maxPos - g.grinderPosition
      : g.grinderSpeed < 0 ? g.grinderPosition - minPos : Infinity;
    if (endProximity < 20) {
      const brakeFactor = Math.max(0.05, endProximity / 20);
      g.grinderSpeed *= brakeFactor;
    }

    // Position each car using front/rear bogie (wheel truck) positions.
    // Real train cars sit on two bogies. The car body spans between them
    // and its orientation is determined by the line connecting the bogies.
    // This naturally produces gentle rotation through curves — a long car
    // on a wide curve barely rotates, while a short car on a tight curve
    // rotates more, exactly like reality.
    g.grinder.group.position.set(0, 0, 0);
    g.grinder.group.quaternion.identity();

    const clampDist = (d: number) => Math.max(0.1, Math.min(g.trackLength - 0.1, d));

    for (const car of g.grinder.cars) {
      const centerDist = g.grinderPosition + car.offset;
      const frontBogie = g.track.getTrackPoint(clampDist(centerDist + car.halfLength));
      const rearBogie = g.track.getTrackPoint(clampDist(centerDist - car.halfLength));

      car.group.position.lerpVectors(rearBogie.position, frontBogie.position, 0.5);

      // Reuse pre-allocated temp objects (no per-frame garbage)
      const fwd = this._tmpVec.subVectors(frontBogie.position, rearBogie.position).normalize();
      const right = this._tmpVec2.crossVectors(this._worldUp, fwd).normalize();
      const up = this._tmpVec3.crossVectors(fwd, right).normalize();

      const avgBank = (frontBogie.bank + rearBogie.bank) * 0.5;
      if (Math.abs(avgBank) > 0.001) {
        this._tmpQuat.setFromAxisAngle(fwd, avgBank);
        right.applyQuaternion(this._tmpQuat);
        up.applyQuaternion(this._tmpQuat);
      }

      car.group.quaternion.setFromRotationMatrix(this._tmpMat.makeBasis(right, up, fwd));
    }

    // A stuck hydraulic arm freezes that rail's angle until it's repaired
    const armStuck = (rail: 'left' | 'right') => !!s.fault?.active && s.fault.kind === 'arm' && s.fault.rail === rail;
    const angleL = g.stoneAngle.left, angleR = g.stoneAngle.right;
    this.handleStoneControls(dt);

    if (armStuck('left')) g.stoneAngle.left = angleL;
    if (armStuck('right')) g.stoneAngle.right = angleR;
    // Station platforms leave less room to tilt the stones
    if (g.events.atPlatform) {
      // Only toward the field side (+), where the platform edge is: the gauge
      // side is free. (Limiting both ways made gauge-corner damage beside a
      // platform impossible to reach; the play-test bot ground one section
      // for 25 minutes there.)
      g.stoneAngle.left = Math.min(PLATFORM_TILT, g.stoneAngle.left);
      g.stoneAngle.right = Math.min(PLATFORM_TILT, g.stoneAngle.right);
    }
    // Update stone panel UI
    g.hud.updateStonePanel();

    // Camera
    if (input.wasKeyPressed('1')) { g.camera.angle = 'chase';}
    if (input.wasKeyPressed('2')) { g.camera.angle = 'side';}
    if (input.wasKeyPressed('3')) { g.camera.angle = 'cab';}
    if (input.wasKeyPressed('4')) { g.camera.angle = 'overview';}
    if (input.wasKeyPressed('5')) { g.camera.angle = 'grind';}
    if (input.wasKeyPressed('6')) { g.camera.angle = 'director';}
    // Gamepad (Y): cycle through the camera views
    if (input.wasKeyPressed('camnext')) {
      const views = ['chase', 'side', 'cab', 'overview', 'grind', 'director'] as const;
      g.camera.angle = views[(views.indexOf(g.camera.angle) + 1) % views.length];
    }
  }

  /**
   * Each frame: lower/raise the stones (SPACE), remove metal from the rail
   * under the grinder, track heat / over-grinding / passes, and complete
   * sections when they pass. Tuning numbers live in game/rules.ts.
   */
  handleGrinding(dt: number): void {
    const g = this.game;
    const s = g.session;
    const input = g.input;
    const sectionIndex = g.track.getSectionIndex(g.grinderPosition);
    const visualSegIndex = g.track.getSegmentIndex(g.grinderPosition);

    if (getSettings().grindMode === 'toggle') {
      if (input.wasKeyPressed(' ')) this.grindLatched = !this.grindLatched;
      g.isGrinding = this.grindLatched;
    } else {
      g.isGrinding = input.isKeyDown(' ');
    }
    this.stonesWanted = g.isGrinding;
    if (!g.isGrinding) { // let go: no turn, just coast
      this.waitRelease = false;
      this.turn = null;
      this.dropAfterTurn = false;
    }
    // Turning around, done here (see leaveFinished), or held by the welders at a
    // broken rail (standing still would grind a hole in one spot): stones up
    if (this.turn || this.waitRelease || g.events.weldTimer >= 0) g.isGrinding = false;
    // End of the track: the consist can't creep on, so the stones would cut the
    // same spot forever. Lift them.
    if (g.isGrinding && (this.cutDir > 0 ? g.grinderPosition >= g.trackLength - 75.05 : g.grinderPosition <= 0.05)) {
      g.isGrinding = false;
      this.grindLatched = false;
      if (this.endLiftCooldown <= 0) g.floatingScore.show('END OF TRACK — STONES UP', '#ffcc55');
      this.endLiftCooldown = 4;
    }
    this.endLiftCooldown = Math.max(0, this.endLiftCooldown - dt);
    // Controller: a steady buzz while the stones are down
    if (g.isGrinding && getSettings().rumble) {
      this.rumbleTimer -= dt;
      if (this.rumbleTimer <= 0) {
        this.rumbleTimer = 0.2;
        const p = (g.stonePressure.left + g.stonePressure.right) / 200;
        input.rumble(0.08 + p * 0.2, 0.15 + p * 0.25, 240);
      }
    }
    const avgPressure = (g.stonePressure.left + g.stonePressure.right) / 2;

    // Heat: builds with pressure while grinding (cooling upgrade slows it), cools while lifted
    const heatRate = heatRatePerSec(avgPressure);
    const heatChange = g.isGrinding ? (heatRate > 0 ? heatRate * g.upgrades.heat * STONE_GRADES[g.stoneGrade].heat * s.machine.heat : heatRate) : -COOL_RATE;
    g.stoneHeat = Math.max(0, Math.min(100, g.stoneHeat + heatChange * dt));
    g.overheatWarning = g.stoneHeat > 80;
    this.sweetSpotCooldown = Math.max(0, this.sweetSpotCooldown - dt);
    this.chatterCooldown = Math.max(0, this.chatterCooldown - dt);
    if (g.stoneHeat >= OVERHEAT && !this.overheated) {
      this.overheated = true;
      g.hud.coachMistake('heat');
      s.loseCombo('OVERHEATED');
    } else if (g.stoneHeat < OVERHEAT - 10) {
      this.overheated = false;
    }
    this.overgrindCooldown = Math.max(0, this.overgrindCooldown - dt);

    // Always show where each stone is aimed on the profile displays
    for (const rail of RAILS) {
      this.rendererFor(rail).setStoneContact(
        stoneGrindX(g.stoneAngle[rail]), stoneContactWidth(g.stonePressure[rail]) * g.upgrades.width,
        g.stonePressure[rail], true, g.isGrinding && g.stonePressure[rail] >= STONE_LIFT_PRESSURE);
      this.rendererFor(rail).setPreview(null);
    }

    // The stones on the model follow your settings
    g.grinder.setStones(g.stoneAngle.left, g.stoneAngle.right,
      g.stonePressure.left < STONE_LIFT_PRESSURE, g.stonePressure.right < STONE_LIFT_PRESSURE);
    // Sparks, work lights, contact glow
    g.grindEffects.stoneHeat = g.stoneHeat / 100;
    if (g.isGrinding && !this.wasGrinding) this.stonesDown(sectionIndex);
    g.grindEffects.setState(g.track, g.grinderPosition, g.isGrinding, avgPressure, this.cutDir);
    g.grinder.setGrinding(g.isGrinding);
    if (g.isGrinding && !this.wasGrinding) {
      g.grindEffects.stoneImpact();
      g.camera.shake(0.08);
      if (g.audioReady) g.audio.playStoneDrop();
      if (getSettings().rumble) input.rumble(0.6, 0.3, 120);
    }
    this.wasGrinding = g.isGrinding;

    if (!g.isGrinding) {
      g.audio.stopGrinding();
      this.grindingFor = 0;
      return;
    }

    // AUTO-SPEED: while grinding, the grinder creeps along on its own (forward
    // or backward, see game/turning.ts); the player focuses on angle and pressure
    // W / S set the grinding speed: slower takes more metal off per pass, but costs time
    // (controller: the triggers, smoothly — squeeze harder to change it faster)
    const throttle = input.analog.throttle;
    if (!input.isKeyDown('s') && throttle >= 0) this.sWaitRelease = false;
    if (this.sWaitRelease) {
      // Still holding S from backing up: that's not "grind slower"
    } else if (throttle !== 0) {
      g.grindSpeedSetting = Math.max(1, Math.min(3, g.grindSpeedSetting + 1.5 * throttle * dt));
    } else {
      if (input.isKeyDown('w')) g.grindSpeedSetting = Math.min(3, g.grindSpeedSetting + 1.2 * dt);
      if (input.isKeyDown('s')) g.grindSpeedSetting = Math.max(1, g.grindSpeedSetting - 1.2 * dt);
    }
    // Ease to it: the stones drag the consist down (or it leans in and pulls
    // away) in about a third of a second, instead of jumping between speeds
    g.grinderSpeed += (g.grindSpeedSetting * this.cutDir - g.grinderSpeed) * (1 - Math.exp(-9 * dt));

    // Remove metal from both rails with their individual settings
    const weatherMods = g.world.weatherMods;
    const penalty = heatPenalty(g.stoneHeat);
    const tol = g.targetProfile.tolerance * weatherMods.tolerance;
    let onDefect = 0;          // for the audio: how much excess metal is under the stones
    // Over-grinding is only permanent from Medium contracts up
    const forgiving = g.currentJob?.difficulty === 'Easy';
    let overgrinding = false;
    for (const rail of RAILS) {
      const grindX = stoneGrindX(g.stoneAngle[rail]);
      let depth = removalRatePerSec(g.stonePressure[rail]) * g.upgrades.removal * penalty * dt
        * STONE_GRADES[g.stoneGrade].removal * weatherMods.removal;
      const profile = g.track.getProfile(visualSegIndex, rail);
      // Corrugation punishes heavy pressure: the stone chatters and skips
      if (sectionIndex >= 0 && s.sectionKinds[sectionIndex] === 'corrugation'
          && g.stonePressure[rail] > CHATTER_PRESSURE) {
        depth *= CHATTER_FACTOR;
        if (getSettings().rumble) input.rumble(0.35, 0.7, 60); // the stone skipping
        g.hud.coachMistake('chatter');
        g.audio.onCue?.('[stones chattering]');
        if (this.chatterCooldown <= 0) {
          this.chatterCooldown = 2.5;
          g.floatingScore.show('CHATTER — EASE OFF PRESSURE', '#ffcc44',
            undefined, undefined, 'low');
        }
      }
      // Sweet spot: the stone is centred on this rail's worst hump
      const worst = g.worstZonesFor(profile)[0];
      if (worst && worst.severity > 0 && Math.abs(worst.centerX - grindX) < 2.5 && this.sweetSpotCooldown <= 0) {
        this.sweetSpotCooldown = 0.9;
        if (g.audioReady) g.audio.playSweetSpot();
      }

      // Before cutting: is this stone on a defect? (0 = clean rail, 1 = deep defect)
      const excess = profile.getDeviationAtX(grindX, g.targetProfile) - tol;
      onDefect += Math.max(0, Math.min(1, excess / 0.08)) / RAILS.length;

      // Worn stones cut less (see stone life)
      depth *= g.stoneLife > 30 ? 1 : g.stoneLife > 10 ? 0.7 : 0.4;
      // An overheating stone motor barely turns
      if (s.fault?.active && s.fault.kind === 'motor' && s.fault.rail === rail) depth *= 0.3;
      // First job, opening sections: a safety net — the stone can't cut past the target
      if (g.isFirstJob && sectionIndex >= 0 && sectionIndex < 2
          && profile.getDeviationAtX(grindX, g.targetProfile) < tol * 1.2) depth = 0;
      profile.removeMetalAt(grindX, stoneContactWidth(g.stonePressure[rail]) * g.upgrades.width, depth);
      // Easy contracts: an over-grind still costs (stars, combo, the alarm
      // below) but can't cut so deep that the section can never pass
      if (forgiving) this.limitOvergrind(profile);
      s.totalMetalRemoved += depth;
      // The stones wear as they cut (the hard-cut compound wears slower)
      if (s.features.wearAndHold) g.stoneLife = Math.max(0, g.stoneLife - depth * STONE_WEAR / g.upgrades.removal * (s.crew.mechanic ? 0.7 : 1));

      // Over-grind: went past the target line at the stone centre
      const isOver = depth > 0 && profile.getDeviationAtX(grindX, g.targetProfile) < -tol;
      if (isOver) overgrinding = true;
      if (isOver && this.overgrindCooldown <= 0) {
        this.overgrindCooldown = 1.0;
        if (sectionIndex >= 0) {
          s.segmentDamage[sectionIndex] = Math.max(
            s.segmentDamage[sectionIndex] || 0, profile.countOverground(g.targetProfile));
        }
        this.rendererFor(rail).flashBorder();
        g.camera.shake(0.06);
        g.hud.flashVignette();
        if (getSettings().rumble) input.rumble(0.9, 0.6, 260);
        if (g.audioReady) { g.audio.playOvergrindAlarm(); g.audio.playScreech(); }
        s.loseCombo('OVER-GRIND');
        s.overgrindCount++;
        g.hud.showFailureTip(rail, grindX, profile);
        if (sectionIndex >= 0 && !s.practiced.has(sectionIndex)) s.retryOffer = { sec: sectionIndex, until: g.playTime + 8 };
      }
    }

    s.pressureSum += avgPressure * dt;
    s.grindSeconds += dt;
    // Coaching: grinding a while with the stones nowhere near the humps, or
    // rushing over deep ones
    if (sectionIndex >= 0 && !s.segmentCompleted[sectionIndex]) {
      let off = true, deep = 0;
      for (const rail of RAILS) {
        const z = g.worstZonesFor(g.track.getProfile(visualSegIndex, rail)).find((q) => q.severity > tol);
        if (!z) { off = false; continue; }
        deep = Math.max(deep, z.severity);
        if (Math.abs(z.centerX - stoneGrindX(g.stoneAngle[rail])) < 6) off = false;
      }
      this.offTargetTime = off ? this.offTargetTime + dt : 0;
      if (this.offTargetTime > 2.5) { this.offTargetTime = 0; g.hud.coachMistake('offTarget'); }
      this.shallowSpeedTime = deep > 0.16 && g.grindSpeedSetting > 2.2 ? this.shallowSpeedTime + dt : 0;
      if (this.shallowSpeedTime > 3) { this.shallowSpeedTime = 0; g.hud.coachMistake('speed'); }
    }

    // Stones down over a switch: they strike the points and the frog
    this.strikeCooldown = Math.max(0, this.strikeCooldown - dt);
    this.grindingFor += dt;
    if (g.world.hazards?.onSwitch(g.grinderPosition) && this.strikeCooldown <= 0
        && !fineAllowed(g.playTime, this.grindingFor)) {
      // Stones dropped right onto a switch (no "SWITCH AHEAD" warning yet), or
      // the job only just started: a warning, not a fine
      this.strikeCooldown = 1;
      g.floatingScore.show('SWITCH! LIFT THE STONES (SPACE)', '#ffcc55', undefined, undefined, 'high');
    } else if (g.world.hazards?.onSwitch(g.grinderPosition) && this.strikeCooldown <= 0) {
      this.strikeCooldown = 3;
      g.stoneLife = Math.max(0, g.stoneLife - SWITCH_STRIKE.stoneLife);
      s.jobBonus -= SWITCH_STRIKE.fine;
      s.loseCombo('STONES HIT THE SWITCH');
      g.floatingScore.show(`STONES HIT THE SWITCH  −$${SWITCH_STRIKE.fine}`, '#ff5544', undefined, undefined, 'high');
      g.camera.shake(0.35);
      if (g.audioReady) { g.audio.playScreech(); g.audio.playOvergrindAlarm(); }
      if (getSettings().rumble) input.rumble(1, 1, 450);
    }

    // Hot rail: the steel under each grinding car glows orange, leaving a
    // cooling trail behind the consist (purely visual)
    const heat = (0.5 + avgPressure / 100) * 2.5 * dt;
    for (const carOff of GRIND_CAR_OFFSETS) {
      for (const stoneZ of [-4, 0, 4]) {
        const vi = g.track.getSegmentIndex(g.grinderPosition + carOff + stoneZ);
        if (vi >= 0 && vi < g.track.leftSegments.length) {
          g.track.leftSegments[vi].heatUp(heat);
          g.track.rightSegments[vi].heatUp(heat);
        }
      }
    }

    // How much of this section has been cut since its last pass was counted
    if (sectionIndex >= 0) {
      s.passMetres[sectionIndex] += Math.abs(g.grinderSpeed) * dt;
      // Well into another section: that's the one you're working on now
      if (sectionIndex !== this.home) {
        const { from, to } = this.section(sectionIndex);
        if ((this.cutDir > 0 ? g.grinderPosition - from : to - g.grinderPosition) > OVERSHOOT) this.home = sectionIndex;
      }
    }
    // Count a pass each time the grinder leaves a section while grinding
    if (sectionIndex !== s.lastSectionIndex) {
      this.countPass(s.lastSectionIndex);
      if (s.lastSectionIndex >= 0 && sectionIndex >= 0) {
        // The stones hop over the section joint: a little rhythm to each section
        g.grinder.hopStones();
        if (g.audioReady) g.audio.playStoneDrop();
      }
      s.lastSectionIndex = sectionIndex;
    }

    // Throttled 3D mesh rebuild (ExtrudeGeometry is expensive — ~7x/sec instead of 60)
    this._rebuildTimer += dt;
    if (this._rebuildTimer >= this._rebuildInterval) {
      this._rebuildTimer = 0;
      g.track.rebuildSegment(visualSegIndex, 'left');
      g.track.rebuildSegment(visualSegIndex, 'right');
    }

    // Section scoring only applies inside the scored sections (not lead-in / run-out)
    if (sectionIndex >= 0) {
      s.sectionMaxHeat[sectionIndex] = Math.max(s.sectionMaxHeat[sectionIndex] || 0, g.stoneHeat);
      const accuracy = sectionAccuracy(g.track, g.targetProfile, sectionIndex);
      if (g.audioReady) g.audio.accuracyLift = Math.max(0, Math.min(1, (accuracy - 0.4) / 0.5));
      const progress = sectionProgress(
        s.initialSectionAccuracy[sectionIndex] ?? 0,
        sectionMeanAccuracy(g.track, g.targetProfile, sectionIndex),
        s.segmentCompleted[sectionIndex]);

      // Rust → polished steel as the section approaches passing
      for (const vi of g.track.getSegmentsForSection(sectionIndex)) {
        if (vi < g.track.leftSegments.length) {
          g.track.leftSegments[vi].setGrindProgress(progress);
          g.track.rightSegments[vi].setGrindProgress(progress);
        }
      }
      g.trackMap.updateSegment(sectionIndex, {
        grindProgress: progress, accuracy, slowOrder: s.segmentSlowOrder[sectionIndex],
      });

      // (passes = accurate enough AND no tall hump left: see sectionPasses in rules.ts)
      if (accuracy > COMPLETION_ACCURACY && !s.segmentCompleted[sectionIndex]
          && sectionPasses(accuracy, sectionDeepestHump(g.track, g.targetProfile, sectionIndex), g.targetProfile.tolerance)) {
        // Through the Game: the play-test bot wraps game.completeSegment
        g.completeSegment(sectionIndex, accuracy);
        if (this.cutDir < 0 && !g.jobComplete) this.leaveFinished(sectionIndex);
      }
    }

    this.drawProfiles(visualSegIndex, sectionIndex);

    g.camera.setShake(0.01 + (avgPressure / 100) * 0.02);
    if (g.audioReady) g.audio.startGrinding(avgPressure / 80, onDefect, overgrinding);
    // Spark colour for next frame: blue-white over-grinding, dull red off the hump
    g.grindEffects.sparkMode = overgrinding ? 'over' : onDefect > 0.15 || sectionIndex < 0 ? 'good' : 'off';
    eventBus.emit('grind-contact', { sectionIndex });
  }

  /**
   * Nothing left to grind in this section but it still fails (deeply
   * over-ground): sign it off at one star rather than leave it unfinishable.
   * Runs whether or not the stones are down (the play-test found sections
   * stuck because nobody would grind a section with nothing left to cut).
   */
  checkSignOff(dt: number): void {
    const g = this.game;
    const s = g.session;
    const sec = g.track.getSectionIndex(g.grinderPosition);
    if (sec < 0 || s.segmentCompleted[sec] || (s.segmentPasses[sec] || 0) === 0 && !g.isGrinding) return;
    this.excessCheckTimer += dt;
    if (this.excessCheckTimer < 0.5) return;
    this.excessCheckTimer = 0;
    if (!sectionHasExcess(g.track, g.targetProfile, sec)) {
      g.completeSegment(sec, sectionAccuracy(g.track, g.targetProfile, sec), true);
      if (g.isGrinding && this.cutDir < 0 && !g.jobComplete) this.leaveFinished(sec);
    }
  }

  // -------------------------------------------------------------------------
  // Driving assists: cruise to the next section, turn around for another pass
  // -------------------------------------------------------------------------

  /** Start of a section's stretch of track (m) */
  private sectionStart(sec: number): number {
    return this.game.track.sectionOffset + sec * GAME_SECTION_LENGTH;
  }

  /**
   * Every frame: start or cancel the autopilot from the keys.
   *   double-tap W (or d-pad ↑)  cruise to the next unfinished section
   *   hold W at full speed       cruise too, for as long as W is held
   *   Backspace (or d-pad ↓)     turn around: right here while grinding, or
   *                              line up at the end of the section (stones up)
   *   S, or lowering the stones  cancel (so does W while lining up)
   */
  private updateAutopilotKeys(): void {
    const g = this.game;
    const input = g.input;
    const wDown = input.isKeyDown('w') || input.isKeyDown('arrowup');
    const sDown = input.isKeyDown('s') || input.isKeyDown('arrowdown');
    if (!wDown) this.wWaitRelease = false;

    const ap = this.autopilot;
    if (ap) {
      const lowered = input.wasKeyPressed(' ');
      const cancel = sDown || lowered
        || (ap.kind === 'repeat' && wDown)
        || (!ap.latched && !wDown);
      // Lowered the stones on the way to another pass: roll on, and they drop
      // by themselves once they're over the section
      if (lowered && ap.kind === 'repeat') this.turn = { section: ap.section, dir: ap.dir, entry: ap.stopAt };
      if (cancel) this.autopilot = null;
    }

    if (input.wasKeyPressed('backspace')) { this.turnAround(); return; }
    if (g.isGrinding || this.turn) return;
    const wTapped = input.wasKeyPressed('w') || input.wasKeyPressed('arrowup');
    if (wTapped) {
      if (g.playTime - this.lastWTap < CRUISE_DOUBLE_TAP && !this.autopilot) this.startCruise(true);
      this.lastWTap = g.playTime;
    }
    if (input.wasKeyPressed('cruise') && !this.autopilot) this.startCruise(true);
    // Holding W: once you're at full driving speed, the autopilot takes over
    // the braking so you stop right at the next section's start
    const fullSpeed = 10 * g.session.machine.driveSpeed * 0.95;
    if (wDown && !this.wWaitRelease && !this.autopilot && g.grinderSpeed >= fullSpeed) this.startCruise(false);
  }

  /** Cruise to the next unfinished section (ahead if there is one, else the nearest behind) */
  private startCruise(latched: boolean): void {
    const g = this.game;
    const done = g.session.segmentCompleted;
    const pos = g.grinderPosition;
    const v = Math.max(0, g.grinderSpeed);
    // Already moving: skip a section too close to stop for
    const stopDistance = (v * v) / (2 * AUTOPILOT_BRAKE);
    let target = -1;
    for (let i = 0; i < g.sectionCount; i++) {
      if (!done[i] && this.sectionStart(i) + AUTOPILOT_STOP_INTO > pos + 0.3 + stopDistance) { target = i; break; }
    }
    if (target < 0 && latched) {
      for (let i = g.sectionCount - 1; i >= 0; i--) {
        if (!done[i] && this.sectionStart(i) + AUTOPILOT_STOP_INTO < pos - 0.3) { target = i; break; }
      }
    }
    // Planning (#44): a section the player chose on the track map comes
    // first (ahead, or behind for a double-tap), if there's room to stop
    const chosen = g.trackMap.chosenTarget;
    if (chosen >= 0 && !done[chosen]) {
      const stopAt = this.sectionStart(chosen) + AUTOPILOT_STOP_INTO;
      if (stopAt > pos + 0.3 + stopDistance || (latched && stopAt < pos - 0.3)) target = chosen;
    }
    if (target < 0) {
      if (latched) g.floatingScore.show('NO UNFINISHED SECTION TO CRUISE TO', '#cfe8ff', undefined, undefined, 'low');
      return;
    }
    this.autopilot = { kind: 'cruise', section: target, stopAt: this.sectionStart(target) + AUTOPILOT_STOP_INTO, dir: 1, latched };
    if (latched) g.floatingScore.show(`CRUISING TO SECTION ${target + 1}  (S to stop)`, '#8ad0ff', undefined, undefined, 'low');
  }

  // -------------------------------------------------------------------------
  // Grinding both ways (which way and which section: game/turning.ts)
  // -------------------------------------------------------------------------

  /** A whole section, in metres along the track */
  private section(i: number): Stretch {
    const from = this.sectionStart(i);
    return { from, to: from + GAME_SECTION_LENGTH };
  }

  /** The part of a section that can be ground: a switch takes up its last 5 m */
  private workable(i: number): Stretch {
    const s = this.section(i);
    const sw = this.game.world.hazards?.onSwitch(s.to - 2.5);
    return sw ? { from: s.from, to: sw.from - 0.5 } : s;
  }

  /** What the turn-around key would do right now (null = nothing to go back to) */
  private planTurn(cutting: boolean): TurnPlan | null {
    const g = this.game;
    return planTurn({
      pos: g.grinderPosition, heading: this.cutDir, cutting,
      current: g.track.getSectionIndex(g.grinderPosition), home: this.home,
      done: g.session.segmentCompleted,
      section: (i) => this.section(i), workable: (i) => this.workable(i),
    });
  }

  /** One more pass on a section, if enough of it was cut to call it one */
  private countPass(sec: number): void {
    const s = this.game.session;
    if (sec < 0 || s.passMetres[sec] < MIN_PASS_METRES) return;
    s.segmentPasses[sec]++;
    s.passMetres[sec] = 0;
  }

  /** The stones just came down: which way do they cut, and which section is it? */
  private stonesDown(sec: number): void {
    const g = this.game;
    if (this.dropAfterTurn) {
      this.dropAfterTurn = false; // (the turn already chose the direction)
    } else {
      const open = sec >= 0 && !g.session.segmentCompleted[sec];
      this.cutDir = cutDirection({
        speed: g.grinderSpeed, pos: g.grinderPosition, last: this.cutDir,
        sameSection: sec === this.home, stretch: open ? this.workable(sec) : null,
      });
    }
    if (sec >= 0) this.home = sec;
    this.sWaitRelease = this.cutDir < 0 && (g.input.isKeyDown('s') || g.input.analog.throttle < 0);
  }
  /** The stones are about to drop at the end of a turn */
  private dropAfterTurn = false;

  /**
   * The turn-around key. Grinding (or SPACE held): the stones lift, the train
   * reverses, and they drop again by themselves. Stones up: the autopilot
   * lines up at the nearer end of the section, ready for another pass.
   */
  private turnAround(): void {
    const g = this.game;
    const s = g.session;
    const cutting = this.stonesWanted && !this.waitRelease;
    // (pressed again halfway through a turn: turn back)
    const plan = this.planTurn(cutting);
    if (!plan) {
      const sec = g.track.getSectionIndex(g.grinderPosition);
      if (sec < 0) {
        g.floatingScore.show('NOT ON A SECTION — NOTHING TO GO BACK TO', '#cfe8ff', undefined, undefined, 'low');
        return;
      }
      const ahead = s.segmentCompleted.findIndex((d, i) => !d && i > sec);
      g.floatingScore.show(`SECTION ${sec + 1} IS DONE${ahead >= 0 ? ' — double-tap W to cruise to the next' : ''}`,
        '#7dff8a', undefined, undefined, 'low');
      return;
    }
    this.countPass(plan.section);
    const passes = s.segmentPasses[plan.section] || 0;
    if (cutting) {
      this.autopilot = null;
      this.turn = plan;
      this.cutDir = plan.dir;
      g.floatingScore.show(passes > 0 ? `TURNING AROUND — PASS ${passes + 1}` : 'TURNING AROUND', '#8ad0ff', undefined, undefined, 'low');
      return;
    }
    this.autopilot = { kind: 'repeat', section: plan.section, stopAt: plan.entry, dir: plan.dir, latched: true };
    // (already there: "ready" shows straight away, no need to say both)
    if (Math.abs(plan.entry - g.grinderPosition) < 3) return;
    g.floatingScore.show(passes > 0 ? `LINING UP FOR PASS ${passes + 1}` : `LINING UP ON SECTION ${plan.section + 1}`,
      '#8ad0ff', undefined, undefined, 'low');
  }

  /**
   * Turning around with SPACE held: brake, pull away the other way, and drop
   * the stones once it's rolling at grinding speed over the section. If the
   * train had rolled past the end, it hurries back first.
   */
  private driveTurn(dt: number, maxSpeed: number): void {
    const g = this.game;
    const { dir, section } = this.turn!;
    const { from, to } = this.workable(section);
    const pos = g.grinderPosition;
    // Metres still to go before the stones are over the section
    const gap = Math.max(0, dir > 0 ? from - pos : pos - to);
    const grindSpeed = g.grindSpeedSetting;
    // (v² = grinding speed² + 2 · brake · distance: down to grinding speed right at the edge)
    const want = dir * Math.min(this.crewLimit(dir, maxSpeed), approachSpeedLimit(grindSpeed, TURN_ACCEL, gap));
    const step = TURN_ACCEL * dt;
    g.grinderSpeed = want > g.grinderSpeed ? Math.min(want, g.grinderSpeed + step) : Math.max(want, g.grinderSpeed - step);
    if (gap <= 0 && g.grinderSpeed * dir >= grindSpeed * TURN_DROP_AT) {
      this.turn = null;
      this.dropAfterTurn = true;
    }
  }

  /**
   * A section passed while grinding backward. Carrying on would grind the
   * finished track behind it, so the stones lift. With SPACE still held the
   * train rolls forward to the next section if that one needs work;
   * otherwise it stops, and SPACE has to be pressed again.
   */
  private leaveFinished(sec: number): void {
    const next = sec + 1;
    const g = this.game;
    if (next < g.sectionCount && !g.session.segmentCompleted[next]
        && this.sectionStart(next) - g.grinderPosition <= TURN_REACH) {
      this.turn = { section: next, dir: 1, entry: this.sectionStart(next) + AUTOPILOT_STOP_INTO };
    } else {
      this.waitRelease = true;
      this.grindLatched = false;
    }
    this.cutDir = 1;
  }

  /**
   * The autopilot's driving: as fast as the limits allow, braking early for
   * slow orders (already in maxSpeed), work crews and a broken rail, and
   * stopping exactly at its stop point, inside the section.
   */
  private driveAutopilot(dt: number, maxSpeed: number, reverseMax: number, accel: number, brake: number): void {
    const g = this.game;
    const ap = this.autopilot!;
    const pos = g.grinderPosition;
    let stopAt = ap.stopAt;
    let holdingForWelders = false;
    // A broken rail ahead: stop short of the flag (the welders start when
    // you're stopped), then carry on once it's welded
    const br = g.world.crews?.brokenRail;
    if (br && !br.fixed && stopAt > pos) {
      const flagStop = br.dist - CONSIST_FRONT - 5;
      if (flagStop < stopAt && flagStop > pos - 1) { stopAt = flagStop; holdingForWelders = true; }
    }
    const gap = stopAt - pos;
    const dir = Math.sign(gap) || 1;
    const limit = this.crewLimit(dir, dir > 0 ? maxSpeed : reverseMax);

    // Arrived: stop on the spot
    if (Math.abs(gap) < 0.15 && Math.abs(g.grinderSpeed) < 1.2) {
      g.grinderPosition = stopAt;
      g.grinderSpeed = 0;
      if (holdingForWelders) return; // wait here; the welders take over
      this.autopilot = null;
      // W held right now (hold-to-cruise)? Then it does nothing until it's
      // let go, so the grinder doesn't roll straight on past the stop
      this.wWaitRelease = g.input.isKeyDown('w') || g.input.isKeyDown('arrowup');
      // Ready to grind from here, the way it was lined up
      this.cutDir = ap.dir;
      this.home = ap.section;
      const passes = g.session.segmentPasses[ap.section] || 0;
      g.floatingScore.show(ap.kind === 'repeat'
        ? `READY${passes > 0 ? ` FOR PASS ${passes + 1}` : ''} — hold ${keyLabel(boundKey(getSettings().keymap, ' '))}`
        : `SECTION ${ap.section + 1} — READY TO GRIND`, '#7dff8a', undefined, undefined, 'low');
      return;
    }
    const want = dir * autopilotSpeed(gap, limit);
    g.grinderSpeed = want > g.grinderSpeed
      ? Math.min(want, g.grinderSpeed + (g.grinderSpeed < 0 ? brake : accel) * dt)
      : Math.max(want, g.grinderSpeed - (g.grinderSpeed > 0 ? brake : accel) * dt);
  }

  /** Work crews: `limit`, or slower if needed to be at the crew speed (with a margin) before the consist reaches them */
  private crewLimit(dir: number, limit: number): number {
    const pos = this.game.grinderPosition;
    const safe = WORK_ZONE_SPEED * 0.85;
    for (const c of this.game.world.crews?.crews ?? []) {
      const zoneFrom = c.dist - WORK_ZONE_HALF, zoneTo = c.dist + WORK_ZONE_HALF;
      const front = dir > 0 ? pos + CONSIST_FRONT : pos - CONSIST_REAR;
      const rear = dir > 0 ? pos - CONSIST_REAR : pos + CONSIST_FRONT;
      const passed = dir > 0 ? rear > zoneTo : rear < zoneFrom;
      if (passed) continue;
      const until = dir > 0 ? zoneFrom - front : front - zoneTo;
      limit = Math.min(limit, until <= 0 ? safe : approachSpeedLimit(safe, AUTOPILOT_BRAKE, until));
    }
    return limit;
  }

  // -------------------------------------------------------------------------
  // Stone controls: angle (with detents) and pressure, linked or independent
  // -------------------------------------------------------------------------

  /**
   * How many whole-degree clicks an angle key makes this frame: one click
   * the moment it's pressed, then (after a short pause) repeating clicks
   * that speed up the longer it's held (see detentRate in rules.ts).
   */
  private detentClicks(k: AngleKey, dt: number): number {
    if (!this.game.input.isKeyDown(k)) { this.angleHeld[k] = 0; this.angleCarry[k] = 0; return 0; }
    const first = this.angleHeld[k] === 0;
    this.angleHeld[k] += dt;
    if (first) return 1;
    this.angleCarry[k] += detentRate(this.angleHeld[k]) * dt;
    const clicks = Math.floor(this.angleCarry[k]);
    this.angleCarry[k] -= clicks;
    return clicks;
  }

  /**
   * The angle each rail's stone should be at to sit on its worst hump here
   * (whole degrees), or null when that rail has nothing left to cut.
   */
  private targetAngle(rail: 'left' | 'right'): number | null {
    const g = this.game;
    const profile = g.track.getProfile(g.track.getSegmentIndex(g.grinderPosition), rail);
    const z = g.worstZonesFor(profile).find((q) => q.severity > g.targetProfile.tolerance);
    return z ? Math.round(Math.max(-40, Math.min(40, z.centerX / 0.7))) : null;
  }

  /**
   * Angle and pressure for both stones.
   *
   * Independent (classic): Q/E and A/D set the left rail, U/O and J/L the right.
   * Linked (default for new players): Q/E and A/D set BOTH rails, mirrored
   * (the same angle on each rail reaches the same spot of its head, the
   * gauge corner on both). The right rail's keys still work: they nudge that
   * rail away from the left one, and it re-links when you move on to
   * another section.
   *
   * Keys move the angle in whole-degree clicks ("detents") with a soft tick
   * each, and a different click when the stone lands right on the worst
   * hump. Controller sticks move it smoothly, as far as they're pushed.
   */
  private handleStoneControls(dt: number): void {
    const g = this.game;
    const input = g.input;
    const pad = input.analog;
    const linked = getSettings().linkedStones;
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

    // ---- Angle ----
    // Key clicks this frame (+ = angle up): E/Q for the left rail, U/O for the right
    let clicksL = this.detentClicks('e', dt) - this.detentClicks('q', dt);
    let clicksR = this.detentClicks('u', dt) - this.detentClicks('o', dt);
    // A pushed stick replaces that rail's keys (it also "presses" them on a big push)
    let smoothL = 0, smoothR = 0;
    if (pad.leftX !== 0) { clicksL = 0; smoothL = pad.leftX * DETENT_FAST_RATE * dt; }
    if (pad.rightX !== 0) { clicksR = 0; smoothR = -pad.rightX * DETENT_FAST_RATE * dt; }

    const oldL = g.stoneAngle.left, oldR = g.stoneAngle.right;
    // Clicks land on whole degrees; stick moves are smooth
    const newL = clamp(clicksL !== 0 ? Math.round(oldL) + clicksL : oldL + smoothL, -40, 40);
    let newR = oldR + (linked ? newL - oldL : 0);
    newR = clamp(clicksR !== 0 ? Math.round(newR) + clicksR : newR + smoothR, -40, 40);
    g.stoneAngle.left = newL;
    g.stoneAngle.right = newR;

    // ---- Pressure ----
    const PRESSURE_RATE = 80; // % per second
    let dpL = 0, dpR = 0;
    if (pad.leftY !== 0) dpL = pad.leftY * PRESSURE_RATE * dt;
    else dpL = ((input.isKeyDown('d') ? 1 : 0) - (input.isKeyDown('a') ? 1 : 0)) * PRESSURE_RATE * dt;
    if (pad.rightY !== 0) dpR = pad.rightY * PRESSURE_RATE * dt;
    else dpR = ((input.isKeyDown('l') ? 1 : 0) - (input.isKeyDown('j') ? 1 : 0)) * PRESSURE_RATE * dt;
    const oldPL = g.stonePressure.left;
    g.stonePressure.left = clamp(oldPL + dpL, 0, 100);
    g.stonePressure.right = clamp(g.stonePressure.right + (linked ? g.stonePressure.left - oldPL : 0) + dpR, 0, 100);

    // ---- Linked: the right rail's own keys offset it, until the next section ----
    const sec = g.track.getSectionIndex(g.grinderPosition);
    if (linked) {
      if (clicksR !== 0 || smoothR !== 0 || dpR !== 0) this.offsetSection = sec;
      const offset = Math.abs(g.stoneAngle.right - g.stoneAngle.left) > 0.5
        || Math.abs(g.stonePressure.right - g.stonePressure.left) > 1;
      // (not while coming back to the same section for another pass)
      const comingBack = !!this.turn || this.autopilot?.kind === 'repeat';
      if (offset && !comingBack && !g.isGrinding && sec >= 0 && this.offsetSection >= 0 && sec !== this.offsetSection) {
        g.stoneAngle.right = g.stoneAngle.left;
        g.stonePressure.right = g.stonePressure.left;
        this.offsetSection = -1;
        if (!this.relinkSaid) g.floatingScore.show('Both rails move together again', '#cfe8ff', undefined, undefined, 'low');
        this.relinkSaid = true;
      }
      this.linkedHint(dt, sec);
    }

    // ---- Feel: a tick per click, a "notch" on the target angle ----
    this.tickCooldown = Math.max(0, this.tickCooldown - dt);
    this.angleFeedback('left', oldL, g.stoneAngle.left);
    this.angleFeedback('right', oldR, g.stoneAngle.right);
  }

  /**
   * Tick when the angle passes a whole degree; a firmer click when it lands
   * on the target. The HUD shows a matching little tick mark beside the
   * ANGLE readout (so it can be seen with the sound off, too).
   */
  private angleFeedback(rail: 'left' | 'right', before: number, after: number): void {
    const g = this.game;
    if (Math.round(before) === Math.round(after)) return;
    const target = this.targetAngle(rail);
    const onTarget = target !== null && Math.round(after) === target;
    g.hud.angleTick(rail, onTarget);
    if (!g.audioReady) return;
    if (onTarget) {
      g.audio.uiClick(); // the notch: you're on the worst hump
      this.tickCooldown = 0.06;
    } else if (this.tickCooldown <= 0) {
      g.audio.uiHover(); // a soft tick
      this.tickCooldown = 0.045;
    }
  }

  /** Linked stones: say so when the two rails need noticeably different angles */
  private linkedHint(dt: number, sec: number): void {
    const g = this.game;
    this.linkHintCooldown = Math.max(0, this.linkHintCooldown - dt);
    this.linkHintTimer += dt;
    if (this.linkHintTimer < 0.5) return; // (it scans the profiles: twice a second is plenty)
    this.linkHintTimer = 0;
    if (this.linkHintCooldown > 0 || sec < 0 || g.session.segmentCompleted[sec]) return;
    const wantL = this.targetAngle('left'), wantR = this.targetAngle('right');
    if (wantL === null || wantR === null) return;
    const split = Math.abs(wantL - wantR);
    const have = Math.abs(g.stoneAngle.left - g.stoneAngle.right);
    if (split > LINKED_SPLIT_HINT && have < split / 2) {
      this.linkHintCooldown = 20;
      const km = getSettings().keymap;
      const k = (a: string) => keyLabel(boundKey(km, a));
      g.floatingScore.show(`RAILS DIFFER: right wants ${wantR > wantL ? '+' : ''}${wantR - wantL}° — nudge it with ${k('u')}/${k('o')}`,
        '#8ad0ff', undefined, undefined, 'low');
    }
  }

  /**
   * Easy contracts: stop the rail from being cut deeper than the "still
   * passes" limit (OVERGRIND_ALLOWANCE × tolerance below the target, with a
   * small margin), so an over-grind costs score but never ruins a section.
   */
  private limitOvergrind(profile: RailProfile): void {
    const target = this.game.targetProfile;
    const floor = target.tolerance * OVERGRIND_ALLOWANCE * 0.9;
    let changed = false;
    const n = Math.min(profile.points.length, target.points.length);
    for (let i = 0; i < n; i++) {
      // (y grows as metal comes off: deviation = target − current)
      if (target.points[i].y - profile.points[i].y < -floor) {
        profile.points[i].y = target.points[i].y + floor;
        changed = true;
      }
    }
    if (changed) profile.markChanged();
  }

  /** The profile display for a rail */
  private rendererFor(rail: 'left' | 'right'): ProfileRenderer {
    return rail === 'left' ? this.game.profileRenderer : this.game.profileRendererRight;
  }

  /** Redraw both rail profile displays for the given visual segment */
  drawProfiles(visualSegIndex: number, sectionIndex: number): void {
    const g = this.game;
    const s = g.session;
    const dmg = s.segmentDamage[sectionIndex] || 0;
    const passes = s.segmentPasses[sectionIndex] || 0;
    for (const rail of RAILS) {
      const profile = g.track.getProfile(visualSegIndex, rail);
      const renderer = this.rendererFor(rail);
      renderer.setWorstZones(g.worstZonesFor(profile));
      renderer.setSegmentInfo(dmg, passes);
      if (rail === 'left') g.hud.showDefectHint(sectionIndex);
      renderer.draw(profile, g.targetProfile);
    }
  }
}
