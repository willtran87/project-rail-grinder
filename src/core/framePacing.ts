/**
 * framePacing.ts - Keep motion even: which screen refreshes to draw on, and
 * how much time each drawn frame stands for.
 *
 * WHY: a game can average a perfect 60 fps and still look jerky. Two causes:
 *
 * 1. MEASURING TIME AT THE WRONG MOMENT. If each frame asks "what time is it
 *    now?", the answer depends on how busy the browser was just before, so
 *    the steps come out like 14, 19, 16, 18 ms although the screen shows every
 *    frame for exactly 16.7 ms. The world then moves in uneven steps. The
 *    browser hands every animation frame the time of its screen refresh:
 *    using that instead gives steps that match what the eye sees.
 *
 * 2. A FRAME CAP THAT DOESN'T FIT THE SCREEN. 60 fps on a 144 Hz screen means
 *    showing one frame for 2 refreshes, the next for 3, and so on: visible
 *    judder. Drawing on every 2nd refresh (a steady 72 fps) looks far
 *    smoother, so the cap is turned into "draw every Nth refresh".
 *
 * Plain numbers in and out (no browser needed), so it's unit-tested.
 */

/** Longest step one frame may stand for (s): no huge jumps after a pause */
const MAX_STEP = 0.1;

/**
 * Draw on every how-many-th refresh to stay near `capFps`.
 * Slightly over the cap beats far under it: 75 and 90 Hz screens draw every
 * refresh, 120 → 60 fps, 144 → 72 fps, 165 → 55 fps, 240 → 60 fps.
 */
export function refreshesPerFrame(refreshMs: number, capFps: number): number {
  if (capFps <= 0 || refreshMs <= 0) return 1;
  return Math.max(1, Math.floor(1000 / refreshMs / capFps + 0.4));
}

export class FramePacer {
  /** How long one refresh of this screen lasts (ms), learned while running */
  refreshMs = 1000 / 60;
  private lastRefresh = -1;
  private lastFrame = -1;
  /** Refreshes since the last drawn frame */
  private waited = 0;
  /** The latest gaps between refreshes, to learn refreshMs from */
  private gaps: number[] = [];

  /**
   * Call on every screen refresh with the time the browser passed in.
   * @returns the seconds this frame stands for, or null to skip this refresh
   */
  next(time: number, capFps: number): number | null {
    if (this.lastRefresh >= 0) this.learn(time - this.lastRefresh);
    this.lastRefresh = time;
    if (this.lastFrame < 0) { this.lastFrame = time; return 1 / 60; }

    this.waited++;
    const every = refreshesPerFrame(this.refreshMs, capFps);
    // Late already (a slow machine missed refreshes)? Then draw right away
    const overdue = time - this.lastFrame >= (every - 0.5) * this.refreshMs;
    if (this.waited < every && !overdue) return null;
    this.waited = 0;
    const step = Math.max(0, time - this.lastFrame) / 1000;
    this.lastFrame = time;
    return Math.min(MAX_STEP, step);
  }

  /**
   * The shortest gaps are single refreshes (longer ones are missed refreshes),
   * so take a low one out of the last 40: missed frames can't fool it.
   */
  private learn(gap: number): void {
    if (gap < 2 || gap > 50) return; // two callbacks at once, or a pause
    this.gaps.push(gap);
    if (this.gaps.length < 40) return;
    this.gaps.sort((a, b) => a - b);
    this.refreshMs = this.gaps[10];
    this.gaps.length = 0;
  }
}
