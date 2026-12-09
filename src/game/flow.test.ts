import { describe, it, expect } from 'vitest';
import { FlowTracker, FLOW_ENTER_SECONDS, FLOW_GRACE_SECONDS } from './flow';

/** Run the tracker for `seconds` in 0.1 s steps; returns every change seen */
function run(t: FlowTracker, seconds: number, onTarget: boolean, playing = true): string[] {
  const seen: string[] = [];
  for (let i = 0; i < Math.round(seconds * 10); i++) {
    const c = t.update(0.1, onTarget, playing);
    if (c) seen.push(c);
  }
  return seen;
}

describe('FlowTracker', () => {
  it('enters the groove after FLOW_ENTER_SECONDS on target, once', () => {
    const t = new FlowTracker();
    expect(run(t, FLOW_ENTER_SECONDS - 0.3, true)).toEqual([]);
    expect(t.inFlow).toBe(false);
    expect(run(t, 1, true)).toEqual(['enter']);
    expect(t.inFlow).toBe(true);
    expect(run(t, 5, true)).toEqual([]); // no repeats
  });

  it('forgives a short slip while building up, but not a long one', () => {
    const t = new FlowTracker();
    run(t, 3, true);
    run(t, 0.3, false);          // short slip: still counting
    expect(t.onFor).toBeGreaterThan(2.9);
    run(t, 1, false);            // long slip: start again
    expect(t.onFor).toBe(0);
  });

  it('survives brief off-target moments in the groove, then breaks', () => {
    const t = new FlowTracker();
    run(t, FLOW_ENTER_SECONDS + 0.1, true);
    expect(run(t, FLOW_GRACE_SECONDS - 0.3, false)).toEqual([]);
    run(t, 0.5, true);
    expect(t.inFlow).toBe(true);
    expect(run(t, FLOW_GRACE_SECONDS + 0.3, false)).toEqual(['exit']);
    expect(t.inFlow).toBe(false);
  });

  it('ends at once when play stops (pause / job end)', () => {
    const t = new FlowTracker();
    run(t, FLOW_ENTER_SECONDS + 0.1, true);
    expect(t.update(0.1, true, false)).toBe('exit');
    expect(t.update(0.1, true, false)).toBe(null); // only once
    expect(t.onFor).toBe(0);
  });

  it('reports build-up progress', () => {
    const t = new FlowTracker();
    run(t, FLOW_ENTER_SECONDS / 2, true);
    expect(t.buildUp).toBeCloseTo(0.5, 1);
    run(t, FLOW_ENTER_SECONDS, true);
    expect(t.buildUp).toBe(1);
  });
});
