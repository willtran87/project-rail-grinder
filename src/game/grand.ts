/**
 * grand.ts - The Grand Contract: the game's ending.
 *
 * Reaching the top rank (Chief Engineer) unlocks one last, hand-made
 * contract: a long haul across three regions, one shift each, from the
 * Kansas prairie over Marias Pass to the Pacific coast. It works like the
 * three-shift long haul (game/depth.ts): a weak shift leaves more damage for
 * the next, and finishing all three pays a big bonus. Finishing it rolls the
 * credits with Marge's sign-off (ui/Credits.ts). Play carries on afterwards,
 * and the Grand Contract can be run again.
 *
 * Plain data and small functions; loading/saving goes through core/storage.
 */

import type { Region } from '../types/rail';
import { loadJSON, saveJSON } from '../core/storage';
import { longHaulBonus, longHaulSeverity } from './depth';

/** One hand-made shift of the Grand Contract */
export interface GrandShift {
  id: string;
  name: string;
  location: string;
  description: string;
  region: Region;
  scenery?: 'coast';
  sections: number;
  defectSeverity: number;
  /** 0 dawn, 1 day, 2 dusk, 3 night */
  timeOfDay: number;
  basePay: number;
  /** Fixed seed: the damage is the same every run */
  seed: number;
  /** Track centre line as [x, z] points, metres */
  points: Array<[number, number]>;
}

/** Index of Chief Engineer in engage.RANKS: the rank that unlocks the Grand Contract */
export const GRAND_RANK_INDEX = 4;

/** The three shifts, in order (east to west, dawn to dusk) */
export const GRAND_SHIFTS: GrandShift[] = [
  {
    id: 'grand-1', region: 'prairie', name: 'Grand Contract 1/3 — Great Plains Transcon, Flint Hills',
    location: 'Kansas',
    description: 'The first shift of the Grand Contract: the whole Transcon starts here. Long dawn straights through the Flint Hills, with every kind of wear a century of freight can leave.',
    sections: 12, defectSeverity: 0.85, timeOfDay: 0, basePay: 24000, seed: 410001,
    points: [[0, -10], [0, 40], [0, 90], [2, 140], [6, 190], [9, 240], [8, 290], [4, 340], [0, 390], [-3, 440], [-3, 490], [-3, 540]],
  },
  {
    id: 'grand-2', region: 'mountain', name: 'Grand Contract 2/3 — Northern Tier Hi-Line, Marias Pass',
    location: 'Montana',
    description: 'Over the Continental Divide in full daylight. Tight curves, heavy grain trains and the cold: the hardest rail on the whole haul.',
    sections: 14, defectSeverity: 0.95, timeOfDay: 1, basePay: 27000, seed: 410002,
    points: [[0, -10], [0, 30], [0, 70], [5, 105], [15, 135], [28, 160], [38, 190], [42, 225], [38, 260], [28, 290],
      [20, 325], [18, 360], [22, 400], [26, 440], [26, 500], [26, 560], [26, 620]],
  },
  {
    id: 'grand-3', region: 'coast', scenery: 'coast', name: 'Grand Contract 3/3 — Pacific Shoreline, Surf to SLO',
    location: 'California',
    description: 'The last shift: the line runs out of land and meets the Pacific at sunset. Salt, sand and fatigue. Bring it home, Grinder 42.',
    sections: 16, defectSeverity: 1.0, timeOfDay: 2, basePay: 30000, seed: 410003,
    points: [[0, -10], [0, 20], [2, 50], [8, 78], [18, 102], [30, 125], [40, 148], [46, 172], [48, 198], [44, 222],
      [36, 245], [28, 265], [24, 288], [26, 310], [32, 335], [38, 358], [40, 382], [38, 405], [35, 425], [35, 465],
      [35, 525], [35, 585], [35, 645]],
  },
];

/** Progress through the Grand Contract (saved) */
export interface GrandState {
  /** The next shift to run (0, 1, 2) */
  shift: number;
  /** Stars of the shifts finished so far in this run */
  stars: number[];
  /** How many times the whole contract has been finished */
  completions: number;
}

export function newGrandState(): GrandState { return { shift: 0, stars: [], completions: 0 }; }

const KEY = 'grand-v1';
export function loadGrand(): GrandState { return { ...newGrandState(), ...loadJSON<Partial<GrandState>>(KEY, {}) }; }
export function saveGrand(s: GrandState): void { saveJSON(KEY, s); }

/** Is the Grand Contract open to a player of this rank? */
export function grandUnlocked(rankIndex: number): boolean { return rankIndex >= GRAND_RANK_INDEX; }

/** Is this job a Grand Contract shift? */
export function isGrandJob(jobId: string): boolean { return jobId.startsWith('grand-'); }

/** Damage multiplier for the next shift: a poor shift leaves more (same rule as the long haul) */
export function grandSeverity(state: GrandState): number { return longHaulSeverity(state.stars); }

/**
 * A shift was finished with this many stars: move on to the next one.
 * After the last shift the run resets (so it can be played again), the
 * completion is counted, and the big bonus is paid.
 * @returns the new state, whether the whole contract just finished, and the bonus
 */
export function recordGrandShift(state: GrandState, stars: number): { state: GrandState; finished: boolean; bonus: number } {
  const run = [...state.stars, stars];
  if (state.shift + 1 >= GRAND_SHIFTS.length) {
    return {
      state: { shift: 0, stars: [], completions: state.completions + 1 },
      finished: true,
      bonus: longHaulBonus(run) * 3, // three times a long haul's bonus
    };
  }
  return { state: { ...state, shift: state.shift + 1, stars: run }, finished: false, bonus: 0 };
}

/** Marge's sign-off at the end of the credits (in her radio voice, see story.ts) */
export const MARGE_SIGN_OFF: string[] = [
  'Grinder 42, this is Marge at Division.',
  'That\'s the whole line. Kansas to the Pacific, every mile of it smooth enough to set a coffee cup on.',
  'I\'ve been on this radio thirty-one years. I\'ve never once heard the superintendent say "thank you". She said it today.',
  'The hot intermodals will be running at track speed by morning. They won\'t know your name. The rails will.',
  'Go get some sleep. Then come back. There\'s always more track.',
  'Division out.',
];
