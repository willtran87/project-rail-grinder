/**
 * starReasons - Why the results screen gave the stars it did
 * (IMPROVEMENTS.md #40: a self-explaining results screen).
 *
 * Each star the job lost gets a short reason, and the player gets one tip
 * for next time:
 *
 *   −1★: train delayed at 4:12
 *   −1★: section 6 over-ground (RQI 58)
 *   −1★: route RQI 83 (85 needed for 5★)
 *   Tip: Over-grinding can't be undone. When the hump fill turns red, ease off.
 *
 * Plain logic (no DOM), so it's unit-tested. The star rule itself lives in
 * game/rules.ts (`jobStars`); this file asks it rather than copying its
 * numbers, so retuning the rule keeps the reasons right.
 */

import { jobStars } from '../game/rules';
import { clock } from '../ui/format';

export interface StarInputs {
  /** Stars the job got (1-5) */
  stars: number;
  /** Route RQI at the end */
  rqiAfter: number;
  /** Job time (seconds of play) at which each revenue train was delayed */
  missedAt: number[];
  /** Each section's RQI at the end */
  sections: { index: number; rqi: number }[];
  /** Over-grind damage per section (0 = none) */
  overground: number[];
  /** Key labels for the tips (follow rebinding) */
  keys: { hold: string; pressureDown: string };
  /** Whether the train hold (T) is available yet (lessons) */
  canHold: boolean;
}

export interface StarExplanation {
  /** One line per lost star (or a group of them), e.g. "−1★: train delayed at 4:12" */
  lines: string[];
  /** One thing to try next time */
  tip: string;
}

const MAX_STARS = 5;

/** The lowest whole RQI that would have earned one more star (null if none) */
export function rqiForNextStar(rqi: number, starsFor = jobStars): number | null {
  const now = starsFor(rqi, 0);
  for (let r = Math.floor(rqi) + 1; r <= 100; r++) if (starsFor(r, 0) > now) return r;
  return null;
}

export function explainStars(i: StarInputs, starsFor = jobStars): StarExplanation {
  const rqiStars = starsFor(i.rqiAfter, 0);
  // Stars the trains actually cost (the rule never goes below 1 star)
  const trainLoss = Math.max(0, rqiStars - i.stars);
  const rqiLoss = Math.max(0, MAX_STARS - rqiStars);
  const lines: string[] = [];

  for (let k = 0; k < trainLoss; k++) {
    const t = i.missedAt[k];
    lines.push(`−1★: train delayed${t !== undefined ? ` at ${clock(t)}` : ''}`);
  }

  // Sections that pulled the route RQI down, worst first
  const need = rqiForNextStar(i.rqiAfter, starsFor);
  const culprits = [...i.sections]
    .filter((s) => need === null || s.rqi < need)
    .sort((a, b) => a.rqi - b.rqi);
  if (rqiLoss > 0) {
    lines.push(`−1★: route RQI ${Math.floor(i.rqiAfter)}${need !== null ? ` (${need} needed for ${rqiStars + 1}★)` : ''}`);
    // The other lost stars: name the worst sections (at most two lines)
    const named = Math.min(rqiLoss - 1, 2, culprits.length);
    for (let k = 0; k < named; k++) {
      const s = culprits[k];
      lines.push(`−1★: section ${s.index + 1} ${(i.overground[s.index] ?? 0) > 0 ? 'over-ground' : 'left rough'} (RQI ${Math.floor(s.rqi)})`);
    }
    const rest = rqiLoss - 1 - named;
    if (rest > 0) lines.push(`−${rest}★: rough rail across the route`);
  }

  // One tip: the biggest cause first
  const overgroundCulprit = culprits.slice(0, 3).some((s) => (i.overground[s.index] ?? 0) > 0);
  let tip: string;
  if (lines.length === 0) tip = 'Full marks. Try a harder contract, or chase an S grade with perfect passes and a long combo.';
  else if (trainLoss > 0 && trainLoss >= rqiLoss) {
    tip = i.canHold
      ? `Clear a section before the train arrives (watch TRAIN IN), or press ${i.keys.hold} to ask dispatch for a 60 s hold.`
      : 'Clear a section before the train arrives: watch the TRAIN IN timer at the top.';
  } else if (overgroundCulprit) {
    tip = `Over-grinding can't be undone. When the hump fill on the profile turns red, ease off the pressure (${i.keys.pressureDown}).`;
  } else {
    tip = 'Don\'t move on while MATCH is under 80%: one more pass is cheaper than a lost star.';
  }
  return { lines, tip };
}
