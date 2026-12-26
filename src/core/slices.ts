/**
 * slices.ts - Do a long job a little at a time, so the page never freezes.
 *
 * WHY: building a route takes about a second of solid work. Done in one go,
 * the browser can't do anything else in that time: the loading bar stands still
 * and clicks are ignored.
 *
 * HOW: a long function is written as a "generator" (function*). Everywhere it
 * says `yield`, it can be paused and picked up again later, with all its
 * variables as they were. `yield 0.4` also tells the loading bar it's at 40%.
 *   runInSlices(steps)  work for a moment, let the browser draw a frame, go on
 *   runNow(steps)       the same work in one go (tests and play-test scripts)
 */

/** A long job in steps. Each step says how far along the whole job is (0..1) */
export type Steps = Generator<number, void, void>;

/** Do all of it now */
export function runNow(steps: Steps): void {
  while (!steps.next().done) { /* next step */ }
}

/** Do it across as many frames as it needs */
export async function runInSlices(steps: Steps, onProgress: (done: number) => void = () => {}, ms = 30): Promise<void> {
  const budget = new FrameBudget(ms);
  for (let step = steps.next(); !step.done; step = steps.next()) {
    onProgress(step.value);
    await budget.rest();
  }
}

/** Part of a bigger job: its own 0..1 becomes `from`..`to` of the whole */
export function* part(steps: Steps, from: number, to: number): Steps {
  for (const done of steps) yield from + (to - from) * done;
}

/** Allows so many milliseconds of work per frame */
export class FrameBudget {
  private until: number;
  constructor(private readonly ms: number) { this.until = performance.now() + ms; }
  /** Call between two bits of work: waits for the next frame if this one's time is used up */
  async rest(): Promise<void> {
    if (performance.now() < this.until) return;
    await nextFrame();
    this.until = performance.now() + this.ms;
  }
}

/**
 * Wait until the browser has drawn a frame. Browsers draw nothing for a tab in
 * the background, so there it just waits a moment: loading carries on when you
 * look at another tab.
 */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(go, document.visibilityState === 'hidden' ? 10 : 250);
    requestAnimationFrame(go);
  });
}
