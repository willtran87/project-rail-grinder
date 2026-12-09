/**
 * Groove - The "in the groove" flow state (IMPROVEMENTS.md #43).
 *
 * Keep the stones on the work for ~5 s (timing: game/flow.ts) and:
 *   - a music layer fades in        (audio.flowOn / flowOff)
 *   - the sparks turn gold          (grindEffects.setFlow)
 *   - the chase camera leans in     (camera.setFlow; gentle, less with reduced motion)
 *   - the combo counter pulses      (body.in-groove, styled in index.html)
 *   - an "IN THE GROOVE" tag shows  (#groove-pill, created here)
 * Leaving the target for more than a moment, pausing, or the job ending
 * turns it all off again. Breaking it is a sound drop, never a penalty.
 *
 * "On target" uses the same aiming idea as the coach in GrindingController:
 * the stones are down on an unfinished section, not over-grinding, and every
 * rail that still has a hump has its stone within GROOVE_AIM of that hump.
 */

import type { Game } from '../Game';
import { FlowTracker } from '../game/flow';
import { stoneGrindX, STONE_LIFT_PRESSURE } from '../game/rules';
import { RAILS } from './JobSession';

/** How close (profile units, same as the sweet spot's 2.5) a stone must be to the hump */
const GROOVE_AIM = 4;

export class Groove {
  private tracker = new FlowTracker();
  private pill: HTMLElement;

  constructor(private game: Game) {
    // The little gold tag under the combo counter
    this.pill = document.createElement('div');
    this.pill.id = 'groove-pill';
    this.pill.textContent = 'IN THE GROOVE';
    document.body.appendChild(this.pill);
  }

  /** True while in the groove */
  get active(): boolean { return this.tracker.inFlow; }

  /** Every frame of play (after the grinding) */
  update(dt: number): void {
    this.apply(this.tracker.update(dt, this.onTarget(), true));
  }

  /** Not playing right now (paused, menus, job over): the groove ends */
  stop(): void {
    this.apply(this.tracker.reset());
  }

  /** Turn the effects on or off when the state changes */
  private apply(change: 'enter' | 'exit' | null): void {
    if (!change) return;
    const g = this.game;
    const on = change === 'enter';
    if (g.audioReady) { if (on) g.audio.flowOn(); else g.audio.flowOff(); }
    g.grindEffects.setFlow(on);
    g.camera.setFlow(on);
    // The #groove-pill tag (shown by body.in-groove) is the only text: no
    // tip-line message as well, or "IN THE GROOVE" would appear twice
    document.body.classList.toggle('in-groove', on);
  }

  /** Are the stones down and on the work right now? */
  private onTarget(): boolean {
    const g = this.game;
    if (!g.isGrinding || g.grindEffects.sparkMode === 'over') return false;
    const sec = g.track.getSectionIndex(g.grinderPosition);
    if (sec < 0 || g.session.segmentCompleted[sec]) return false;
    const vi = g.track.getSegmentIndex(g.grinderPosition);
    const tol = g.targetProfile.tolerance * g.world.weatherMods.tolerance;
    for (const rail of RAILS) {
      if (g.stonePressure[rail] < STONE_LIFT_PRESSURE) return false;
      const hump = g.worstZonesFor(g.track.getProfile(vi, rail)).find((z) => z.severity > tol);
      // No hump left on this rail: nothing to aim at, that's fine
      if (hump && Math.abs(hump.centerX - stoneGrindX(g.stoneAngle[rail])) > GROOVE_AIM) return false;
    }
    return true;
  }
}
