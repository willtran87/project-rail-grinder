/**
 * carPark - The beach car park at the end of the coast route's road, and how a
 * car uses it.
 *
 * The sea is only ~15 m from the track there, so the car park is built out
 * over the beach on a sea wall. A car drives up the ramp and straight into its
 * bay, stays a while, then leaves the way a real one has to:
 *
 *      sea                                              track
 *       |  bays          2. turns and drives off         ||
 *       |  [ ]        .-<-.                              ||
 *       |  [ ]        |   '------->------- lane out -->  ||
 *       |  [car]<-----|-------------<----- lane in  <--  ||
 *       |  [ ]    '->-'  1. backs out, swinging round    ||
 *
 * Everything is measured from the level crossing: x = metres from the main
 * track (negative = the sea side), z = metres along the track.
 *
 * Pure maths (no Three.js), so it can be unit-tested. Landmarks builds the
 * car park itself and moves the car.
 */

/** The ramp starts here (m from the track)... */
export const RAMP_FROM = 8.2;
/** ...and is up at the car park's level here */
export const RAMP_TO = 12.5;
/** How far the car park's surface is above the road at the crossing (m): clear of the sea */
export const PARK_TOP = 0.43;
/** Its far edge, the sea wall */
export const PARK_FAR = 29.5;
/** Half its length along the track */
export const PARK_HALF = 13;
/** The middle of a parked car */
export const BAY_X = 24.5;
/** The middle of each bay, along the track (one of them is in line with the lane in) */
export const BAYS = [-10.8, -7.7, -4.6, -1.5, 1.6, 4.7, 7.8, 10.9];
/** The bays with cars that stay parked all day (well clear of the one that comes and goes) */
export const TAKEN = [-10.8, -4.6, 7.8, 10.9];

/** The lanes, either side of the road's centre line (cars keep right) */
const LANE_IN = 1.6;
const LANE_OUT = -1.6;

/** Turning circle of a car (m) */
const TURN = 5.5;
const QUARTER = (Math.PI / 2) * TURN;
/** The way out, piece by piece: back straight, back round, forward, round, and away */
const BACK = 1.5;
const AWAY = LANE_IN + TURN - (LANE_OUT + TURN);
/** Where the way out joins the lane again (m from the track) */
const JOIN = BAY_X - BACK - TURN * 2;
/** Length of the way out from the bay to there (m) */
const OUT_LENGTH = BACK + QUARTER + AWAY + QUARTER;
/** Along the way out, where it stops backing and drives forward */
const SWITCH = BACK + QUARTER;

/** A car's "distance along the road" as it starts to leave its bay (see stepCrossingCar) */
export const LEAVE_FROM = -(JOIN + OUT_LENGTH);

/** Height of the ramp and car park above the crossing at x (m) */
export function parkHeight(x: number): number {
  const t = (-x - RAMP_FROM) / (RAMP_TO - RAMP_FROM);
  return PARK_TOP * Math.max(0, Math.min(1, t));
}

export interface CarPose {
  x: number;
  z: number;
  /** Which way it faces (turn about the vertical: π/2 = toward the track) */
  yaw: number;
}

/**
 * Where a car is, on the sea side of the crossing.
 * @param along - its distance along the road: on the way in simply x, on the
 *                way out counted up from LEAVE_FROM
 */
export function parkPose(along: number, dir: -1 | 1): CarPose {
  if (dir < 0) return { x: Math.max(-BAY_X, along), z: LANE_IN, yaw: -Math.PI / 2 };
  let s = along - LEAVE_FROM;
  if (s >= OUT_LENGTH) return { x: along, z: LANE_OUT, yaw: Math.PI / 2 };
  s = Math.max(0, s);
  // 1. Backing out, straight at first (still facing the sea)
  if (s < BACK) return { x: -BAY_X + s, z: LANE_IN, yaw: Math.PI * 1.5 };
  s -= BACK;
  // ...then swinging its tail round
  if (s < QUARTER) {
    const a = s / TURN;
    return { x: -BAY_X + BACK + TURN * Math.sin(a), z: LANE_IN + TURN * (1 - Math.cos(a)), yaw: Math.PI * 1.5 - a };
  }
  s -= QUARTER;
  // 2. Forward, along the bays...
  if (s < AWAY) return { x: -JOIN - TURN, z: LANE_IN + TURN - s, yaw: Math.PI };
  s -= AWAY;
  // ...and round into the lane out
  const a = s / TURN;
  return { x: -JOIN - TURN * Math.cos(a), z: LANE_OUT + TURN * (1 - Math.sin(a)), yaw: Math.PI - a };
}

/** The fastest a careful driver goes at this point of the car park (m/s) */
export function parkSpeed(along: number, dir: -1 | 1): number {
  if (dir < 0) {
    // Slowing for the entrance, then rolling gently to a stop in the bay
    const entrance = Math.sqrt(9 + 6 * Math.max(0, along + RAMP_TO));
    return Math.min(entrance, 0.12 + Math.sqrt(2.4 * Math.max(0, along + BAY_X)));
  }
  const s = along - LEAVE_FROM;
  if (s < SWITCH) return Math.min(1.5, 0.12 + Math.sqrt(2 * (SWITCH - s))); // backing out
  return Math.min(s < OUT_LENGTH ? 3 : 9, 0.12 + Math.sqrt(3 * (s - SWITCH)));
}
