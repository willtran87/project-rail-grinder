import { describe, expect, it } from 'vitest';
import {
  BAR, FIRST_WORDS, LINES, LOGO_AT, OPENING_FREIGHT_SPEED, OPENING_SECONDS, SHOTS, STONES_DROP, blackAt, framingAt, freightAt,
  grinderAt, grinderShown, shotAt, shownAt, skyAt,
} from './openingPlan';
import { wantsOpening } from './openingSeen';

describe('the opening film: its script', () => {
  it('always has a shot, except in the black before the stones drop', () => {
    for (let t = 0; t < OPENING_SECONDS; t += 0.05) {
      if (!shotAt(t)) expect(blackAt(t), `nothing to see at ${t.toFixed(2)} s`).toBe(1);
    }
  });

  it('cuts on the music: every shot starts on a whole bar', () => {
    for (const shot of SHOTS) expect(shot.from % 1, shot.name).toBe(0);
    expect(STONES_DROP).toBe(SHOTS.find((s) => s.name === 'stones')!.from * BAR);
  });

  it('shows words long enough to read them, one at a time', () => {
    // (about 3 words a second, plus a moment to notice them)
    const words = (text: string) => text.split(/\s+/).length;
    for (const l of LINES) expect((l.to - l.from) * BAR, l.text).toBeGreaterThan(0.5 + words(l.text) / 5);
    for (let i = 1; i < LINES.length; i++) expect(LINES[i].from).toBeGreaterThanOrEqual(LINES[i - 1].to);
    expect(words(FIRST_WORDS)).toBeLessThan(8);
    expect(OPENING_SECONDS - LOGO_AT).toBeGreaterThan(4);
  });

  it('keeps the film short', () => { expect(OPENING_SECONDS).toBeLessThan(45); });

  it('starts and ends every camera move where the plan says', () => {
    for (const shot of SHOTS) {
      framingAt(shot, 0).forEach((v, i) => expect(v, shot.name).toBeCloseTo(shot.path[0][i], 6));
      framingAt(shot, 1).forEach((v, i) => expect(v, shot.name).toBeCloseTo(shot.path.at(-1)![i], 6));
      const tall = shot.tall ?? shot.path; // (an upright phone)
      framingAt(shot, 1, 1, true).forEach((v, i) => expect(v, shot.name).toBeCloseTo(tall.at(-1)![i], 6));
    }
  });

  it('moves the camera less with Reduced motion', () => {
    const dawn = SHOTS.find((s) => s.name === 'dawn')!;
    const travel = (motion: number) => Math.abs(framingAt(dawn, 1, motion)[0] - framingAt(dawn, 0, motion)[0]);
    expect(travel(0.25)).toBeLessThan(travel(1) * 0.6);
  });

  it('only moves the grinder to another place when a new shot begins', () => {
    for (let t = 6 * BAR; t < OPENING_SECONDS - 0.05; t += 0.05) {
      const step = Math.abs(grinderAt(t + 0.05) - grinderAt(t));
      if (step < 1.5) continue;
      expect(shotAt(t)?.shot, `jumps at ${t.toFixed(2)} s`).not.toBe(shotAt(t + 0.05)?.shot);
    }
  });

  it('has the freight first and the grinder after it, never both', () => {
    expect(freightAt(1)).toBeCloseTo(freightAt(0)! + OPENING_FREIGHT_SPEED);
    for (let t = 0; t < OPENING_SECONDS; t += 0.25) expect(freightAt(t) !== null && grinderShown(t)).toBe(false);
  });

  it('goes from dusk through the night to dawn, never back', () => {
    for (let t = 0.1; t < OPENING_SECONDS; t += 0.1) expect(skyAt(t)).toBeGreaterThanOrEqual(skyAt(t - 0.1));
    expect(skyAt(0)).toBeGreaterThanOrEqual(2);
    expect(skyAt(LOGO_AT)).toBeGreaterThan(3.8);
  });

  it('fades words in and out', () => {
    expect(shownAt(1 * BAR, 1, 2)).toBe(0);
    expect(shownAt(1.5 * BAR, 1, 2)).toBe(1);
    expect(shownAt(2 * BAR, 1, 2)).toBe(0);
  });
});

describe('when the opening plays', () => {
  const usual = { asked: false, seen: true, continuing: false, robot: false, address: '' };
  it('the first time only, unless you ask for it', () => {
    expect(wantsOpening({ ...usual, seen: false })).toBe(true);
    expect(wantsOpening(usual)).toBe(false);
    expect(wantsOpening({ ...usual, asked: true })).toBe(true);
  });
  it('never in the way of CONTINUE, or of the test scripts', () => {
    expect(wantsOpening({ ...usual, seen: false, continuing: true })).toBe(false);
    expect(wantsOpening({ ...usual, seen: false, robot: true })).toBe(false);
    expect(wantsOpening({ ...usual, robot: true, address: '?opening' })).toBe(true);
  });
});
