/**
 * RailSegment - One 5 m stretch of one rail, with dramatic visual state changes.
 *
 * THREE VISUAL STATES:
 * 1. DAMAGED (default): Dark rusty brown with red/orange emissive glow
 *    showing defect severity. The worse the damage, the more it glows.
 * 2. GRINDING: Transitions from damaged to polished with sparkling effect.
 * 3. COMPLETE: Gleaming polished silver with a brief bright flash.
 *
 * The visual transformation IS the core game feedback — the player
 * should see the rail change from ugly glowing rust to beautiful steel.
 *
 * PERFORMANCE: a segment has no mesh or material of its own. All segments are
 * drawn together by RailBatch (one draw call); a segment just works out its
 * colours and writes them into the batch. Segments that are cooling down or
 * flashing put themselves on an "active" list (see RailTrack.updateSegments),
 * so update() only runs for the few that are actually animating.
 */

import * as THREE from 'three';
import { RailProfile } from './RailProfile';
import { RailBatch } from './RailBatch';

export const SEGMENT_LENGTH = 5;

// Visual state colors
const DAMAGED_COLOR = new THREE.Color(0x5a3320);      // dull orange-brown rust (reads clearly against ground steel)
const DAMAGED_EMISSIVE = new THREE.Color(0x331100);    // warm glow for damage
const GRINDING_COLOR = new THREE.Color(0x887766);      // mid-transition warm gray
const STEEL_COLOR = new THREE.Color(0xe2e6ee);         // bright polished steel
const STEEL_EMISSIVE = new THREE.Color(0x3a4250);      // cool self-lit sheen: freshly ground steel reads bright from any angle
const GRINDING_EMISSIVE = new THREE.Color(0x221100);
const COMPLETE_FLASH = new THREE.Color(0xffffff);       // bright flash on completion
const FLASH_TIME = 0.6;                                 // seconds the completion flash takes to fade

// The polished running band: a thin bright strip along the top of the rail
// where the wheels (and the grindstones) touch (drawn by RailBatch)
const SHINE_BASE_GLOW = 1.0;
const SHINE_EMISSIVE = new THREE.Color(0xb4bed0);
let grindMarkTexture: THREE.CanvasTexture | null = null;

// Hot rail: freshly ground steel glows dull orange, then cools back to silver
const HOT_COLOR = new THREE.Color(0xff5a14);
const FRESH_COLOR = new THREE.Color(0xff8a2c);   // straight after the cut: brighter, yellower
const COOLING_COLOR = new THREE.Color(0x8e1604); // the last dull cherry red before it goes dark
const HOT_SURFACE = new THREE.Color(0x24120e);   // the steel itself while it glows: dark, so the glow isn't tinted pink by daylight
const _hot = new THREE.Color();
const _surface = new THREE.Color();
const HEAT_COOL_TIME = 3.5;   // seconds to cool from fully hot to cold

/**
 * Fine lengthwise scratches, like the facets real grindstones leave on the
 * rail head. Drawn once on a small canvas and shared by every rail.
 * (u = across the rail head, v = along the rail.)
 */
export function getGrindMarkTexture(): THREE.CanvasTexture | null {
  if (grindMarkTexture) return grindMarkTexture;
  if (typeof document === 'undefined') return null; // unit tests run without a browser
  const W = 64, H = 128;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#c8ccd4';
  g.fillRect(0, 0, W, H);
  // Facet bands: a few slightly different shades across the head
  for (let x = 0; x < W; x += 8) {
    const v = 190 + Math.floor(Math.random() * 50);
    g.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    g.fillRect(x, 0, 8, H);
  }
  // Scratches running along the rail
  for (let i = 0; i < 90; i++) {
    const x = Math.random() * W;
    const bright = Math.random() < 0.5;
    g.strokeStyle = bright ? 'rgba(255,255,255,0.55)' : 'rgba(90,95,105,0.45)';
    g.lineWidth = 0.6 + Math.random() * 0.8;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + (Math.random() - 0.5) * 2, H);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  grindMarkTexture = tex;
  return tex;
}

export class RailSegment {
  private readonly batch: RailBatch;
  /** This segment's slot in the batch (its column in the data texture) */
  private readonly slot: number;
  readonly length = SEGMENT_LENGTH;
  private _grindProgress: number = 0;
  private _defectSeverity: number = 0; // 0-1, controls the damage glow intensity
  private flashTimer: number = 0;
  /** 0..1 — how hot this stretch of rail is from grinding (glows orange) */
  private heat: number = 0;

  /** How much the heat covers the steel's own colour (0..1), from applyGlow() */
  private hotMix = 0;

  // Current look (sent to the batch by commit())
  private color = DAMAGED_COLOR.clone();
  private metalness = 0.15;   // rust is dull and rough
  private roughness = 0.95;
  private emissive = DAMAGED_EMISSIVE.clone();
  private emissiveIntensity = 0;
  private shineEmissive = SHINE_EMISSIVE.clone();
  private shineIntensity = SHINE_BASE_GLOW;
  private shineOpacity = 0;

  /** Damage kind code (see RailBatch.setSurface) shown as marks on the head */
  private damageKind = 0;
  /** The running band across its strip: centre and half-width (0..1) */
  private bandCenter = 0.5;
  private bandHalf = 0.5;

  // The rail's "normal" glow for its grind state; heat glow is added on top
  private baseEmissive = new THREE.Color();
  private baseEmissiveIntensity = 0;
  private bandOpacity = 0;

  /**
   * @param onActive - called when the segment starts animating (heat / flash),
   *   so its owner updates it each frame until update() returns false
   */
  constructor(profile: RailProfile, batch: RailBatch, slot: number,
              private readonly onActive: (seg: RailSegment) => void = () => {}) {
    this.batch = batch;
    this.slot = slot;
    this.batch.writeGeometry(slot, profile);
    this.measureBand(profile);
    this.commit();
  }

  /** What kind of damage marks this stretch of rail shows (0 = none) */
  setDamageKind(kind: number): void {
    this.damageKind = kind;
    this.commit();
  }

  /**
   * The running band: the highest part of the head, where the wheels ride.
   * Points within 0.05 mm of the top count. A good profile gives a narrow
   * band on the crown; a flattened or lopsided one a wide or off-centre band.
   */
  private measureBand(profile: RailProfile): void {
    const pts = profile.points;
    let top = Infinity;
    for (const p of pts) if (Math.abs(p.x) < 30 && p.y < top) top = p.y; // larger y = lower surface
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) {
      if (Math.abs(p.x) < 30 && p.y <= top + 0.05) { lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); }
    }
    if (lo > hi) { this.bandCenter = 0.5; this.bandHalf = 0.5; return; }
    const strip = RailBatch.BAND_STRIP_MM;
    this.bandCenter = Math.max(0, Math.min(1, ((lo + hi) / 2) / strip + 0.5));
    this.bandHalf = Math.max(0.12, Math.min(0.5, ((hi - lo) / 2 + 2) / strip));
  }

  get grindProgress(): number { return this._grindProgress; }

  /** Set defect severity (0-1). Higher = more visible damage glow. */
  setDefectSeverity(severity: number): void {
    this._defectSeverity = Math.max(0, Math.min(1, severity));
    if (this._grindProgress < 0.1) {
      // Show damage glow on unground segments
      this.baseEmissive.copy(DAMAGED_EMISSIVE);
      this.baseEmissiveIntensity = this._defectSeverity * 0.4;
      this.applyGlow();
    }
  }

  /**
   * The grindstones just passed over this rail: warm it up.
   * @param amount - heat to add (0..1); it cools by itself in update()
   */
  heatUp(amount: number): void {
    if (amount <= 0) return;
    this.heat = Math.min(1, this.heat + amount);
    this.onActive(this);
    this.applyGlow();
  }

  /** Combine the normal glow with the orange heat glow */
  private applyGlow(): void {
    if (this.flashTimer > 0) return; // the completion flash owns the glow for now
    const h = this.heat;
    // Running band: fades in as the section is ground, and shows while hot
    this.shineOpacity = Math.max(this.bandOpacity, h);
    // Real steel cools from orange through cherry red to dark, then it's grey
    // again. (Blending straight from orange to bright steel gave salmon pink.)
    _hot.copy(COOLING_COLOR).lerp(HOT_COLOR, Math.max(0, Math.min(1, (h - 0.25) / 0.45)))
      .lerp(FRESH_COLOR, Math.max(0, (h - 0.7) / 0.3));
    const x = Math.min(1, h / 0.28);
    const mix = x * x * (3 - 2 * x); // how much of the colour is heat, not steel
    this.hotMix = mix;
    this.shineEmissive.copy(SHINE_EMISSIVE).lerp(_hot, mix);
    this.shineIntensity = SHINE_BASE_GLOW * (1 - 1.6 * mix * (1 - mix)) + mix * h * 3.5; // > 1 → bloom
    this.emissive.copy(this.baseEmissive).lerp(_hot, mix);
    this.emissiveIntensity = this.baseEmissiveIntensity * (1 - mix * 0.6) + mix * h * 0.9;
    this.commit();
  }

  /** Update grind progress (0-1). Drives the rust-to-steel visual transition. */
  setGrindProgress(progress: number): void {
    this._grindProgress = Math.max(0, Math.min(1, progress));
    const t = this._grindProgress;

    // Running band fades in over the second half of the transition
    const band = Math.max(0, Math.min(1, (t - 0.35) / 0.65));
    this.bandOpacity = band;

    // Color: damaged → grinding → steel
    if (t < 0.5) {
      const s = t / 0.5;
      this.color.copy(DAMAGED_COLOR).lerp(GRINDING_COLOR, s);
      this.baseEmissive.copy(DAMAGED_EMISSIVE).lerp(GRINDING_EMISSIVE, s);
      this.baseEmissiveIntensity = this._defectSeverity * 0.4 * (1 - s);
      this.metalness = 0.15 + s * 0.45;
      this.roughness = 0.95 - s * 0.35;
    } else {
      const s = (t - 0.5) / 0.5;
      this.color.copy(GRINDING_COLOR).lerp(STEEL_COLOR, s);
      this.baseEmissive.copy(GRINDING_EMISSIVE).lerp(STEEL_EMISSIVE, s);
      this.baseEmissiveIntensity = s * 0.45;
      // (Kept fairly low: with no reflections to show, very metallic surfaces
      // render dark. The mirror look comes from the sheen in RailBatch instead.)
      this.metalness = 0.6 - s * 0.25;
      this.roughness = 0.6 - s * 0.35;
    }
    this.applyGlow();
  }

  /** Flash bright on completion — call once, then update() handles the fade */
  flashComplete(): void {
    this.flashTimer = FLASH_TIME;
    this.emissive.copy(COMPLETE_FLASH);
    this.emissiveIntensity = 1.5;
    // Running band flares well past white so the bloom makes it glint
    this.shineOpacity = 1;
    this.shineIntensity = 4;
    this.onActive(this);
    this.commit();
  }

  /**
   * Handle the flash fade and the rail cooling down.
   * @returns true while still animating (false = it can be left alone)
   */
  update(dt: number): boolean {
    if (this.heat > 0) {
      this.heat = Math.max(0, this.heat - dt / HEAT_COOL_TIME);
      this.applyGlow();
    }
    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) {
        this.flashTimer = 0;
        this.setGrindProgress(this._grindProgress); // restore normal appearance
      } else {
        const k = this.flashTimer / FLASH_TIME;
        this.emissiveIntensity = k * 1.5;
        this.shineIntensity = SHINE_BASE_GLOW + k * 3.65;
        this.commit();
      }
    }
    return this.heat > 0 || this.flashTimer > 0;
  }

  /** Rebuild the 3D rail from the (ground) profile — in place, inside the batch */
  setProfile(profile: RailProfile): void {
    this.batch.writeGeometry(this.slot, profile);
    const c = this.bandCenter, h = this.bandHalf;
    this.measureBand(profile);
    if (c !== this.bandCenter || h !== this.bandHalf) this.commit();
  }

  /** Send the current look to the batch */
  private commit(): void {
    _surface.copy(this.color).lerp(HOT_SURFACE, this.hotMix * 0.9);
    this.batch.setLook(this.slot, _surface, this.metalness,
      this.emissive, this.emissiveIntensity, this.roughness,
      this.shineEmissive, this.shineIntensity, this.shineOpacity);
    // Damage marks fade as the section is ground clean
    this.batch.setSurface(this.slot, this.damageKind,
      this._defectSeverity > 0 ? Math.min(1, 0.35 + this._defectSeverity) * (1 - this._grindProgress) : 0,
      this.bandCenter, this.bandHalf);
  }

  /** Nothing to free: the batch owns all GPU resources */
  dispose(): void {}
}
