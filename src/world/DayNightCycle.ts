/**
 * DayNightCycle - Beautiful time-of-day lighting with rich color palettes.
 *
 * Key principles from pixel art games:
 * - Shadows are NEVER gray — they shift to complementary hues
 * - Fog matches the sky's horizon colour so distant things melt into the sky
 * - Each time of day has a distinct emotional color palette
 *
 * Each preset drives: sky dome (gradient, clouds, sun/moon, stars), fog, sun and
 * ambient light, exposure, ground tint, colour grade, and bloom (glow).
 * The ground's own colour comes from the route (REGION_GROUND).
 *
 * Time passes on its own (see PHASE_SECONDS): every frame the two
 * neighbouring presets are blended, then the weather (overcast, snow) is
 * layered on top. `darkness` tells other systems when to switch lamps on.
 *
 * Inspired by: Firewatch, A Short Hike, Journey, Proteus
 */

import * as THREE from 'three';
import type { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SkyDome } from './SkyDome';
import type { GradeUniforms } from '../core/Engine';
import type { Region } from '../types/rail';
import { FAR_VIEW } from '../core/viewDistance';
import { registerGroundMesh, worldGround } from './Terrain';

interface TimePreset {
  name: string;
  // Sky dome
  zenithColor: THREE.Color;       // straight up
  midColor: THREE.Color;          // the band between: what makes a sunset pink, not brown
  horizonColor: THREE.Color;      // also used as the fog colour (seamless horizon)
  skySunColor: THREE.Color;       // colour of the visible sun/moon disc + halo
  sunSize: number;                // cosine of disc radius (closer to 1 = smaller)
  sunGlow: number;                // halo strength
  stars: number;                  // 0..1
  cloudLit: THREE.Color;          // sunny cloud tops
  cloudShade: THREE.Color;        // cloud undersides
  // Fog
  fogNear: number;
  fogFar: number;
  // Lighting
  sunColor: THREE.Color;
  sunIntensity: number;
  sunDirection: THREE.Vector3;    // direction TOWARD the sun (normalised on use)
  ambientSkyColor: THREE.Color;   // light from above
  ambientGroundColor: THREE.Color; // bounce light from ground (colored shadows)
  ambientIntensity: number;
  exposure: number;
  groundTint: THREE.Color;        // multiplies the route's own ground colour (REGION_GROUND)
  // Post-processing
  gradeLift: THREE.Color;         // tint added to shadows
  gradeGain: THREE.Color;         // tint multiplied into highlights
  saturation: number;
  contrast: number;
  bloomStrength: number;
  bloomThreshold: number;         // only light brighter than this glows (sunlit white paint must not)
  /** Soft fill light from the side opposite the sun (keeps shadow sides readable) */
  fillIntensity: number;
}

const c = (hex: number) => new THREE.Color(hex);

/*
 * How the light levels fit together: a surface facing the sun should come out
 * about as bright as the colour it was given, and a shaded one a bit under
 * half that, tinted by the sky. three.js divides light by pi, so that means
 * sun + sky adding up to about 3 (times the exposure).
 */
const PRESETS: Record<string, TimePreset> = {
  dawn: {
    name: 'DAWN',
    // First light: gold at the edge of the world, lilac above it, soft blue overhead
    zenithColor: c(0x4a72b4), midColor: c(0xc9a9c4), horizonColor: c(0xffdcae), skySunColor: c(0xffc27a),
    sunSize: 0.9988, sunGlow: 0.75, stars: 0,
    cloudLit: c(0xffe2c4), cloudShade: c(0xa793bd),
    // Dawn keeps its morning haze
    fogNear: 50, fogFar: 380,
    sunColor: c(0xffd2a0), sunIntensity: 2.8, sunDirection: new THREE.Vector3(-0.78, 0.3, 0.5),
    ambientSkyColor: c(0xa9b6e0), ambientGroundColor: c(0x9a7a68), ambientIntensity: 1.8,
    exposure: 1.0, groundTint: c(0xfff4e6),
    gradeLift: c(0x0a0814), gradeGain: c(0xfff8ee), saturation: 1.06, contrast: 1.03,
    bloomStrength: 0.45, bloomThreshold: 1.05, fillIntensity: 0.4,
  },
  day: {
    name: 'DAY',
    // A clear summer sky: deep blue overhead, pale and warm toward the horizon.
    // The sun stands on the side the chase camera looks from, so the train's
    // near side is lit and every shape has a bright face and a shaded one
    zenithColor: c(0x2467c4), midColor: c(0x63aeea), horizonColor: c(0xd3e9f0), skySunColor: c(0xfff0cc),
    sunSize: 0.9992, sunGlow: 0.5, stars: 0,
    cloudLit: c(0xffffff), cloudShade: c(0xa3bcdc),
    fogNear: 90, fogFar: 760,
    sunColor: c(0xffefd2), sunIntensity: 3.3, sunDirection: new THREE.Vector3(-0.5, 0.68, 0.42),
    ambientSkyColor: c(0xa8c6f4), ambientGroundColor: c(0x8c8a68), ambientIntensity: 1.35,
    exposure: 1.0, groundTint: c(0xffffff),
    gradeLift: c(0x02040a), gradeGain: c(0xffffff), saturation: 1.08, contrast: 1.05,
    bloomStrength: 0.28, bloomThreshold: 1.25, fillIntensity: 0.75,
  },
  dusk: {
    name: 'DUSK',
    // Amber at the horizon, rose above it, indigo overhead; violet shade below
    zenithColor: c(0x33337a), midColor: c(0xb9708f), horizonColor: c(0xffbd7e), skySunColor: c(0xff9048),
    sunSize: 0.9982, sunGlow: 0.95, stars: 0.12,
    cloudLit: c(0xffb692), cloudShade: c(0x7d5c98),
    fogNear: 60, fogFar: 460,
    // Low warm sun as a rim light; a strong cool fill from the sky keeps the
    // shadow side (often the side the camera sees) from crushing to black
    sunColor: c(0xffc79c), sunIntensity: 2.8, sunDirection: new THREE.Vector3(0.82, 0.24, 0.42),
    ambientSkyColor: c(0xb4a8e6), ambientGroundColor: c(0xa07478), ambientIntensity: 2.3,
    exposure: 1.0, groundTint: c(0xfff0ec),
    gradeLift: c(0x120a20), gradeGain: c(0xfff6ec), saturation: 1.06, contrast: 1.03,
    bloomStrength: 0.5, bloomThreshold: 1.0, fillIntensity: 0.95,
  },
  night: {
    name: 'NIGHT',
    // Blue and readable, not black: a bright moon, a strong cool sky fill and
    // a lifted shadow floor. Darkness is a mood here, never a visibility problem.
    zenithColor: c(0x0a1434), midColor: c(0x182b56), horizonColor: c(0x35507e), skySunColor: c(0xdce6ff), // moon
    sunSize: 0.9994, sunGlow: 0.35, stars: 1,
    cloudLit: c(0x4c6496), cloudShade: c(0x1b2a50),
    fogNear: 35, fogFar: 360,
    sunColor: c(0x9db8ff), sunIntensity: 1.5, sunDirection: new THREE.Vector3(-0.5, 0.65, 0.35),
    ambientSkyColor: c(0x5a7ac8), ambientGroundColor: c(0x2c3c5e), ambientIntensity: 1.9,
    exposure: 1.3, groundTint: c(0xc4d8f0),
    gradeLift: c(0x0c1c36), gradeGain: c(0xeef4ff), saturation: 0.98, contrast: 1.0,
    bloomStrength: 0.8, bloomThreshold: 0.9, fillIntensity: 0.6,
  },
};

/** The ground's own colour on each route, in plain daylight (Terrain adds the variation) */
const REGION_GROUND: Record<Region, number> = {
  prairie:    0xb9a457,  // dry grass and stubble
  mountain:   0x7c9a55,
  city:       0x8d9462,
  coast:      0xa9ab62,
  desert:     0xd9a878,
  forest:     0x6c9148,
  appalachia: 0x86a050,
};

const TIME_ORDER = ['dawn', 'day', 'dusk', 'night'];
const SUN_DISTANCE = 80; // how far the shadow-casting light sits from the focus point
/** The shadow box is centred this far in front of the camera (metres) */
const SHADOW_AHEAD = 25;

/**
 * Time passes on its own: each phase (dawn, day, dusk, night) lasts this many
 * seconds — it holds for the first half, then blends into the next phase.
 * A full day is 4 × PHASE_SECONDS. Press N to skip ahead to the next phase.
 */
export const PHASE_SECONDS = 180;
const SKIP_SPEED = 0.5;   // phases per second while N is fast-forwarding

const OVERCAST_GREY = new THREE.Color(0xa9b2bc);
const SNOW_GROUND = new THREE.Color(0xe2e8ef);

/**
 * Which two phases to blend for a clock value, and how far (f = 0..1).
 * Each phase holds for the first half of its slot, then eases into the next.
 * Phases: 0 dawn, 1 day, 2 dusk, 3 night (night blends back into dawn).
 */
export function phaseBlend(clock: number): { from: number; to: number; f: number } {
  const n = TIME_ORDER.length;
  const whole = Math.floor(clock);
  const from = ((whole % n) + n) % n;
  const frac = clock - whole;
  const t = Math.max(0, Math.min(1, (frac - 0.5) / 0.5));
  return { from, to: (from + 1) % n, f: t * t * (3 - 2 * t) };
}

export interface PostFX {
  bloom: UnrealBloomPass;
  grade: GradeUniforms;
}

/** Per-region colour grade, multiplied onto the time-of-day grade (see applyRegionLook) */
const REGION_LOOK: Record<Region,
  { gain: [number, number, number]; lift: [number, number, number]; saturation: number; contrast: number; night?: [number, number, number] }> = {
  prairie: { gain: [1.02, 1.0, 0.98], lift: [0.004, 0.002, 0], saturation: 1.04, contrast: 1.0 },
  mountain: { gain: [0.97, 0.995, 1.04], lift: [0, 0.004, 0.012], saturation: 0.98, contrast: 1.03 },
  city: { gain: [1.0, 0.99, 0.98], lift: [0.004, 0.002, 0.002], saturation: 0.98, contrast: 1.03, night: [1.14, 0.96, 0.76] },
  coast: { gain: [0.99, 1.01, 1.02], lift: [0, 0.004, 0.008], saturation: 1.05, contrast: 1.0 },
  desert: { gain: [1.03, 1.0, 0.97], lift: [0.008, 0.004, 0.002], saturation: 1.05, contrast: 1.02 },
  forest: { gain: [0.97, 1.01, 0.99], lift: [0, 0.006, 0.006], saturation: 1.0, contrast: 1.01 },
  appalachia: { gain: [1.0, 1.0, 0.98], lift: [0.006, 0.008, 0.012], saturation: 0.96, contrast: 0.98 },
};

/**
 * Each route's own daytime sky (red, green, blue multipliers on the sky dome
 * and the fog/horizon colour): thin dry desert blue, soft hazy Appalachia.
 * Daytime only (it fades out as it gets dark) and only in clear weather.
 * Routes not listed keep their sky as it is.
 */
const REGION_SKY: Partial<Record<Region, [number, number, number]>> = {
  desert: [0.92, 0.98, 1.06],
  mountain: [0.86, 0.96, 1.05],
  appalachia: [1.0, 1.0, 0.98],
  coast: [0.9, 1.02, 1.04],
};

/**
 * Per-route palette (#21): shadows and highlights each lean toward a colour,
 * so every route has its own limited, consistent palette. Only the hue of
 * these colours is used (see chroma), so they never brighten or darken.
 */
const REGION_PALETTE: Record<Region, { shadow: number; high: number }> = {
  prairie:    { shadow: 0x4a5c94, high: 0xffd890 },  // blue shade, wheat-gold light
  mountain:   { shadow: 0x3c4c80, high: 0xe4eeff },  // cold blue throughout
  city:       { shadow: 0x4a3c6a, high: 0xffcc98 },  // violet shade, sodium light
  coast:      { shadow: 0x2c6274, high: 0xfff0d4 },  // teal shade, warm sand light
  desert:     { shadow: 0x6a3c5c, high: 0xffc884 },  // purple shade, orange light
  forest:     { shadow: 0x2c5444, high: 0xeefcd8 },  // green shade, pale light
  appalachia: { shadow: 0x3c4c66, high: 0xfff0cc },  // blue-ridge haze, soft gold
};

/**
 * The colour of `hex` minus its grey part: a pure hue offset (it averages to
 * ~0, so it tints without brightening). Worked out on the plain sRGB numbers,
 * because the output pass applies it after converting to screen colours.
 */
function chroma(out: THREE.Color, hex: number): void {
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const l = r * 0.299 + g * 0.587 + b * 0.114;
  out.r = r - l; out.g = g - l; out.b = b - l; // (raw numbers, no colour conversion)
}

export class DayNightCycle {
  private scene: THREE.Scene;
  private sun: THREE.DirectionalLight;
  private ambient: THREE.HemisphereLight;
  private renderer: THREE.WebGLRenderer;
  private post: PostFX | null;
  private groundMesh: THREE.Mesh | null = null;
  readonly sky: SkyDome;
  /**
   * Fill light: a soft, shadowless light from the opposite side to the sun,
   * tinted like the sky. Without it, anything facing away from a low sun
   * (dusk, dawn, moonlight) goes solid black at the game's pixel resolution.
   */
  readonly fill = new THREE.DirectionalLight(0xffffff, 0);
  private fillIntensity = 0;

  /** Time of day in phases: 0 = dawn, 1 = day, 2 = dusk, 3 = night (wraps at 4) */
  private clock: number = 1;
  /** Where the clock is heading when N fast-forwards it */
  private clockTarget: number = 1;
  private sunDir = new THREE.Vector3();
  /** Direction toward the sun (or moon), for sun shafts */
  get sunDirection(): THREE.Vector3 { return this.sunDir; }
  private _shadowCentre = new THREE.Vector3();
  private _camFwd = new THREE.Vector3();
  private _lx = new THREE.Vector3();
  private _ly = new THREE.Vector3();
  private static readonly WORLD_UP = new THREE.Vector3(0, 1, 0);
  private _tmpDir = new THREE.Vector3();
  private _tmpColor = new THREE.Color();
  private _darkness = 0;
  private boost = 0;
  /** This moment's multiplier on the route's ground colour (see REGION_GROUND) */
  private groundTint = new THREE.Color(1, 1, 1);

  /** Let time pass on its own during play */
  autoAdvance = true;
  /** 0..1 cloud cover (set by the weather): dimmer sun, greyer sky, closer fog */
  overcast = 0;
  /** 0..1 snow on the ground (snowy routes) */
  snowCover = 0;
  /** Season tint for the ground (null = summer / none) and how much */
  seasonGround: THREE.Color | null = null;
  seasonAmount = 0;
  /** Multiplies fog distances (the end-of-job vista pushes the fog back) */
  fogScale = 1;
  /** 0..1 how wet everything is after rain (darker ground) */
  wetness = 0;
  /** Set to 1 while grinding: brightens exposure at night so sparks pop */
  grindBoost = 0;

  currentName: string = 'DAY';

  constructor(
    scene: THREE.Scene,
    sun: THREE.DirectionalLight,
    ambient: THREE.HemisphereLight,
    renderer: THREE.WebGLRenderer,
    post: PostFX | null = null,
  ) {
    this.scene = scene;
    this.sun = sun;
    this.ambient = ambient;
    this.renderer = renderer;
    this.post = post;

    this.sky = new SkyDome();
    scene.add(this.sky.mesh);
    this.fill.castShadow = false;
    scene.add(this.fill);
    // The light's target must be in the scene so we can move it with the grinder
    scene.add(this.sun.target);

    this.applyClock();
  }

  /** Set the ground mesh so we can tint it with the palette */
  setGroundMesh(mesh: THREE.Mesh): void {
    this.groundMesh = mesh;
    // The terrain (world/Terrain.ts) reshapes this mesh for each route
    registerGroundMesh(mesh);
  }

  /** Jump straight to the start of a phase ('dawn' | 'day' | 'dusk' | 'night') */
  setTime(name: string): void {
    const idx = TIME_ORDER.indexOf(name);
    if (idx >= 0) {
      this.clock = this.clockTarget = idx;
      this.applyClock();
    }
  }

  /** Any moment of the day, as phases from dawn: 2.75 = halfway from dusk to night (the opening film) */
  setClock(phase: number): void {
    this.clock = this.clockTarget = phase % TIME_ORDER.length;
    this.applyClock();
  }

  /**
   * Set pieces (#45): move the sky on, smoothly, to a phase ('dusk' for a
   * sunset bridge…). Only ever forward, and only if it's at most about a
   * phase and a half away: it never rewinds, or races through a whole day.
   * @returns true if the sky is now heading there
   */
  nudgeTo(name: string): boolean {
    const idx = TIME_ORDER.indexOf(name);
    if (idx < 0 || this.phaseIndex === idx) return false;
    let target = idx;
    while (target < this.clockTarget) target += TIME_ORDER.length;
    if (target - this.clock > 1.5) return false;
    this.clockTarget = target;
    return true;
  }

  /** Fast-forward smoothly to the start of the next phase (key N) */
  cycleTime(): void {
    this.clockTarget = Math.floor(this.clockTarget) + 1;
  }

  /** Which phase we're mostly in right now (0..3) */
  private get phaseIndex(): number {
    return Math.floor(this.clock + 0.25) % TIME_ORDER.length;
  }

  get isNight(): boolean {
    return this.phaseIndex === 3;
  }

  get isDusk(): boolean {
    return this.phaseIndex === 2;
  }

  /**
   * 0 (bright day) .. 1 (dark night), changing smoothly as time passes.
   * Headlights, beacons and lineside lamps use this to fade in.
   */
  get darkness(): number {
    return this._darkness;
  }

  /** Current fog/horizon colour (used by the ground mist) */
  get fogColor(): THREE.Color {
    return (this.scene.fog as THREE.Fog).color;
  }

  /** Night-ness 0..1 as presets blend (for effects that should fade in at night) */
  get starAmount(): number {
    return this.sky.uniforms.uStars.value;
  }

  /**
   * Where the shadow box goes: just ahead of the camera, where shadows are
   * actually seen (not behind it). Snapped to whole shadow-map texels in the
   * light's view, so shadow edges stay still instead of shimmering as the
   * camera moves.
   */
  private shadowCentre(camera: THREE.Camera, focus: THREE.Vector3): THREE.Vector3 {
    const fwd = camera.getWorldDirection(this._camFwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1);
    fwd.normalize();
    const c = this._shadowCentre.copy(camera.position).addScaledVector(fwd, SHADOW_AHEAD);
    c.y = focus.y;

    // The shadow camera looks along -sunDir with world-up as "up":
    // its x axis = up × sunDir, its y axis = sunDir × x
    const L = this.sunDir;
    const lx = this._lx.crossVectors(DayNightCycle.WORLD_UP, L);
    if (lx.lengthSq() < 1e-6) return c; // sun straight overhead: no snapping needed
    lx.normalize();
    const ly = this._ly.crossVectors(L, lx).normalize();
    const shadowCam = this.sun.shadow.camera;
    const texel = (shadowCam.right - shadowCam.left) / Math.max(1, this.sun.shadow.mapSize.x);
    const a = Math.round(c.dot(lx) / texel) * texel;
    const b = Math.round(c.dot(ly) / texel) * texel;
    const z = c.dot(L);
    return c.copy(lx).multiplyScalar(a).addScaledVector(ly, b).addScaledVector(L, z);
  }

  /**
   * @param camera - the sky dome is centred on it
   * @param focus - where the action is (the grinder); the sun's shadow box follows it
   *                so shadows stay sharp along the whole track, not just near the start
   */
  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3): void {
    this.sky.update(dt, camera.position);

    // Shadow-casting light sits at a fixed direction from the shadow centre
    const centre = this.shadowCentre(camera, focus);
    this.sun.position.copy(centre).addScaledVector(this.sunDir, SUN_DISTANCE);
    this.sun.target.position.copy(centre);
    this.sun.target.updateMatrixWorld();

    // Advance time: on its own, plus fast-forward toward clockTarget after N
    const step = this.autoAdvance ? dt / PHASE_SECONDS : 0;
    this.clockTarget += step;
    this.clock += step;
    const behind = this.clockTarget - this.clock;
    if (behind > 0) this.clock += Math.min(behind, SKIP_SPEED * dt);
    if (this.clock >= TIME_ORDER.length) {
      this.clock -= TIME_ORDER.length;
      this.clockTarget -= TIME_ORDER.length;
    }

    this.boost += (this.grindBoost - this.boost) * Math.min(1, 3 * dt);
    this.applyClock();
  }

  /**
   * Set every lighting value for the current clock: blend the two neighbouring
   * presets, then layer weather (overcast, snow) and the grinding boost on top.
   */
  private applyClock(): void {
    const { from, to, f } = phaseBlend(this.clock);
    const a = PRESETS[TIME_ORDER[from]];
    const b = PRESETS[TIME_ORDER[to]];

    this.sunDir.copy(a.sunDirection).normalize();
    this.blendToward(a, 1); // copy phase A exactly…
    this.blendToward(b, f); // …then move part of the way toward phase B
    this.currentName = PRESETS[TIME_ORDER[this.phaseIndex]].name;

    // How dark is it? Based on the brightness of the sky overhead
    const z = this.sky.uniforms.uZenith.value;
    const lum = 0.2126 * z.r + 0.7152 * z.g + 0.0722 * z.b;
    this._darkness = Math.max(0, Math.min(1, 1 - lum / 0.08));

    this.applyWeather();
    this.applyRegionLook();
    this.applyFill();
    if (this.fogScale !== 1) {
      const fog = this.scene.fog as THREE.Fog;
      fog.near *= this.fogScale;
      fog.far *= this.fogScale;
      // Everything must be lost in the haze before the camera stops drawing it
      if (this.fogScale > 1) fog.far = Math.min(fog.far, FAR_VIEW * 0.94);
    }

    // Grinding in the dark: lift exposure so the sparks light up the scene
    const boost = this.boost * this._darkness;
    this.renderer.toneMappingExposure += (1.6 - this.renderer.toneMappingExposure) * boost;
  }

  /**
   * Each kind of route has its own colour: a warm, golden prairie, cold blue
   * mountains, a city that goes sodium-orange at night, a teal coast. Layered
   * on the time-of-day grade.
   */
  private _region: Region | null = null;
  get region(): Region | null { return this._region; }
  set region(r: Region | null) {
    this._region = r;
    worldGround.region = r; // the terrain and mountains are shaped per region too
  }
  private applyRegionLook(): void {
    if (!this.post) return;
    const g = this.post.grade;
    const d = this._darkness;
    // The yellow livery stays bright safety yellow by day, darkens at night
    // (see "Livery lock" in Engine's output shader)
    if (g.uLiveryLift) g.uLiveryLift.value = 0.3 * (1 - d);
    if (!this.region) {
      g.uShadowTint?.value.setRGB(0, 0, 0);
      g.uHighTint?.value.setRGB(0, 0, 0);
      return;
    }
    const look = REGION_LOOK[this.region];
    this.applyRegionSky();
    // Palette: cool or warm shadows and highlights per route (see Engine's output pass)
    const pal = REGION_PALETTE[this.region];
    if (g.uShadowTint) chroma(g.uShadowTint.value, pal.shadow);
    if (g.uHighTint) chroma(g.uHighTint.value, pal.high);
    g.uGain.value.multiply(this._tmpColor.setRGB(look.gain[0], look.gain[1], look.gain[2]));
    g.uLift.value.add(this._tmpColor.setRGB(look.lift[0], look.lift[1], look.lift[2]));
    g.uSaturation.value *= look.saturation;
    g.uContrast.value *= look.contrast;
    if (look.night) g.uGain.value.lerp(this._tmpColor.copy(g.uGain.value).multiply(
      this._tmpColor2.setRGB(look.night[0], look.night[1], look.night[2])), d);
  }
  private _tmpColor2 = new THREE.Color();

  /** Bluer daytime sky on routes whose grade turned it grey (see REGION_SKY) */
  private applyRegionSky(): void {
    const fix = this.region ? REGION_SKY[this.region] : undefined;
    if (!fix) return;
    // Full strength in clear daylight; none at night or under heavy cloud
    const k = (1 - this._darkness) * (1 - Math.max(0, (this.overcast - 0.2) / 0.8));
    if (k <= 0.001) return;
    const m = this._tmpColor2.setRGB(1 + (fix[0] - 1) * k, 1 + (fix[1] - 1) * k, 1 + (fix[2] - 1) * k);
    const sky = this.sky.uniforms;
    sky.uZenith.value.multiply(m);
    sky.uMid.value.multiply(m);
    sky.uHorizon.value.multiply(m);
    // The fog is the horizon colour (so distant hills melt into the sky): keep them matched
    const fog = this.scene.fog as THREE.Fog;
    fog.color.multiply(m);
    (this.scene.background as THREE.Color).copy(fog.color);
  }

  /**
   * The fill light comes from the side opposite the sun, a little above the
   * horizon, in the sky's colour. Its direction never changes during a phase,
   * so it costs nothing per frame beyond the lighting itself.
   */
  private applyFill(): void {
    const d = this.sunDir;
    this.fill.position.set(-d.x, 0.45, -d.z).normalize().multiplyScalar(100);
    this.fill.color.copy(this.ambient.color);
    this.fill.intensity = this.fillIntensity * (1 - 0.3 * this.overcast);
  }

  /** Clouds grey out the sky and dim the sun; snow whitens the ground */
  private applyWeather(): void {
    // A few fair-weather clouds shouldn't grey out a blue sky: the sky and fog
    // only start to turn grey past ~20% cover, and fully under storm cloud
    const o = Math.max(0, (this.overcast - 0.2) / 0.8);
    const sky = this.sky.uniforms;
    // A few fluffy clouds on a clear day, many as the weather turns, then the grey lid
    sky.uCover.value = Math.min(1, 0.12 + this.overcast * 1.1);
    sky.uOvercast.value = Math.max(0, Math.min(1, (this.overcast - 0.45) / 0.35));
    // The ground starts from the route's own colour, tinted for the time of day
    const ground = this.groundMesh?.material as THREE.MeshLambertMaterial | undefined;
    ground?.color.setHex(this._region ? REGION_GROUND[this._region] : 0x7f9a55).multiply(this.groundTint);
    if (o > 0.001) {
      const fog = this.scene.fog as THREE.Fog;
      // Grey at the fog's own brightness, so overcast nights stay dark
      const l = fog.color.r * 0.3 + fog.color.g * 0.59 + fog.color.b * 0.11;
      const grey = this._tmpColor.copy(OVERCAST_GREY).multiplyScalar(Math.min(1.15, l * 1.5 + 0.02));
      fog.color.lerp(grey, 0.65 * o);
      (this.scene.background as THREE.Color).copy(fog.color);
      fog.near *= 1 - 0.5 * o;
      fog.far *= 1 - 0.45 * o;
      sky.uHorizon.value.lerp(grey, 0.7 * o);
      sky.uMid.value.lerp(grey, 0.7 * o);
      sky.uZenith.value.lerp(grey, 0.6 * o);
      // Rain clouds: grey tops, slate bellies
      sky.uCloudLit.value.lerp(this._tmpColor2.copy(grey).multiplyScalar(1.12), 0.85 * o);
      sky.uCloudShade.value.lerp(this._tmpColor2.copy(grey).multiplyScalar(0.5), 0.85 * o);
      sky.uSunGlow.value *= 1 - o;
      sky.uSunColor.value.lerp(sky.uHorizon.value, o);
      sky.uStars.value *= 1 - o;
      // Flat, soft light: little sun, and its warmth is gone
      this.sun.intensity *= 1 - 0.78 * o;
      this.ambient.intensity *= 1 + 0.12 * o * (1 - this._darkness);
      if (this.post) this.post.grade.uSaturation.value *= 1 - 0.2 * o;
      this._darkness = Math.min(1, this._darkness + 0.15 * o);
    }
    if (this.groundMesh && this.seasonGround && this.seasonAmount > 0 && this.snowCover < 0.3) {
      (this.groundMesh.material as THREE.MeshLambertMaterial).color.lerp(this.seasonGround, this.seasonAmount);
    }
    if (this.groundMesh && this.wetness > 0.01) {
      (this.groundMesh.material as THREE.MeshLambertMaterial).color.multiplyScalar(1 - 0.3 * this.wetness);
    }
    const s = this.snowCover;
    if (s > 0.001) {
      if (this.groundMesh) {
        (this.groundMesh.material as THREE.MeshLambertMaterial).color.lerp(SNOW_GROUND, 0.85 * s);
      }
      sky.uGround.value.lerp(this._tmpColor.copy(SNOW_GROUND).multiplyScalar(0.6), 0.85 * s);
      // Snow catches the moonlight: snowy nights are noticeably brighter
      this.ambient.intensity += 0.3 * s * this._darkness;
      this.ambient.groundColor.lerp(this.ambient.color, 0.5 * s);
    }
  }

  /** Move every value a fraction t of the way toward preset p */
  private blendToward(p: TimePreset, t: number): void {
    const sky = this.sky.uniforms;
    sky.uZenith.value.lerp(p.zenithColor, t);
    sky.uMid.value.lerp(p.midColor, t);
    sky.uHorizon.value.lerp(p.horizonColor, t);
    sky.uCloudLit.value.lerp(p.cloudLit, t);
    sky.uCloudShade.value.lerp(p.cloudShade, t);
    sky.uGround.value.lerp(this._tmpColor.setHex(0x8a8a68).multiply(p.groundTint).multiplyScalar(0.4), t);
    sky.uSunColor.value.lerp(p.skySunColor, t);
    sky.uSunSize.value += (p.sunSize - sky.uSunSize.value) * t;
    sky.uSunGlow.value += (p.sunGlow - sky.uSunGlow.value) * t;
    sky.uStars.value += (p.stars - sky.uStars.value) * t;
    this.sunDir.lerp(this._tmpDir.copy(p.sunDirection).normalize(), t).normalize();
    sky.uSunDir.value.copy(this.sunDir);

    (this.scene.background as THREE.Color).lerp(p.horizonColor, t);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.lerp(p.horizonColor, t);
    fog.near += (p.fogNear - fog.near) * t;
    fog.far += (p.fogFar - fog.far) * t;

    this.sun.color.lerp(p.sunColor, t);
    this.sun.intensity += (p.sunIntensity - this.sun.intensity) * t;
    this.fillIntensity += (p.fillIntensity - this.fillIntensity) * t;

    this.ambient.color.lerp(p.ambientSkyColor, t);
    this.ambient.groundColor.lerp(p.ambientGroundColor, t);
    this.ambient.intensity += (p.ambientIntensity - this.ambient.intensity) * t;

    this.renderer.toneMappingExposure += (p.exposure - this.renderer.toneMappingExposure) * t;

    this.groundTint.lerp(p.groundTint, t);

    if (this.post) {
      const g = this.post.grade;
      g.uLift.value.lerp(p.gradeLift, t);
      g.uGain.value.lerp(p.gradeGain, t);
      g.uSaturation.value += (p.saturation - g.uSaturation.value) * t;
      g.uContrast.value += (p.contrast - g.uContrast.value) * t;
      this.post.bloom.strength += (p.bloomStrength - this.post.bloom.strength) * t;
      this.post.bloom.threshold += (p.bloomThreshold - this.post.bloom.threshold) * t;
    }
  }
}
