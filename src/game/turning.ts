/**
 * turning.ts - Grinding in both directions.
 *
 * The stones cut whichever way the train is rolling. So instead of lifting
 * them and driving all the way back for another pass, you can turn around at
 * the end of a section (Backspace) and grind straight back through it.
 *
 * This file decides two things, as plain functions (no Three.js, no page), so
 * they're easy to test (turning.test.ts):
 *   cutDirection()  which way to grind when the stones come down
 *   planTurn()      what the turn-around key should do from here
 * session/GrindingController.ts does the actual driving.
 *
 * "Direction" is always 1 (forward, up the track) or -1 (backward).
 */

export type CutDir = 1 | -1;

/** A piece of track, in metres from the start of the line */
export interface Stretch { from: number; to: number }

/**
 * Metres of cutting in a section that count as a pass. Turning around midway
 * counts too, or shuffling back and forth inside a section would be free.
 * Shorter touches don't: rolling a little into the next section before you
 * turn around shouldn't cost that section a pass.
 */
export const MIN_PASS_METRES = 5;
/** Turning around: how hard the train brakes and pulls away again (m/s²) */
export const TURN_ACCEL = 4;
/** The stones drop again once it's rolling at this share of the grinding speed */
export const TURN_DROP_AT = 0.7;
/** Rolled past the end by less than this (m): turning around still means the section you came from */
export const OVERSHOOT = 8;
/** With nothing to do under the stones, turning around reaches back this far (m) */
export const TURN_REACH = 25;
/** Stones up: stop this far (m) inside the section, ready to grind */
export const TURN_INSET = 0.6;

/** Slower than this (m/s) counts as standing still */
const STANDING = 0.3;
/** Less room than this (m) left in one direction: nothing to grind that way */
const NO_ROOM = 1.5;
/** Rolling backward needs this much room (m), or you were just backing up to the start */
const ROLL_ROOM = 4;

/**
 * Which way to grind when the stones come down.
 *   rolling forward       forward
 *   rolling backward      backward, if there's room left in the section
 *   standing still        the way you were going, or back if you're at the end
 *   finished / no section forward, toward the next one
 * @param o.last - the direction of the last cut
 * @param o.sameSection - the last cut was in this section
 * @param o.stretch - the unfinished section under the stones, or null
 */
export function cutDirection(o: {
  speed: number; pos: number; last: CutDir; sameSection: boolean; stretch: Stretch | null;
}): CutDir {
  if (!o.stretch) return 1;
  const behind = o.pos - o.stretch.from, ahead = o.stretch.to - o.pos;
  if (o.speed > STANDING) return 1;
  if (o.speed < -STANDING) return behind >= ROLL_ROOM ? -1 : 1;
  if (!o.sameSection) return 1;
  if (o.last < 0) return behind >= NO_ROOM ? -1 : 1;
  return ahead >= NO_ROOM ? 1 : -1;
}

/** Where a turn-around leads: grind `section` in direction `dir`, starting from `entry` (m) */
export interface TurnPlan { section: number; dir: CutDir; entry: number }

export interface TurnState {
  pos: number;
  /** The way the train is grinding (or was, last time) */
  heading: CutDir;
  /** The stones are down: turn around right here */
  cutting: boolean;
  /** The section under the stones, or -1 */
  current: number;
  /** The section you've been working on, or -1 */
  home: number;
  done: readonly boolean[];
  /** A whole section */
  section: (i: number) => Stretch;
  /** The part of it that can be ground (it ends early at a switch) */
  workable: (i: number) => Stretch;
}

/** The section a turn-around is about, or -1 if there's nothing to go back to */
function turnSection(t: TurnState): number {
  const open = (i: number) => i >= 0 && i < t.done.length && !t.done[i];
  if (open(t.home) && t.home !== t.current) {
    const s = t.section(t.home);
    const gap = Math.max(s.from - t.pos, t.pos - s.to);
    if (gap <= (open(t.current) ? OVERSHOOT : TURN_REACH)) return t.home;
  }
  return open(t.current) ? t.current : -1;
}

/**
 * What the turn-around key does from here.
 *   past either end    go back in through that end
 *   grinding           turn around on the spot
 *   stones up          line up at the nearer end, facing in (press again
 *                      there for the other end)
 * @returns null when there's no unfinished section to go back to
 */
export function planTurn(t: TurnState): TurnPlan | null {
  const section = turnSection(t);
  if (section < 0) return null;
  const { from, to } = t.workable(section);
  const farEnd: TurnPlan = { section, dir: -1, entry: to - TURN_INSET };
  const start: TurnPlan = { section, dir: 1, entry: from + TURN_INSET };
  if (t.pos > to) return farEnd;
  if (t.pos < from) return start;
  if (t.cutting) return { section, dir: t.heading > 0 ? -1 : 1, entry: t.pos };
  const near = t.pos > (from + to) / 2 ? farEnd : start;
  const alreadyThere = Math.abs(t.pos - near.entry) < 1 && near.dir === t.heading;
  return alreadyThere ? (near === farEnd ? start : farEnd) : near;
}
