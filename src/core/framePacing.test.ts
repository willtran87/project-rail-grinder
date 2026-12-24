/** Tests for even frame timing (framePacing.ts) */

import { describe, it, expect } from 'vitest';
import { FramePacer, refreshesPerFrame } from './framePacing';

/** Run a pacer on a `hz` screen; returns the steps (ms) of the drawn frames once it has settled */
function run(hz: number, cap: number, refreshes = 600, missed: (i: number) => boolean = () => false): number[] {
  const p = new FramePacer();
  const steps: number[] = [];
  for (let i = 0; i < refreshes; i++) {
    if (missed(i)) continue;
    const s = p.next(i * 1000 / hz, cap);
    if (s !== null && i > 100) steps.push(s * 1000);
  }
  return steps;
}

describe('refreshesPerFrame', () => {
  it('turns a 60 fps cap into a steady rhythm for each kind of screen', () => {
    const fps = (hz: number) => hz / refreshesPerFrame(1000 / hz, 60);
    expect(fps(60)).toBe(60);
    expect(fps(75)).toBe(75);
    expect(fps(90)).toBe(90);
    expect(fps(120)).toBe(60);
    expect(fps(144)).toBe(72);
    expect(fps(165)).toBe(55);
    expect(fps(240)).toBe(60);
  });
  it('no cap = every refresh', () => {
    expect(refreshesPerFrame(1000 / 144, 0)).toBe(1);
  });
});

describe('FramePacer', () => {
  it('every step is the same length, capped or not, on any screen', () => {
    for (const hz of [59.94, 60, 75, 120, 144, 165, 240]) {
      for (const cap of [0, 60]) {
        const steps = run(hz, cap);
        expect(Math.max(...steps) - Math.min(...steps), `${hz} Hz, cap ${cap}`).toBeLessThan(0.01);
      }
    }
  });
  it('the steps add up to the real time that passed', () => {
    const steps = run(144, 60, 1000);
    expect(steps.reduce((a, b) => a + b, 0)).toBeCloseTo((1000 - 101) * 1000 / 144, -2);
  });
  it('a 60 Hz screen never skips a refresh because of the 60 fps cap', () => {
    expect(run(60.02, 60, 5000).length).toBe(5000 - 101);
  });
  it('missed refreshes are caught up straight away, with a longer step', () => {
    const steps = run(60, 60, 600, (i) => i % 50 === 25);
    expect(Math.max(...steps)).toBeCloseTo(2000 / 60, 1);
    expect(steps.length).toBeGreaterThan(480);
  });
  it('a long pause is one short step, not a jump', () => {
    const p = new FramePacer();
    p.next(0, 0); p.next(16.7, 0);
    expect(p.next(9000, 0)).toBe(0.1);
  });
});
