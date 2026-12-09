import { describe, it, expect } from 'vitest';
import { pickNextTarget, sectionEta, freightDue, nextFreightGap, PLAN_DRIVE_SPEED } from './planning';

describe('pickNextTarget', () => {
  const done = [true, false, false, true, false];
  it('picks the nearest unfinished section', () => {
    expect(pickNextTarget(done, 3, -1)).toBe(2);
    expect(pickNextTarget(done, 0, -1)).toBe(1);
  });
  it('a chosen unfinished section wins', () => {
    expect(pickNextTarget(done, 1, 4)).toBe(4);
  });
  it('a chosen section that is done (or out of range) is ignored', () => {
    expect(pickNextTarget(done, 1, 3)).toBe(1);
    expect(pickNextTarget(done, 1, 9)).toBe(1);
  });
  it('-1 when everything is done', () => {
    expect(pickNextTarget([true, true], 0, 1)).toBe(-1);
  });
});

describe('sectionEta', () => {
  it('adds driving time and the passes still needed', () => {
    const near = sectionEta(100, 100, 20, 1);
    const far = sectionEta(100, 100 + PLAN_DRIVE_SPEED * 10, 20, 1);
    expect(far - near).toBeCloseTo(10);
    expect(sectionEta(100, 100, 20, 3)).toBeGreaterThan(sectionEta(100, 100, 20, 1));
  });
  it('counts at least one pass', () => {
    expect(sectionEta(0, 0, 20, 0)).toBe(sectionEta(0, 0, 20, 1));
  });
});

describe('celebration freight', () => {
  it('runs every 2nd–3rd section and always for the last', () => {
    expect(freightDue(1, 2, false)).toBe(false);
    expect(freightDue(2, 2, false)).toBe(true);
    expect(freightDue(2, 3, false)).toBe(false);
    expect(freightDue(0, 3, true)).toBe(true);
    expect(nextFreightGap(2)).toBe(3);
    expect(nextFreightGap(3)).toBe(2);
  });
});
