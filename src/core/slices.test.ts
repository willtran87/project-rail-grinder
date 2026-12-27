/** Tests for doing a long job a little at a time: the same work, in the same order, with the browser getting its turns */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrameBudget, nextFrame, part, runInSlices, runNow, type Steps } from './slices';

let clock = 0;
let frames = 0;
beforeEach(() => {
  clock = 0; frames = 0;
  vi.stubGlobal('document', { visibilityState: 'visible' });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames++; queueMicrotask(() => { clock += 16; f(); }); return 1; });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Ten bits of work that take 10 ms each */
function* job(log: number[]): Steps {
  for (let i = 0; i < 10; i++) {
    log.push(i);
    clock += 10;
    yield (i + 1) / 10;
  }
}

describe('a long job in slices', () => {
  it('does the same work in the same order as doing it all at once', async () => {
    const atOnce: number[] = [], sliced: number[] = [];
    runNow(job(atOnce));
    expect(frames).toBe(0);
    await runInSlices(job(sliced));
    expect(sliced).toEqual(atOnce);
  });

  it('lets the browser draw a frame whenever its time is used up, and not more often', async () => {
    await runInSlices(job([]), undefined, 30);
    expect(frames).toBe(3); // 100 ms of work, 30 ms per frame
    frames = 0;
    await runInSlices(job([]), undefined, 1000);
    expect(frames).toBe(0);
  });

  it('reports progress that only goes up, also through parts of parts', async () => {
    function* whole(): Steps { yield* part(job([]), 0, 0.5); yield* part(job([]), 0.5, 1); }
    const seen: number[] = [];
    await runInSlices(whole(), (p) => seen.push(p));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen[0]).toBeCloseTo(0.05);
    expect(seen.at(-1)).toBeCloseTo(1);
  });

  it('passes an error on instead of hanging', async () => {
    function* broken(): Steps { yield 0.1; throw new Error('no track'); }
    await expect(runInSlices(broken())).rejects.toThrow('no track');
  });

  it('carries on in a tab in the background, where the browser draws no frames', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    await nextFrame();
    const budget = new FrameBudget(5);
    clock += 6;
    await budget.rest();
  });
});
