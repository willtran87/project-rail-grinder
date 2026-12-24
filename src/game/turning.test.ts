import { describe, it, expect } from 'vitest';
import { passEstimate } from './defects';
import { cutDirection, planTurn, OVERSHOOT, TURN_INSET, TURN_REACH, type TurnState } from './turning';

// Four 20 m sections starting at 50 m, like a real (short) job
const section = (i: number) => ({ from: 50 + i * 20, to: 70 + i * 20 });

describe('which way the stones cut', () => {
  const at = (over: Partial<Parameters<typeof cutDirection>[0]>) => cutDirection({
    speed: 0, pos: 60, last: 1, sameSection: true, stretch: section(0), ...over,
  });
  it('follows the train when it is rolling', () => {
    expect(at({ speed: 2, last: -1 })).toBe(1);
    expect(at({ speed: -2 })).toBe(-1);
  });
  it('backing up to the start by hand still grinds forward', () => {
    expect(at({ speed: -2, pos: 52 })).toBe(1);
  });
  it('standing still: carries on the way it was going', () => {
    expect(at({ last: 1 })).toBe(1);
    expect(at({ last: -1 })).toBe(-1);
  });
  it('standing at either end: grinds back into the section', () => {
    expect(at({ last: 1, pos: 69.4 })).toBe(-1);
    expect(at({ last: -1, pos: 50.6 })).toBe(1);
  });
  it('a new section, finished track or no section: forward', () => {
    expect(at({ last: -1, sameSection: false })).toBe(1);
    expect(at({ last: -1, stretch: null })).toBe(1);
    expect(at({ speed: -3, stretch: null })).toBe(1);
  });
});

describe('pass estimate', () => {
  it('more metal means more passes, and never less than one', () => {
    expect(passEstimate('wear', 0)).toBe(1);
    expect(passEstimate('gaugeFace', 0.01)).toBe(1);
    expect(passEstimate('wear', 0.25)).toBeGreaterThan(passEstimate('wear', 0.1));
  });
  it('broad damage takes more passes than narrow damage of the same height', () => {
    expect(passEstimate('wear', 0.2)).toBeGreaterThan(passEstimate('headCheck', 0.2));
  });
  it('faster-cutting stones need fewer', () => {
    expect(passEstimate('wear', 0.25, 1.5)).toBeLessThan(passEstimate('wear', 0.25));
  });
});

describe('turning around', () => {
  const plan = (over: Partial<TurnState>) => planTurn({
    pos: 60, heading: 1, cutting: true, current: 0, home: 0, done: [false, false, false, false],
    section, workable: section, ...over,
  });
  it('grinding: turns on the spot, both ways', () => {
    expect(plan({ pos: 69 })).toEqual({ section: 0, dir: -1, entry: 69 });
    expect(plan({ pos: 51, heading: -1 })).toEqual({ section: 0, dir: 1, entry: 51 });
  });
  it('a little into the next section: goes back to the one you were working on', () => {
    expect(plan({ pos: 70 + OVERSHOOT - 1, current: 1 })).toEqual({ section: 0, dir: -1, entry: 70 - TURN_INSET });
    // …but once well into the next one, it means that one
    expect(plan({ pos: 70 + OVERSHOOT + 1, current: 1 })).toMatchObject({ section: 1, dir: -1 });
  });
  it('rolled out of the start backward: comes back in forward', () => {
    expect(plan({ pos: 48, heading: -1, current: -1 })).toEqual({ section: 0, dir: 1, entry: 50 + TURN_INSET });
  });
  it('never returns to a finished section', () => {
    expect(plan({ pos: 75, current: 1, done: [true, false, false, false] })).toMatchObject({ section: 1 });
    expect(plan({ pos: 60, done: [true, false, false, false] })).toBeNull();
  });
  it('over finished track it reaches further back, but not forever', () => {
    const done = [false, true, true, true];
    expect(plan({ pos: 70 + TURN_REACH - 1, current: 2, done })).toMatchObject({ section: 0, dir: -1 });
    expect(plan({ pos: 70 + TURN_REACH + 1, current: 2, done })).toBeNull();
  });
  it('stones up: lines up at the nearer end; pressing again there picks the other end', () => {
    expect(plan({ cutting: false, pos: 66 })).toEqual({ section: 0, dir: -1, entry: 70 - TURN_INSET });
    expect(plan({ cutting: false, pos: 54 })).toEqual({ section: 0, dir: 1, entry: 50 + TURN_INSET });
    expect(plan({ cutting: false, pos: 70 - TURN_INSET, heading: -1 })).toMatchObject({ dir: 1 });
  });
  it('a switch at the end of a section: grinds back from before the switch', () => {
    const workable = (i: number) => ({ from: section(i).from, to: section(i).to - 5.5 });
    expect(plan({ cutting: false, pos: 68, workable })).toEqual({ section: 0, dir: -1, entry: 64.5 - TURN_INSET });
  });
});
