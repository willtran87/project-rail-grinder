/**
 * flow.ts - "In the groove" timing (IMPROVEMENTS.md #43). Pure: no Three.js,
 * no DOM, so it's easy to test (flow.test.ts).
 *
 * The idea: keep the stones on target for FLOW_ENTER_SECONDS in a row and
 * you're "in the groove" (gold sparks, a music layer, a tighter camera).
 * Short wobbles don't count against you:
 *   - while BUILDING UP, a slip shorter than BUILD_GRACE_SECONDS is forgiven
 *     (the stones hop over a section joint, you nudge the angle a click)
 *   - once IN the groove, you can be off target for up to
 *     FLOW_GRACE_SECONDS before it breaks
 * Stopping play (pause, menus, the job ending) ends it straight away.
 *
 * Use it like this, once per frame:
 *   const change = tracker.update(dt, onTarget, playing);
 *   if (change === 'enter') ...turn the effects on
 *   if (change === 'exit')  ...turn them off
 */

/** Seconds on target before the groove starts */
export const FLOW_ENTER_SECONDS = 5;
/** Once in the groove: how long you may be off target before it breaks */
export const FLOW_GRACE_SECONDS = 1.2;
/** While building up: how long a slip may be before the count starts again */
export const BUILD_GRACE_SECONDS = 0.5;

export type FlowChange = 'enter' | 'exit' | null;

export class FlowTracker {
  /** True while in the groove */
  inFlow = false;
  /** Seconds on target in the current run */
  onFor = 0;
  /** Seconds off target since the last time you were on it */
  offFor = 0;

  /**
   * @param dt - seconds since the last frame
   * @param onTarget - are the stones down and on the work right now?
   * @param playing - is a job being played (not paused, not over)?
   * @returns 'enter' / 'exit' on the frame the groove starts / ends, else null
   */
  update(dt: number, onTarget: boolean, playing: boolean): FlowChange {
    if (!playing) return this.reset();
    if (onTarget) {
      this.offFor = 0;
      this.onFor += dt;
      if (!this.inFlow && this.onFor >= FLOW_ENTER_SECONDS) {
        this.inFlow = true;
        return 'enter';
      }
      return null;
    }
    this.offFor += dt;
    if (this.inFlow) {
      if (this.offFor > FLOW_GRACE_SECONDS) {
        this.inFlow = false;
        this.onFor = 0;
        return 'exit';
      }
    } else if (this.offFor > BUILD_GRACE_SECONDS) {
      this.onFor = 0; // the run was broken: start counting again
    }
    return null;
  }

  /** 0..1: how close the current run is to starting the groove (1 while in it) */
  get buildUp(): number {
    return this.inFlow ? 1 : Math.min(1, this.onFor / FLOW_ENTER_SECONDS);
  }

  /** Forget everything (new job, pause). @returns 'exit' if it was in the groove */
  reset(): FlowChange {
    const was = this.inFlow;
    this.inFlow = false;
    this.onFor = 0;
    this.offFor = 0;
    return was ? 'exit' : null;
  }
}
