/**
 * hudLayers - Which HUD readouts a player sees, by how far they've got
 * (IMPROVEMENTS.md #34: "introduce the HUD in layers").
 *
 * A brand-new player gets only what the first job needs: speed, the profile
 * displays and the NEXT marker. Each later readout appears on the job whose
 * lesson introduces it (the same stages as game/lessons.ts `featuresFor`):
 *
 *   job 1   speed, profile displays, NEXT              (guided tutorial)
 *   job 2   + heat, combo, bonus money, track map,     (lesson: heat & combos)
 *             section count
 *   job 3   + stone %, revenue-train countdown         (lesson: stones & the train)
 *   4+ jobs everything
 *
 * HudController turns these into classes on <body> (hud-hide-heat, …);
 * index.html hides the matching elements.
 */

import { featuresFor } from '../game/lessons';

/** Players who have finished this many jobs always see the whole HUD */
export const EXPERIENCED_JOBS = 4;

export interface HudLayers {
  heat: boolean;
  combo: boolean;
  money: boolean;
  map: boolean;
  /** Sections done / accuracy pill */
  progress: boolean;
  stone: boolean;
  deadline: boolean;
}

/** Every layer name (handy for loops) */
export const HUD_LAYER_NAMES: (keyof HudLayers)[] = ['heat', 'combo', 'money', 'map', 'progress', 'stone', 'deadline'];

/**
 * @param jobsDone - jobs finished before this one (stats.jobs)
 * @param practice - the practice yard always shows everything
 */
export function hudLayersFor(jobsDone: number, practice = false): HudLayers {
  if (practice || jobsDone >= EXPERIENCED_JOBS) {
    return { heat: true, combo: true, money: true, map: true, progress: true, stone: true, deadline: true };
  }
  const f = featuresFor(jobsDone);
  return {
    // Job 2 teaches heat and combos (and fires can start)
    heat: f.fires, combo: f.fires, money: f.fires, map: f.fires, progress: f.fires,
    // Job 3 teaches stone wear and the revenue train
    stone: f.wearAndHold, deadline: f.wearAndHold,
  };
}
