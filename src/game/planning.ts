/**
 * planning.ts - The planning puzzle on the track map (IMPROVEMENTS.md #44)
 * and when to send a celebration freight past (#46). Pure: tested in
 * planning.test.ts.
 *
 * NEXT TARGET: normally the NEXT arrow points at the nearest unfinished
 * section. The player can click a section on the track map to choose it
 * instead ("fix 3 and 7 before the 4:00 freight"); that choice wins until
 * the section is finished (or they click it again to clear it).
 *
 * ETA: a rough "how long until this section could be finished from here"
 * (drive there + the passes it still needs). The map compares it with the
 * revenue train's arrival, so you can see which sections fit before it.
 */

/** Rough driving speed between sections, m/s (the cruise autopilot is ~10) */
export const PLAN_DRIVE_SPEED = 9;
/** Rough grinding speed, m/s (W/S set 1..3) */
export const PLAN_GRIND_SPEED = 2;
/** Seconds to turn around for another pass (the stones cut both ways) */
export const PLAN_TURN_SECONDS = 3;

/**
 * The section the NEXT arrow / flag / cruise should go to.
 * @param done - finished flag per section
 * @param current - the section the grinder is on (clamped into range)
 * @param chosen - the section the player picked on the map, or -1
 * @returns a section index, or -1 when everything is done
 */
export function pickNextTarget(done: readonly boolean[], current: number, chosen: number): number {
  if (chosen >= 0 && chosen < done.length && !done[chosen]) return chosen;
  let best = -1;
  let bestDist = Infinity;
  for (let s = 0; s < done.length; s++) {
    if (done[s]) continue;
    const dist = Math.abs(s - current);
    if (dist < bestDist) { bestDist = dist; best = s; }
  }
  return best;
}

/**
 * Seconds until a section could be finished, starting now from `grinderPos`.
 * @param sectionStart - where the section starts (m along the track)
 * @param sectionLength - its length (m)
 * @param passesLeft - passes it probably still needs (at least 1)
 */
export function sectionEta(grinderPos: number, sectionStart: number, sectionLength: number, passesLeft: number): number {
  const drive = Math.abs(sectionStart - grinderPos) / PLAN_DRIVE_SPEED;
  const passes = Math.max(1, passesLeft);
  const grind = passes * (sectionLength / PLAN_GRIND_SPEED) + (passes - 1) * PLAN_TURN_SECONDS;
  return drive + grind;
}

/**
 * Celebration freight (#46): not after every section, or it gets old.
 * It runs after every `gap`-th finished section (gap alternates 2 and 3,
 * see nextFreightGap), and always for the job's last section.
 * @param sinceLast - sections finished since the last celebration freight
 */
export function freightDue(sinceLast: number, gap: number, isLast: boolean): boolean {
  return isLast || sinceLast >= gap;
}

/** The gap after this one: 2, 3, 2, 3… ("every 2nd–3rd section") */
export function nextFreightGap(gap: number): number {
  return gap === 2 ? 3 : 2;
}
