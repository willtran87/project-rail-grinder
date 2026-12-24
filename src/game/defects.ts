/**
 * defects.ts - The kinds of rail damage, and how a route's damage is laid out.
 *
 * Each 20 m section has ONE kind of defect, and each kind wants a different
 * technique, so reading the rail is the skill:
 *
 *   General wear   - a few humps across the head          → sweep the angle
 *   Corrugation    - shallow ripples over the crown        → LIGHT pressure (wide stone);
 *                                                             heavy pressure chatters
 *   Head checks    - deep, narrow cracking at the gauge corner → aim precisely, HIGH pressure
 *   Gauge-face wear- metal rolled onto the very edge       → STEEP stone angle
 *   Flattened crown- a broad flat spot on top              → light pressure, centred
 *
 * Pure logic (no Three.js / DOM), so it's unit-tested (defects.test.ts).
 * Layouts come from a seeded random generator: the same seed always gives the
 * same route, which keeps contracts fair and makes daily routes possible.
 */

import type { Region } from '../types/rail';

export type DefectKind = 'wear' | 'corrugation' | 'headCheck' | 'gaugeFace' | 'flatCrown';

/** One hump of excess metal: centre across the head (mm), width (mm), depth (mm before scaling) */
export interface DefectPeak { cx: number; sigma: number; base: number }

export interface DefectKindInfo {
  kind: DefectKind;
  /** Shown on the profile display and track map */
  name: string;
  /** One-line hint for the player */
  tip: string;
  /** Short code for the track map */
  short: string;
}

export const DEFECT_KINDS: Record<DefectKind, DefectKindInfo> = {
  wear:        { kind: 'wear',        name: 'GENERAL WEAR',    short: 'W', tip: 'Sweep the angle across each hump' },
  corrugation: { kind: 'corrugation', name: 'CORRUGATION',     short: 'C', tip: 'Light pressure — heavy pressure chatters' },
  headCheck:   { kind: 'headCheck',   name: 'HEAD CHECKS',     short: 'H', tip: 'Aim at the gauge corner, high pressure' },
  gaugeFace:   { kind: 'gaugeFace',   name: 'GAUGE-FACE WEAR', short: 'G', tip: 'Steep stone angle to reach the edge' },
  flatCrown:   { kind: 'flatCrown',   name: 'FLATTENED CROWN', short: 'F', tip: 'Light pressure, centred on the crown' },
};

/** Above this pressure, grinding corrugation chatters (less metal comes off) */
export const CHATTER_PRESSURE = 65;
/** How much of the cut survives chatter */
export const CHATTER_FACTOR = 0.45;

/** How likely each kind is on each kind of route (they're normalised) */
const REGION_WEIGHTS: Record<Region, Record<DefectKind, number>> = {
  // Long straights: rolling-contact fatigue on the crown
  prairie:  { wear: 35, corrugation: 25, flatCrown: 25, headCheck: 10, gaugeFace: 5 },
  // Sharp curves: the gauge side takes the punishment
  mountain: { wear: 25, corrugation: 10, flatCrown: 5, headCheck: 30, gaugeFace: 30 },
  // Stop-and-go yard traffic: corrugation everywhere
  city:     { wear: 25, corrugation: 40, flatCrown: 15, headCheck: 15, gaugeFace: 5 },
  // A bit of everything
  coast:    { wear: 30, corrugation: 15, flatCrown: 15, headCheck: 20, gaugeFace: 20 },
  // Heat and blown sand: worn, flattened crowns
  desert:   { wear: 30, corrugation: 10, flatCrown: 30, headCheck: 15, gaugeFace: 15 },
  // Curves through the trees and wet rail
  forest:   { wear: 25, corrugation: 15, flatCrown: 10, headCheck: 25, gaugeFace: 25 },
  // Loaded coal trains on curves: corrugation and gauge-side damage
  appalachia: { wear: 20, corrugation: 30, flatCrown: 10, headCheck: 20, gaugeFace: 20 },
};

/** Small, fast, seeded random number generator (mulberry32): same seed → same numbers */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turn a string (a job id, a date) into a seed */
export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Pick each section's defect kind for a route */
export function chooseSectionKinds(
  count: number, region: Region, random: () => number, easyStart = false,
): DefectKind[] {
  const weights = REGION_WEIGHTS[region];
  const kinds = Object.keys(weights) as DefectKind[];
  const total = kinds.reduce((s, k) => s + weights[k], 0);
  const out: DefectKind[] = [];
  for (let i = 0; i < count; i++) {
    if (easyStart && i < 2) { out.push('wear'); continue; } // onboarding: the forgiving kind
    let r = random() * total;
    let pick: DefectKind = 'wear';
    for (const k of kinds) { r -= weights[k]; if (r <= 0) { pick = k; break; } }
    // Avoid three of the same in a row: variety keeps you reading the rail
    if (out.length >= 2 && out[out.length - 1] === pick && out[out.length - 2] === pick) {
      pick = kinds[(kinds.indexOf(pick) + 1 + Math.floor(random() * (kinds.length - 1))) % kinds.length];
    }
    out.push(pick);
  }
  return out;
}

/** General-wear hump templates (the original defect set) */
const WEAR_TEMPLATES: DefectPeak[] = [
  { cx: -25, sigma: 6, base: 0.18 },
  { cx: -15, sigma: 5, base: 0.12 },
  { cx: 0, sigma: 10, base: 0.08 },
  { cx: 5, sigma: 4, base: 0.10 },
  { cx: 15, sigma: 5, base: 0.10 },
  { cx: 25, sigma: 6, base: 0.14 },
];

/**
 * The humps for one 5 m stretch of one rail. Stretches in a section share
 * the kind but vary a little, like real damage.
 */
export function defectPeaks(kind: DefectKind, random: () => number, extraHumps = 0): DefectPeak[] {
  const jitter = (mm: number) => (random() - 0.5) * 2 * mm;
  switch (kind) {
    case 'wear': {
      const n = Math.min(WEAR_TEMPLATES.length, 2 + Math.floor(random() * 3) + extraHumps);
      const shuffled = [...WEAR_TEMPLATES].sort(() => random() - 0.5);
      return shuffled.slice(0, n).map((p) => ({ ...p, cx: p.cx + jitter(1.5) }));
    }
    case 'corrugation': {
      // Shallow ripples across the crown on a broad low hump
      const peaks: DefectPeak[] = [{ cx: jitter(2), sigma: 13, base: 0.05 }];
      for (let x = -12; x <= 12; x += 6) peaks.push({ cx: x + jitter(1), sigma: 2.2, base: 0.05 + random() * 0.02 });
      return peaks;
    }
    case 'headCheck':
      return [
        { cx: -22 + jitter(1.5), sigma: 3, base: 0.26 + random() * 0.06 },
        { cx: -17 + jitter(1.5), sigma: 2, base: 0.08 },
      ];
    case 'gaugeFace':
      return [{ cx: -29 + jitter(1), sigma: 3.5, base: 0.22 + random() * 0.05 }];
    case 'flatCrown':
      return [{ cx: jitter(3), sigma: 13 + random() * 3, base: 0.12 + random() * 0.03 }];
  }
}

// ---------------------------------------------------------------------------
// How deep the damage is, and where it can be
// ---------------------------------------------------------------------------

/**
 * Damage fades out toward the very edges of the rail head. The stones can
 * only reach about ±33 mm from the centre (±40° of tilt puts the contact at
 * ±28 mm, plus half the contact patch), so damage further out could never be
 * ground off. The play-test found sections that could never be finished,
 * with a hump left at −35 mm that no setting could reach.
 * 1 = full damage, 0 = none; a smooth fade between EDGE_FADE_FROM and EDGE_FADE_TO.
 */
export const EDGE_FADE_FROM = 28;
export const EDGE_FADE_TO = 33;
export function edgeTaper(x: number): number {
  const a = Math.abs(x);
  if (a <= EDGE_FADE_FROM) return 1;
  if (a >= EDGE_FADE_TO) return 0;
  const t = (a - EDGE_FADE_FROM) / (EDGE_FADE_TO - EDGE_FADE_FROM);
  return 1 - t * t * (3 - 2 * t); // smoothstep: no kink at either end
}

/**
 * How much metal sits above the target at lateral position `x` (mm), from
 * a set of humps scaled by `scale`. With `random`, each point varies ±30%
 * (rough, real-looking damage); without it, the humps are smooth.
 */
export function defectDepthAt(x: number, peaks: DefectPeak[], scale: number, random?: () => number): number {
  let depth = 0;
  for (const peak of peaks) {
    const dx = x - peak.cx;
    const variation = random ? 0.7 + random() * 0.6 : 1;
    depth += peak.base * scale * Math.exp(-(dx * dx) / (2 * peak.sigma * peak.sigma)) * variation;
  }
  return depth * edgeTaper(x);
}

/**
 * Overall depth of a section's damage, from the job's severity (Easy 0.55 …
 * Expert ~1.05, times the route's condition) and how far along the route the
 * section is (0 = first, 1 = last: damage ramps up along the route).
 *
 * Harder jobs are deeper, but only gently: the play-test found that depth
 * growing in step with severity (the old `severity × 1.1`) made Expert jobs
 * need 6–9 passes a section and time out. Hard and Expert get their
 * difficulty from the KIND of damage instead: more humps, two kinds of
 * damage in one section (see mixedKindFor), sharp curves and switches.
 *
 * The depth for each severity (then ×0.6 for the first section, rising to
 * ×0.9 for the last; the ramp was ×0.6 → ×1.0, but the last sections of
 * Expert routes then took 6–9 passes each):
 *   severity 0.55 (Easy)   → 0.65   (was 0.61)
 *   severity 0.7  (Medium) → 0.69   (was 0.77)
 *   severity 0.9  (Hard)   → 0.74   (was 0.99)
 *   severity 1.05 (Expert) → 0.78   (was 1.16)
 */
export function defectDepthScale(severity: number, along: number): number {
  const depth = 0.65 + (severity - 0.55) * 0.25;
  const ramp = 0.6 + 0.3 * Math.max(0, Math.min(1, along));
  return ramp * depth;
}

/** From this job severity up, sections can carry a second kind of damage */
export const MIXED_DAMAGE_FROM = 0.8;

/**
 * Harder rail, not more interruptions: on Hard and Expert jobs some sections
 * carry a second, lighter kind of damage on top of their main one (e.g. head
 * checks at the corner AND a flattened crown), so one stone setting won't do
 * for the whole section. Returns null for a single-kind section.
 * The chance grows with severity: ~22% at 0.85, ~45% at 1.0.
 */
export function mixedKindFor(main: DefectKind, severity: number, random: () => number): DefectKind | null {
  if (severity < MIXED_DAMAGE_FROM) return null;
  if (random() > (severity - 0.7) * 1.5) return null;
  // Corrugation wants light pressure for the whole section, so it stays a main kind only
  const options = (Object.keys(DEFECT_KINDS) as DefectKind[]).filter((k) => k !== main && k !== 'corrugation');
  return options[Math.floor(random() * options.length)];
}

/**
 * How deep the second kind of damage is, compared with the main kind
 * (0.5 at first: mixed sections on Expert took the most passes of all)
 */
export const MIXED_DEPTH = 0.4;

/**
 * Extra humps for general wear on harder jobs (one more hump to sweep
 * across): 0 below Hard, 1 from severity 0.8. Pass it to defectPeaks.
 */
export function extraWearHumps(severity: number): number {
  return severity >= MIXED_DAMAGE_FROM ? 1 : 0;
}

/**
 * How many passes each kind of damage takes: a base, plus so many per mm of
 * the tallest hump above tolerance. Measured with the play-test bot on all
 * seven routes (grinding both ways, standard stones). Broad damage takes the
 * most: the stone has to work its way across the whole head.
 */
const PASS_ESTIMATE: Record<DefectKind, { base: number; perMm: number }> = {
  wear: { base: 1.0, perMm: 23 },
  corrugation: { base: 0.9, perMm: 27 },
  headCheck: { base: -0.3, perMm: 15.5 },
  gaugeFace: { base: 0.1, perMm: 11.5 },
  flatCrown: { base: 0.6, perMm: 35 },
};

/**
 * Roughly how many passes a decent player needs (at least 1).
 * @param excess - the tallest hump above tolerance (mm)
 * @param removal - how much faster than normal the stones cut (upgrades)
 */
export function passEstimate(kind: DefectKind | undefined, excess: number, removal = 1): number {
  if (excess <= 0) return 1;
  const { base, perMm } = PASS_ESTIMATE[kind ?? 'wear'];
  return Math.max(1, Math.round(base + (perMm * excess) / removal));
}
