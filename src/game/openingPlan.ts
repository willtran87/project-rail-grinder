/**
 * openingPlan.ts - The script of the cinematic opening: which shot, which
 * words and what light at every moment. Only numbers and text (no Three.js),
 * so changing the film means changing this file.
 *
 *   session/OpeningCinematic.ts  films it: moves the camera, trains and sky
 *   ui/OpeningTitles.ts          the words, black bars, logo and SKIP button
 *   audio/OpeningTheme.ts        the music and the freight's thunder
 *
 * Everything is timed in BARS of the music (4 beats at 96 bpm = 2.5 s), so
 * every cut lands on the beat. Move a shot? Keep it on whole or half bars.
 *
 *   bar  0- 2   WEAR    a freight thunders past at sunset
 *   bar  2- 4           the worn rail it leaves behind
 *   bar  4- 6   NIGHT   the sun goes down over an empty line; the radio
 *   bar  6- 8           a headlight in the dark ... black, silence
 *   bar  8-12   SPARKS  the stones drop: four quick shots
 *   bar 12-17   DAWN    up and away from the shining rail; the logo
 */

/** Seconds per bar of music (96 bpm, like the game's own score) */
export const BAR = 2.5;
/** The whole film (s), from the first shot to the menu */
export const OPENING_SECONDS = 16.6 * BAR;
/** The moment the stones hit the rail (s) */
export const STONES_DROP = 8 * BAR;
/** The moment the logo lands (s) */
export const LOGO_AT = 14 * BAR;

// ---------------------------------------------------------------------------
// The camera
// ---------------------------------------------------------------------------

/**
 * Where the camera is and what it looks at, in metres:
 *   [ahead, right, up,   look ahead, look right, look up,   lens]
 * "ahead" is along the track, "right" is sideways from it: the second track,
 * the freight's, is at right = 5 (on the left of the picture when the camera
 * looks ahead!). "up" is above the top of the rail. The lens is the angle of view in degrees:
 * small = zoomed in, large = wide.
 */
export type Framing = [number, number, number, number, number, number, number];

export interface Shot {
  name: string;
  /** First and last bar */
  from: number;
  to: number;
  /** What "ahead" is measured from: the start of the line, or the grinder (it moves along) */
  on: 'line' | 'grinder';
  /** The camera glides through these, evenly spaced in time */
  path: Framing[];
  /** Another path for an upright phone, where the wide one would lose the train */
  tall?: Framing[];
  /** Start and stop gently (for a crane move). Without it: a steady glide, as between two cuts */
  gentle?: boolean;
  /** How hard the ground shakes the camera (m) at the start and end of the shot */
  shake?: [number, number];
}

export const SHOTS: Shot[] = [
  // Between the two tracks, a hand above the gravel: the freight comes straight at us
  { name: 'freight', from: 0, to: 1, on: 'line', shake: [0.02, 0.16],
    path: [[92, 1.7, 0.9, 60, 4.6, 2.3, 42], [92, 1.6, 0.8, 70, 4.8, 2.3, 50]] },
  // Across the line into the sunset, the cars flickering past the sun
  { name: 'sunset', from: 1, to: 2, on: 'line', shake: [0.09, 0.03],
    path: [[92, -7.5, 1.2, 101, 6, 2.9, 52], [95, -7.0, 1.2, 104, 6, 2.9, 52]] },
  // Skimming along the worn rail
  { name: 'rail', from: 2, to: 4, on: 'line',
    path: [[98, -1.35, 0.5, 100.6, -0.72, 0, 44], [110, -1.15, 0.4, 112.6, -0.72, 0, 40]] },
  // The empty line, while the sun goes down and the stars come out
  { name: 'nightfall', from: 4, to: 6, on: 'line', gentle: true,
    path: [[160, -8, 2.6, 192, 12, 7, 58], [167, -9, 4.6, 203, 12, 14, 58]] },
  // A headlight in the dark
  { name: 'headlight', from: 6, to: 7.78, on: 'line', shake: [0, 0.07],
    path: [[262, -3.6, 1.1, 226, -0.9, 2.1, 29], [262, -3.4, 1.0, 232, -0.5, 2.2, 32]] },
  // (from here to the next shot: black)
  // The stones hit the rail
  { name: 'stones', from: 8, to: 9, on: 'grinder', shake: [0.12, 0.03],
    path: [[4.4, 2.9, 0.75, 0.6, 0.7, 0.35, 52], [5.0, 2.9, 0.75, 0.8, 0.7, 0.35, 48]] },
  // Low beside the line, all four grinding cars showering sparks
  { name: 'shower', from: 9, to: 10, on: 'grinder', shake: [0.04, 0.04],
    path: [[33, -4.6, 0.9, 6, -0.4, 1.5, 44], [30, -4.9, 0.9, 6, -0.4, 1.5, 44]] },
  // From above: a small island of light in a very dark country
  { name: 'drone', from: 10, to: 11, on: 'grinder',
    path: [[-20, -21, 12, 8, 0, 1, 50], [-3, -25, 13.5, 8, 0, 1, 50]] },
  // So close you can feel it: stones, sparks and glowing steel
  { name: 'glow', from: 11, to: 12, on: 'grinder', shake: [0.03, 0.03],
    path: [[15, 6.8, 0.6, 11.8, 0.72, 0.4, 21], [9.6, 6.8, 0.6, 10.9, 0.72, 0.4, 19]] },
  // Over the shining rail, then up into the sunrise
  { name: 'dawn', from: 12, to: 16.7, on: 'grinder', gentle: true,
    path: [[-70, 0.2, 1.2, -44, -0.4, 1.0, 48], [-80, 3, 5, -20, -8, 5, 50], [-98, 7, 11, -20, -34, 14, 55], [-104, 8, 13, -20, -42, 16, 57]],
    tall: [[-70, 0.2, 1.2, -44, -0.4, 1.0, 58], [-80, 3, 5, -20, -4, 6, 60], [-98, 7, 11, -20, -10, 13, 62], [-104, 8, 13, -20, -12, 15, 62]] },
];

/** The shot at `t` seconds, and how far through it we are (0..1). Null: black, between two shots */
export function shotAt(t: number): { shot: Shot; at: number } | null {
  const bar = t / BAR;
  for (const shot of SHOTS) {
    if (bar < shot.from || bar >= shot.to) continue;
    const at = (bar - shot.from) / (shot.to - shot.from);
    return { shot, at: shot.gentle ? smooth(at) : at };
  }
  return null;
}

/**
 * The camera at `at` (0..1) through a shot: a smooth curve through its path.
 * @param motion - 1 = the full move; less = a smaller one around the middle
 *   of the path (Settings → Reduced motion)
 * @param tall - the picture is taller than it's wide
 */
export function framingAt(shot: Shot, at: number, motion = 1, tall = false): Framing {
  const path = (tall && shot.tall) || shot.path;
  const n = path.length - 1;
  const x = Math.max(0, Math.min(1, 0.5 + (at - 0.5) * motion)) * n;
  const i = Math.max(0, Math.min(n - 1, Math.floor(x)));
  const f = x - i;
  const row = (k: number) => path[Math.max(0, Math.min(n, k))];
  const [a, b, c, d] = [row(i - 1), row(i), row(i + 1), row(i + 2)];
  if (n < 2) return b.map((v, j) => v + (c[j] - v) * f) as Framing; // (two rows: straight there)
  return b.map((_, j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * f
    + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * f * f
    + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * f * f * f)) as Framing;
}

// ---------------------------------------------------------------------------
// The world: light and trains. Lists of [bar, value], straight lines between
// ---------------------------------------------------------------------------

type Keys = [bar: number, value: number][];

/**
 * Time of day, in the game's phases: 2 = dusk, 3 = night, 4 = dawn. A phase
 * holds until .5, then turns into the next (phaseBlend in DayNightCycle.ts).
 */
const SKY: Keys = [[0, 2.35], [2, 2.5], [4, 2.56], [6, 3.0], [12, 3.45], [12, 3.6], [14.4, 4.0], [17, 4.1]];

/** Where the grinder is (m along the line). The same bar twice = a jump, exactly on a cut */
const GRINDER: Keys = [
  [0, -330], [6, -330],        // far behind the camera
  [6, 106], [8, 176],          // rolling up out of the dark, 30 mph
  [8, 180], [9, 187],          // grinding, 6 mph
  [9, 206], [10, 213], [10, 262], [11, 269], [11, 280], [12, 287], [12, 300], [17, 338],
];

/** Where the freight's locomotive is (m along the line), at 74 mph */
const FREIGHT_AT_START = 24;
const FREIGHT_SPEED = 33;
const FREIGHT_GONE = 2; // bar

function valueAt(keys: Keys, t: number): number {
  const bar = t / BAR;
  if (bar <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [b0, v0] = keys[i - 1], [b1, v1] = keys[i];
    if (bar < b1) return v0 + (v1 - v0) * ((bar - b0) / (b1 - b0));
  }
  return keys[keys.length - 1][1];
}

export const skyAt = (t: number): number => valueAt(SKY, t);
export const grinderAt = (t: number): number => valueAt(GRINDER, t);
/** The freight's locomotive (m along the line), or null once it's out of the film */
export const freightAt = (t: number): number | null => (t < FREIGHT_GONE * BAR ? FREIGHT_AT_START + FREIGHT_SPEED * t : null);
export const OPENING_FREIGHT_SPEED = FREIGHT_SPEED;
/** Is the grinder in the picture at all? */
export const grinderShown = (t: number): boolean => t >= 6 * BAR;
/** Are the stones down? */
export const grindingAt = (t: number): boolean => t >= STONES_DROP;
/** The clouds race while the sun goes down (times normal speed) */
export const cloudSpeedAt = (t: number): number => (t >= 4 * BAR && t < 6 * BAR ? 26 : 1);

/** 0 (clear) .. 1 (black): the dips between shots */
export function blackAt(t: number): number {
  const bar = t / BAR;
  const dip = (from: number, down: number, up: number, to: number) =>
    bar <= from || bar >= to ? 0 : bar < down ? (bar - from) / (down - from) : bar <= up ? 1 : 1 - (bar - up) / (to - up);
  // Out of black at the start; a breath before the night; dead black before the stones drop
  return Math.max(bar < 0.12 ? 1 - bar / 0.12 : 0, dip(5.8, 5.98, 6.02, 6.6), bar >= 7.78 && bar < 8 ? 1 : 0);
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

export interface Line {
  /** 'line': low in the picture. 'radio': someone on the radio. 'name': who we're looking at */
  kind: 'line' | 'radio' | 'name';
  from: number;
  to: number;
  /** Small text above it (who is talking) */
  who?: string;
  text: string;
}

/** On black, while the world is being built */
export const FIRST_WORDS = 'Every train leaves a mark.';

export const LINES: Line[] = [
  { kind: 'line', from: 2.3, to: 3.8, text: 'The rail remembers every one.' },
  { kind: 'radio', from: 4.4, to: 5.8, who: 'DISPATCH · MARGE', text: 'That was the last freight tonight, 42. The line is yours until sunup.' },
  { kind: 'name', from: 6.5, to: 7.7, who: 'NIGHT CREW', text: 'Grinder 42' },
  { kind: 'line', from: 12.35, to: 13.75, text: 'By morning, it runs like new.' },
];

/** How long words take to fade in and out (s) */
const FADE = 0.45;

/** How visible something is that shows from `from` to `to` (bars): 0..1, with soft ends */
export function shownAt(t: number, from: number, to: number, fade = FADE): number {
  return Math.max(0, Math.min(1, (t - from * BAR) / fade, (to * BAR - t) / fade));
}

function smooth(x: number): number { return x * x * (3 - 2 * x); }
