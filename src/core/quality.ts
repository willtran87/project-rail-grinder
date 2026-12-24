/**
 * quality.ts - Graphics quality presets (key G cycles, choice is remembered).
 *
 *   HIGH    everything on: bloom, 1024 shadows, ground mist, full dust,
 *           as many frames as the screen shows (144 on a 144 Hz monitor)
 *   MEDIUM  bloom on, softer 512 shadows, no mist, half dust, max 60 fps
 *   LOW     no bloom, no shadows, no outlines, no mist, light dust, max 60 fps, chunkier
 *           game pixels (one step bigger: ~44% as many to draw) and a lighter
 *           terrain grid / less lineside grass — for slower machines
 *
 * The 60 fps cap matters on high-refresh screens: without it a 144 Hz
 * laptop draws every frame 2.4 times as often, for battery and fan noise.
 *
 * Game.applyQuality() turns these numbers into actual renderer settings.
 * Use the FPS counter (` key) to see the difference.
 *
 * Until the player picks one with G, the game picks for them: a starting
 * guess from the device, then one step down at a time if play is slow
 * (see autoQuality.ts).
 */

import { loadJSON, saveJSON } from './storage';
import { guessQuality, browserDeviceInfo } from './autoQuality';

export type QualityLevel = 'low' | 'medium' | 'high';

export interface QualitySettings {
  bloom: boolean;
  shadowMapSize: number; // 0 = shadows off
  mist: boolean;
  dustAmount: number;    // 0..1 multiplier on dust emission
  fpsCap: number;        // 0 = no cap (follow the screen's refresh rate)
  pixelBoost: number;    // 0 = normal pixel size, 1 = one step chunkier (fewer pixels to draw)
  /**
   * Scenery detail 0..1: terrain grid density and lineside grass. Read only
   * when a job's world is built, so a change mid-job takes effect next job
   * (see Game.applyQuality).
   */
  sceneryDetail: number;
  /** The thin outlines around things (Engine's edge pass) */
  outlines: boolean;
}

export const QUALITY_PRESETS: Record<QualityLevel, QualitySettings> = {
  high:   { bloom: true,  shadowMapSize: 1024, mist: true,  dustAmount: 1,    fpsCap: 0,  pixelBoost: 0, sceneryDetail: 1, outlines: true },
  medium: { bloom: true,  shadowMapSize: 512,  mist: false, dustAmount: 0.5,  fpsCap: 60, pixelBoost: 0, sceneryDetail: 1, outlines: true },
  low:    { bloom: false, shadowMapSize: 0,    mist: false, dustAmount: 0.25, fpsCap: 60, pixelBoost: 1, sceneryDetail: 0.6, outlines: false },
};

const ORDER: QualityLevel[] = ['high', 'medium', 'low'];
const KEY = 'quality';
/** Set once the player picks a preset with G: automatic changes stop for good */
const MANUAL_KEY = 'quality-manual';

/**
 * The saved preset; for a first-time player, a guess from the device
 * (phones and small machines start on Medium: see autoQuality.ts)
 */
export function loadQuality(): QualityLevel {
  const saved = loadJSON<string>(KEY, '');
  return (ORDER as string[]).includes(saved) ? (saved as QualityLevel) : guessQuality(browserDeviceInfo());
}

/** Next level in the cycle (high → medium → low → high), saved for next time */
export function cycleQuality(current: QualityLevel): QualityLevel {
  const next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length];
  saveJSON(KEY, next);
  saveJSON(MANUAL_KEY, true); // the player's own choice from now on
  return next;
}

/** True once the player has chosen a preset themselves (G) */
export function isQualityManual(): boolean {
  return loadJSON<boolean>(MANUAL_KEY, false);
}

/** Save a preset the game picked by itself (the player can still change it) */
export function saveAutoQuality(level: QualityLevel): void {
  saveJSON(KEY, level);
}
