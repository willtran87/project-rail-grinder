/**
 * GrindEffects - All the visual spectacle around the grinder:
 *   - spark streaks from all 64 stones (16 per grinding car, 8 per rail)
 *   - white-hot contact patches where each stone meets the rail
 *   - a warm glow pool on the ballast under each grinding car
 *   - 2 work lights that follow the consist; while grinding the middle one
 *     drops under the cars and carries the spark glow (lights the undersides)
 *   - dust, ballast chips and water mist
 *   - celebrations: section fountains and the block-on-target bloom pulse
 *
 * Purely cosmetic: the actual metal removal happens in Game.handleGrinding.
 */

import { GrindSpray } from './GrindSpray';
import * as THREE from 'three';
import { SparkSystem, CONTACT_SLOTS } from './SparkSystem';
import { GrindContact } from './GrindContact';
import { DustSystem } from './DustSystem';
import { GlowPool } from './GlowPool';
import { STONE_X, STONE_Z } from '../world/RailGrinder';
import { getSettings } from '../core/settings';
import type { RailTrack } from '../rail/RailTrack';

/** Car offsets (m from grinderPosition) of the four grinding cars */
export const GRIND_CAR_OFFSETS = [-12, 0, 12, 24];
/** Stones per grinding car: 8 along the car × 2 rails */
const STONES_PER_CAR = STONE_Z.length * 2;
/**
 * Work lights: cab floodlight, and one wide light over the middle of the four
 * grinding cars. (Every light costs a little on every lit pixel of the whole
 * scene, and the glow pools fake the rest, so two lights are enough.)
 */
const LIGHT_OFFSETS = [-42, 6];
const LIGHT_RANGE = [8, 24];
/** How much the block-on-target pulse adds to the bloom strength at its peak */
const BLOOM_PULSE = 0.55;

type EmitPoint = { position: THREE.Vector3; forward: THREE.Vector3; right: THREE.Vector3; side: number };

export class GrindEffects {
  private sparks: SparkSystem;
  private contact: GrindContact;
  private dust: DustSystem;
  private pools: GlowPool;
  /** 0..1 stone heat, set by Game each frame (hotter = longer, brighter sparks) */
  stoneHeat = 0;
  /** 0..1 how hot the combo is: thicker, brighter, longer sparks */
  comboBoost = 0;
  private _dustAmount = 1;
  /**
   * 0..1 graphics-quality amount (Game sets it from the preset's dustAmount:
   * High 1, Medium 0.5, Low 0.25). Scales the dust AND the spark budget.
   */
  get dustAmount(): number { return this._dustAmount; }
  set dustAmount(v: number) {
    this._dustAmount = v;
    this.sparks.setQuality(v);
  }
  private _dustOrigin = new THREE.Vector3();
  private _dustDrift = new THREE.Vector3();
  private lights: THREE.PointLight[] = [];
  private _burstPos = new THREE.Vector3();
  // Pre-allocated emit points (avoids creating vectors every frame):
  // one per stone, car by car, left/right rail alternating
  private emitPool: EmitPoint[] = [];
  /** How the cut is going (sets spark colour): on target, off the hump, over-grinding */
  sparkMode: 'good' | 'off' | 'over' = 'good';
  /** Ballast chips and water mist under the stones */
  readonly spray = new GrindSpray();
  private lastDt = 1 / 60;
  private grinding = false;
  /** 1 right after a block hits target, decays to 0 (see celebrateBlock) */
  private pulse = 0;
  /** The bloom pass to pulse (attachBloom), and how much we've added to it */
  private bloom: { strength: number } | null = null;
  private bloomAdded = 0;
  private bloomWritten = NaN;

  constructor(scene: THREE.Scene) {
    this.sparks = new SparkSystem();
    scene.add(this.sparks.streaks, this.sparks.heads);

    this.dust = new DustSystem();
    scene.add(this.dust.points);

    this.contact = new GrindContact();
    scene.add(this.contact.group);

    this.pools = new GlowPool(GRIND_CAR_OFFSETS.length);
    scene.add(this.pools.mesh);

    this.spray.addTo(scene);

    for (let i = 0; i < LIGHT_OFFSETS.length; i++) {
      const light = new THREE.PointLight(0xff8833, 0, LIGHT_RANGE[i]);
      scene.add(light);
      this.lights.push(light);
    }

    for (let i = 0; i < GRIND_CAR_OFFSETS.length * STONES_PER_CAR; i++) {
      this.emitPool.push({ position: new THREE.Vector3(), forward: new THREE.Vector3(), right: new THREE.Vector3(), side: i % 2 ? 1 : -1 });
    }
  }

  /**
   * Let celebrateBlock() pulse the bloom (glow) pass. Call once after
   * creating, with Engine.bloom. Without it the pulse just flares the sparks.
   */
  attachBloom(bloom: { strength: number } | null): void {
    this.bloom = bloom;
    this.bloomAdded = 0;
    this.bloomWritten = NaN;
  }

  /**
   * A 5 m block of rail just reached its target profile: a quick flare of
   * the sparks and glow pools, a little fountain from every grinding car, and
   * a short bloom pulse. Cheap; safe to call several times a second.
   * Respects Settings → Reduced flashing (no bloom pulse, gentle flare).
   * @param strength 0.5 (just made it) .. 1.5 (spot on)
   */
  celebrateBlock(strength = 1): void {
    const s = THREE.MathUtils.clamp(strength, 0.3, 2);
    this.pulse = Math.max(this.pulse, Math.min(1, s));
    if (!this.grinding) return;
    const n = Math.round(10 * s * (0.5 + this._dustAmount * 0.5));
    for (let c = 0; c < GRIND_CAR_OFFSETS.length; c++) {
      for (let r = 0; r < 2; r++) {
        // a random stone on each rail of each car
        const k = c * STONES_PER_CAR + Math.floor(Math.random() * STONE_Z.length) * 2 + r;
        this.sparks.burst(this.emitPool[k].position, n, 0.8);
      }
    }
  }

  /** "In the groove" wanted (setFlow), and the eased 0..1 amount the sparks use */
  private flowTarget = 0;
  private flowAmount = 0;

  /**
   * "In the groove" (#43): on-target sparks turn gold. Fades in over about a
   * second and back out a little faster, so it never pops.
   */
  setFlow(on: boolean): void {
    this.flowTarget = on ? 1 : 0;
  }

  /** Animate particles and glow — call every frame */
  update(dt: number): void {
    this.lastDt = dt;
    const flowRate = this.flowTarget > this.flowAmount ? 1.2 : 2.5;
    this.flowAmount += (this.flowTarget - this.flowAmount) * Math.min(1, dt * flowRate);
    this.sparks.flow = this.flowAmount < 0.01 ? 0 : this.flowAmount;
    this.spray.update(dt);
    this.sparks.update(dt);
    this.dust.update(dt);
    this.contact.update(dt);

    // Block pulse: fast decay (~0.4 s) — and the bloom rides on it
    this.pulse *= Math.exp(-dt * 5.5);
    if (this.pulse < 0.003) this.pulse = 0;
    if (this.bloom) {
      const want = getSettings().reducedFlashing ? 0 : this.pulse * BLOOM_PULSE;
      // DayNightCycle sets the bloom strength every frame (before this runs).
      // If it's still what we left last frame, nobody reset it: take our old
      // extra off first. Either way the pulse sits on top, and nothing is
      // left behind once it has faded.
      const now = this.bloom.strength;
      const base = now === this.bloomWritten ? now - this.bloomAdded : now;
      this.bloom.strength = base + want;
      this.bloomWritten = this.bloom.strength;
      this.bloomAdded = want;
    }

    // The grind-area light also carries the spark and contact glow. While
    // they flare it sits low, under the decks, so the ballast, the stone
    // carriages and the car undersides all light up orange.
    const flare = this.sparks.sparkLight.intensity + this.contact.contactLight.intensity;
    const light = this.lights[1];
    light.intensity = this.workIntensity + flare * (0.45 + this.pulse * 0.8);
    light.position.y = this.workY - Math.min(1.7, flare * 0.25);

    if (!this.grinding) this.pools.fade(dt);
    this.pools.commit();
  }
  /** Grind-area work light before the spark / contact glow is added */
  private workIntensity = 0;
  private workY = 0;

  /**
   * Section-complete celebration: little spark fountains rippling along both
   * rails of the finished section, one after another (start → end).
   */
  celebrate(track: RailTrack, startDist: number, endDist: number, strength = 1): void {
    // strength: 0.6 (1 star) … 2 (perfect pass) — more and bigger fountains
    const FOUNTAINS = Math.round(8 * Math.min(1.5, strength));
    const perFountain = Math.round(14 * strength);
    for (let i = 0; i < FOUNTAINS; i++) {
      const d = startDist + ((i + 0.5) / FOUNTAINS) * (endDist - startDist);
      setTimeout(() => {
        const tp = track.getTrackPoint(d);
        for (const side of [-1, 1]) {
          this._burstPos.copy(tp.position).addScaledVector(tp.right, side * STONE_X);
          this.sparks.burst(this._burstPos, perFountain);
        }
      }, i * 70);
    }
  }

  /**
   * Match the dust (and the spark glow dots) to the scene lighting and screen size.
   * @param light - roughly the colour of the ambient light right now
   * @param pixelScale - render height / (2·tan(fov/2)), for correct puff sizes
   */
  setDustLook(light: THREE.Color, pixelScale: number, darkness = 0): void {
    this.dust.setColor(light);
    // Bright daylight makes pale dust look like solid white walls: thin it out
    this.dust.opacity = 0.4 + 0.6 * darkness;
    this.dust.setScale(pixelScale);
    this.sparks.setPixelScale(pixelScale);
    this.darkness = darkness;
  }
  private darkness = 0;

  /** The stones hit the rail: a burst of sparks under every grinding car */
  stoneImpact(): void {
    for (let c = 0; c < GRIND_CAR_OFFSETS.length; c++) {
      for (let r = 0; r < 2; r++) this.sparks.burst(this.emitPool[c * STONES_PER_CAR + 6 + r].position, 8, 0.6);
    }
  }

  /** A small shower of welding sparks at a point (broken-rail repair) */
  weldSparks(at: THREE.Vector3): void {
    this.sparks.burst(at, 6);
  }

  /** Stop sparks and glow immediately (e.g. on restart) */
  stop(): void {
    this.grinding = false;
    this.sparks.stopEmitting();
    this.contact.setInactive();
    this.spray.stop();
  }

  /**
   * Position effects for this frame.
   * @param grinding - stones down?
   * @param avgPressure - 0..100, drives spark density and light flicker
   */
  setState(track: RailTrack, grinderPosition: number, grinding: boolean, avgPressure: number): void {
    const len = track.totalLength;
    const clamp = (d: number) => Math.max(0.1, Math.min(len - 0.1, d));
    // Reduced flashing: keep the glow, lose the random flicker
    const flicker = getSettings().reducedFlashing ? 0.2 : 1;

    // Work lights follow the consist; steady when idle, flickering while grinding
    for (let li = 0; li < this.lights.length; li++) {
      const tp = track.getTrackPoint(clamp(grinderPosition + LIGHT_OFFSETS[li]));
      this.lights[li].position.copy(tp.position);
      this.lights[li].position.y += 2.5;
      const intensity = li === 0 ? 4
        : grinding ? (avgPressure / 50) * (2.2 + (Math.random() - 0.5) * 1.4 * flicker + 0.7) : 2.2;
      if (li === 1) { this.workIntensity = intensity; this.workY = this.lights[li].position.y; }
      else this.lights[li].intensity = intensity;
    }

    if (!grinding) {
      this.stop();
      return;
    }
    this.grinding = true;

    // One spark source per stone, on the rail head under it. One track
    // lookup per stone position serves both rails.
    let i = 0;
    for (const carOff of GRIND_CAR_OFFSETS) {
      for (const stoneZ of STONE_Z) {
        const tp = track.getTrackPoint(clamp(grinderPosition + carOff + stoneZ));
        for (let r = 0; r < 2; r++) {
          const ep = this.emitPool[i++];
          ep.position.copy(tp.position).addScaledVector(tp.right, ep.side * STONE_X);
          ep.forward.copy(tp.forward);
          ep.right.copy(tp.right);
        }
      }
    }
    const p = avgPressure / 50;
    const sparkIntensity = p * (this.sparkMode === 'off' ? 0.5 : 1) * (1 + this.comboBoost * 0.9) * (1 + this.pulse * 0.8);
    this.sparks.setEmitPoints(this.emitPool, sparkIntensity, Math.max(this.stoneHeat, this.comboBoost * 0.7, this.pulse));
    this.sparks.mode = this.sparkMode;
    // White-hot patch under every stone (brighter with pressure and heat)
    this.sparks.setContactGlow(this.emitPool, CONTACT_SLOTS, 0.55 + p * 0.3 + this.stoneHeat * 0.3 + this.pulse * 0.8);

    // Glow pool on the ballast under each grinding car (stronger at night,
    // where it matters; by day it's a subtle warm tint)
    const poolBase = (0.15 + 0.6 * this.darkness) * Math.min(1.6, p) * (this.sparkMode === 'off' ? 0.6 : 1);
    for (let c = 0; c < GRIND_CAR_OFFSETS.length; c++) {
      const tp = track.getTrackPoint(clamp(grinderPosition + GRIND_CAR_OFFSETS[c]));
      const target = poolBase * (1 + (Math.random() - 0.5) * 0.35 * flicker) * (1 + this.pulse * 1.2);
      this.pools.set(c, tp.position, tp.forward, target, this.lastDt);
    }

    // Dust: each grinding car occasionally puffs a cloud off a rail.
    // More pressure = more dust. It lags behind as the consist moves on.
    const dustChance = 0.25 * p * this._dustAmount;
    for (let c = 0; c < GRIND_CAR_OFFSETS.length; c++) {
      if (Math.random() > dustChance) continue;
      const ep = this.emitPool[c * STONES_PER_CAR + Math.floor(Math.random() * STONES_PER_CAR)];
      this._dustOrigin.copy(ep.position).addScaledVector(ep.right, ep.side * 0.3);
      this._dustOrigin.y += 0.1;
      this._dustDrift.copy(ep.forward).multiplyScalar(-0.4).addScaledVector(ep.right, ep.side * 0.5);
      this.dust.emit(this._dustOrigin, this._dustDrift);
    }

    this.spray.emit(this.lastDt, this.emitPool, avgPressure);

    // Contact light (and the trail of ground markers) at the centre of the grinding section
    const centre = track.getTrackPoint(clamp(grinderPosition + 6));
    this.contact.setActive(centre.position, avgPressure);
  }
}
