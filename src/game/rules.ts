/**
 * rules.ts - The game's tuning numbers and scoring formulas, in one place.
 *
 * Everything here is a plain function with no Three.js or DOM dependencies,
 * so it's easy to unit-test (see rules.test.ts) and easy to rebalance:
 * change a number here and the whole game follows.
 */

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

/** A section is complete when every stretch of both rails is at least this accurate */
export const COMPLETION_ACCURACY = 0.8;

/**
 * ...and no hump anywhere in it may stand more than this many tolerances
 * above the target. Without this, narrow damage (head checks, gauge-face
 * wear) covered under 20% of the head, so those sections "passed" before
 * any grinding: free sections, and a burst of SECTION COMPLETE pop-ups in
 * the first second of a job. Now every kind of damage needs real work.
 */
export const MAX_HUMP_TOLERANCES = 3;

/**
 * Does a section pass? `accuracy` is its worst stretch's in-tolerance
 * fraction, `deepestHump` the highest point above the target (mm).
 */
export function sectionPasses(accuracy: number, deepestHump: number, tolerance: number): boolean {
  return accuracy > COMPLETION_ACCURACY && deepestHump <= tolerance * MAX_HUMP_TOLERANCES;
}

// ---------------------------------------------------------------------------
// Grinding physics
// ---------------------------------------------------------------------------

/** Forward speed while the stones are down (m/s) — the player only aims */
export const GRIND_SPEED = 2.0;

/** Heat lost per second while the stones are lifted */
export const COOL_RATE = 8;

/** Lateral contact position (mm) for a stone angle (degrees) */
export function stoneGrindX(angleDeg: number): number {
  return angleDeg * 0.7;
}

/**
 * Contact width (mm): more pressure squashes the contact patch narrower.
 * ~11 mm at 85% (a precise cut for head checks), 16 mm at 50%, ~19 mm at 30%.
 * (Was 10 + (100 − p) × 0.08: the play-test found light-pressure work, the
 * right technique for a flattened crown or corrugation, so narrow that broad
 * damage took 6–10 passes. Light pressure now really means a wide stone.)
 */
export function stoneContactWidth(pressure: number): number {
  return 9 + (100 - pressure) * 0.14;
}

/**
 * Net heat change per second while grinding, from the average stone pressure.
 * ~0/s at 25% pressure, ~3/s at 50% (overheats in ~25s), ~9/s at 100% (~9s).
 */
export function heatRatePerSec(avgPressure: number): number {
  return avgPressure * 0.12 - 3;
}

/**
 * How hard the stones cut at a given heat:
 *   below 60  normal (×1)
 *   60–80     the "hot cut" zone: ×1.25 — faster, but one slip over 80
 *             overheats (breaks your combo, spoils a perfect pass)
 *   above 80  overheated: glazed stones barely cut (×0.5)
 */
export function heatPenalty(heat: number): number {
  return heat > 80 ? 0.5 : heat > 60 ? 1.25 : 1.0;
}

/**
 * Stone life lost per mm of metal removed (each rail). At 50% pressure a set
 * lasts ~2.5 minutes of grinding: one or two changes on a full job. (The
 * play-test found 55 here wore a set out in ~35 s. Lowered 7.5 → 5.8 when
 * the cut rate went up 30%, so a set still lasts as long.)
 */
export const STONE_WEAR = 5.8;

/**
 * Below this pressure a stone is lifted clear of its rail: it doesn't cut.
 * Lets you finish one rail while the other still needs work (the play-test
 * found a finished rail was always over-ground while the other was worked).
 */
export const STONE_LIFT_PRESSURE = 5;

/**
 * Metal removed per second at the stone centre (mm): ~0.05 at 50%, ~0.085 at
 * 100%, none when lifted. (Raised ~25% after an earlier play-test, then
 * another 30% in round 4: Medium-and-up jobs ran 18–30+ minutes.)
 */
export function removalRatePerSec(pressure: number): number {
  if (pressure < STONE_LIFT_PRESSURE) return 0;
  return 0.0195 + pressure * 0.00065;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/**
 * Stars (1-3) for finishing one section. Efficiency rewards accuracy and
 * penalises extra passes and over-grind damage.
 */
export function sectionStars(accuracy: number, passes: number, damage: number): number {
  const efficiency = accuracy / (1 + Math.max(1, passes) * 0.12 + damage * 0.05);
  return efficiency > 0.8 ? 3 : efficiency > 0.6 ? 2 : 1;
}

/**
 * Final job stars (1-5) from the post-grind RQI, minus one per delayed
 * revenue train. Never below 1.
 */
export function jobStars(rqiAfter: number, missedWindows: number): number {
  const base = rqiAfter >= 95 ? 5 : rqiAfter >= 85 ? 4 : rqiAfter >= 75 ? 3 : rqiAfter >= 60 ? 2 : 1;
  return Math.max(1, base - missedWindows);
}

/**
 * How far a section is toward passing, 0..1, for the progress fill.
 * Based on the section's average accuracy now vs at job start. Capped at
 * 0.95 until the section is actually complete, so "full" always means done.
 */
export function sectionProgress(startMean: number, nowMean: number, completed: boolean): number {
  if (completed) return 1;
  if (startMean >= COMPLETION_ACCURACY) return nowMean >= COMPLETION_ACCURACY ? 0.95 : 0;
  return Math.max(0, Math.min(0.95, (nowMean - startMean) / (COMPLETION_ACCURACY - startMean)));
}

/**
 * Fastest speed allowed `distanceAhead` metres before a lower speed limit,
 * such that braking at `brake` m/s² still gets down to `limit` in time
 * (v² = limit² + 2·brake·distance). Used for slow orders.
 */
export function approachSpeedLimit(limit: number, brake: number, distanceAhead: number): number {
  return Math.sqrt(limit * limit + 2 * brake * Math.max(0, distanceAhead));
}

// ---------------------------------------------------------------------------
// Driving assists: "cruise to next" and "back up for another pass"
// ---------------------------------------------------------------------------

/**
 * Where the autopilot stops, measured INTO the section from its start line
 * (m). Stopping a little inside means the stones are already over the
 * section, so the game agrees you're "in" it (stopping 0.1 m short used to
 * leave the grinder in the previous section).
 */
export const AUTOPILOT_STOP_INTO = 0.6;
/** Comfortable braking for the autopilot (m/s²): gentler than the slow-order brake */
export const AUTOPILOT_BRAKE = 6;
/** Two W taps closer together than this (s) start "cruise to next" */
export const CRUISE_DOUBLE_TAP = 0.35;

/**
 * Autopilot speed for a stop `gap` metres away: as fast as allowed, but slow
 * enough to stop on the spot at AUTOPILOT_BRAKE (v = √(2·brake·gap)). A
 * small floor (0.6 m/s) keeps it creeping the last few centimetres.
 */
export function autopilotSpeed(gap: number, maxSpeed: number): number {
  const d = Math.abs(gap);
  return Math.min(maxSpeed, Math.max(0.6, Math.sqrt(2 * AUTOPILOT_BRAKE * d)));
}

// ---------------------------------------------------------------------------
// Stone angle "detents": the angle moves in whole-degree clicks
// ---------------------------------------------------------------------------

/** Holding an angle key: wait this long (s) after the first click before repeating */
export const DETENT_REPEAT_DELAY = 0.16;
/** Repeat rate right after the delay (degrees per second) */
export const DETENT_SLOW_RATE = 18;
/** Repeat rate after holding for a while (degrees per second): the old smooth speed */
export const DETENT_FAST_RATE = 60;
/** Seconds of holding (after the delay) to reach the fast rate */
export const DETENT_ACCEL_TIME = 0.5;

/**
 * Degrees per second while an angle key has been held for `held` seconds.
 * 0 before the repeat delay (the first click is a single 1° step), then it
 * speeds up from DETENT_SLOW_RATE to DETENT_FAST_RATE.
 */
export function detentRate(held: number): number {
  if (held < DETENT_REPEAT_DELAY) return 0;
  const t = Math.min(1, (held - DETENT_REPEAT_DELAY) / DETENT_ACCEL_TIME);
  return DETENT_SLOW_RATE + (DETENT_FAST_RATE - DETENT_SLOW_RATE) * t;
}

/**
 * Linked stones: when the two rails' worst humps want angles further apart
 * than this (degrees), a hint suggests nudging one rail on its own.
 */
export const LINKED_SPLIT_HINT = 8;

// ---------------------------------------------------------------------------
// Fairness: no fines before the player could react
// ---------------------------------------------------------------------------

/** Nothing can fine the player in the first seconds of a job */
export const JOB_START_GRACE = 10;
/**
 * A hazard's warning must have been on screen this long (s) before breaking
 * its rule costs money (work crews, quiet zones, switches).
 */
export const FINE_REACTION_SECONDS = 2;

/**
 * Can a fine be given now? Only after the job's opening grace period, and
 * only once the player has seen the warning for at least the reaction time.
 */
export function fineAllowed(playTime: number, warnedFor: number): boolean {
  return playTime >= JOB_START_GRACE && warnedFor >= FINE_REACTION_SECONDS;
}

// ---------------------------------------------------------------------------
// Job events: fines and bonuses (dollars). Rebalance here.
// ---------------------------------------------------------------------------
export const EVENT_PAY = {
  /** Passing a work crew over the limit */
  safetyFine: 300,
  /** Running over a broken rail */
  brokenRailFine: 800,
  /** Letting a lineside fire spread */
  fireFine: 400,
  /** Putting a fire out in time */
  fireOut: 100,
  /** ...just before it would have spread */
  fireCloseCall: 250,
  /** Asking dispatch to hold the revenue train (before rank perks) */
  trainHold: 500,
  /** Clearing a section with the revenue train under 15 s away */
  trainCloseCall: 250,
  /** Finishing a section in no more passes than estimated */
  underPar: 30,
  /** Per second the revenue train is still away when the job ends */
  earlyClearPerSecond: 4,
} as const;

/**
 * Revenue-train countdowns are this many times longer on each difficulty.
 * Easy contracts should be nearly impossible to miss for a decent player
 * (the play-test once found 2 missed trains on the easiest job).
 */
export const TRAIN_WINDOW_SCALE: Record<string, number> = {
  Easy: 1.75,
  Medium: 1.3,
  Hard: 1.1,
  Expert: 1.0,
};
