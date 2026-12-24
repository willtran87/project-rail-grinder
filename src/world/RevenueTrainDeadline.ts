/**
 * RevenueTrainDeadline - The "beat the train" pressure system.
 *
 * Cycle:
 *   1. Quiet period (30s) — the next train is already known: a dim marker
 *      at the far end of the track map says when it will arrive, before its
 *      countdown matters.
 *   2. Dispatch schedules a revenue train 2-4 minutes out (longer on easier
 *      contracts: see windowScale). A countdown appears and the train icon
 *      creeps along the track map toward the grinder.
 *   3. At 30s remaining, a locomotive horn sounds. At 20s the train itself
 *      comes into sight down the line (on the next track), timed to reach
 *      you at zero. With nothing cleared for it, it's held until then.
 *   4. When the train arrives: if the player cleared at least one section since
 *      the countdown began, good. If not, the train was delayed — that's a
 *      "missed window", and each one costs a star on the final report.
 *   5. Back to step 1.
 */

import type { TrackMap } from '../ui/TrackMap';
import type { FloatingScore } from '../ui/FloatingScore';
import type { AudioManager } from '../audio/AudioManager';

const QUIET_PERIOD = 30;   // seconds between trains
const MIN_WINDOW = 120;    // shortest countdown (s)
const WINDOW_RANGE = 120;  // countdown is MIN_WINDOW + random(0..WINDOW_RANGE)
const TRAIN_AT = 20;       // the train sets off toward you this many seconds before it's due
const HORN_AT = 30;        // horn warning when this many seconds remain

export interface DeadlineDeps {
  trackMap: TrackMap;
  floatingScore: FloatingScore;
  audio: AudioManager;
  /** Audio can only play after the first user interaction */
  isAudioReady: () => boolean;
  /** Send the train past, to arrive in this many seconds */
  sendTrain: (seconds: number) => void;
}

export class RevenueTrainDeadline {
  /** Trains that arrived with no sections cleared during their countdown */
  missedWindows = 0;

  private deps: DeadlineDeps;
  private bar: HTMLElement;
  private timeEl: HTMLElement;

  private active = false;
  private timer = 0;        // counts up during quiet period, down during countdown
  private total = 0;        // length of the current countdown
  private warned = false;
  private sent = false;     // this countdown's train is on its way
  private sectionsAtStart = 0;

  /** < 1: trains come sooner (heavy-traffic modifier) */
  pace = 1;
  /**
   * > 1: longer countdowns (set per job from its difficulty: Easy contracts
   * get much longer windows, so a decent player can hardly miss a train)
   */
  windowScale = 1;
  /** Length of the next countdown, picked when the quiet period starts (so the map can show it) */
  private nextTotal = 0;

  /**
   * Ask dispatch to hold the revenue train: +seconds on the current countdown.
   * @returns false if no train is coming
   */
  requestHold(seconds: number): boolean {
    if (!this.active || this.sent) return false; // (too late once it's in sight)
    this.timer += seconds;
    this.total += seconds;
    this.warned = false;
    return true;
  }

  /** Seconds left before the revenue train arrives, or null if none is coming */
  get secondsLeft(): number | null {
    return this.active ? Math.max(0, this.timer) : null;
  }

  constructor(deps: DeadlineDeps) {
    this.deps = deps;
    this.bar = document.getElementById('deadline-bar')!;
    this.timeEl = document.getElementById('deadline-time')!;
  }

  /** Clear everything for a fresh job */
  reset(): void {
    this.missedWindows = 0;
    this.cancel();
  }

  /** Stop any countdown in progress and hide the UI (keeps missedWindows) */
  cancel(): void {
    this.active = false;
    this.timer = 0;
    this.nextTotal = 0;
    this.bar.style.display = 'none';
    this.deps.trackMap.setRevenueTrainPosition(-1);
    this.deps.trackMap.setScheduledTrain(-1);
  }

  /**
   * @param sectionsCompleted - how many sections are done right now
   * @param grinderT - grinder's position along the scored area, 0..1 (for the map icon)
   */
  update(dt: number, sectionsCompleted: number, grinderT: number): void {
    const { trackMap, floatingScore, audio } = this.deps;
    const audioOn = this.deps.isAudioReady();

    // ---- Quiet period: wait, then schedule a train ----
    if (!this.active) {
      // Pick the next train's countdown now, so the map can show it coming
      if (this.nextTotal <= 0) this.nextTotal = (MIN_WINDOW + Math.random() * WINDOW_RANGE) * this.windowScale;
      this.timer += dt;
      trackMap.setRevenueTrainPosition(-1);
      trackMap.setScheduledTrain(Math.max(0, QUIET_PERIOD * this.pace - this.timer) + this.nextTotal);
      if (this.timer > QUIET_PERIOD * this.pace) {
        this.active = true;
        this.total = this.nextTotal;
        this.nextTotal = 0;
        trackMap.setScheduledTrain(-1);
        this.timer = this.total;
        this.warned = false;
        this.sent = false;
        this.sectionsAtStart = sectionsCompleted;
        this.showClock(); // (before the bar appears: it used to flash up as 0:00)
        this.bar.style.display = 'flex';
        if (audioOn) audio.playDing();
      }
      return;
    }

    // ---- Countdown ----
    this.timer -= dt;
    const remaining = Math.max(0, this.timer);
    this.showClock();

    // Train icon moves from the far end of the map toward the grinder
    const progress = 1 - remaining / this.total;
    trackMap.setRevenueTrainPosition(1.0 - progress * (1.0 - grinderT));

    // Urgency colours
    if (remaining < 30) {
      this.timeEl.style.color = 'var(--ui-red)';
      this.bar.style.borderColor = 'rgba(255,50,50,0.5)';
    } else {
      this.timeEl.style.color = 'var(--ui-accent)';
      this.bar.style.borderColor = remaining < 60 ? 'rgba(255,100,0,0.3)' : 'rgba(255,100,0,0.2)';
    }

    if (remaining < HORN_AT && !this.warned) {
      this.warned = true;
      if (audioOn) audio.playTrainHorn();
    }

    // ---- The train itself, in the distance (held back while there's nothing cleared for it) ----
    const cleared = sectionsCompleted - this.sectionsAtStart;
    if (!this.sent && (remaining <= 0 || (remaining < TRAIN_AT && cleared > 0))) {
      this.sent = true;
      this.deps.sendTrain(Math.max(remaining, cleared > 0 ? 8 : TRAIN_AT));
    }

    // ---- Train arrives ----
    if (remaining <= 0) {
      this.cancel();
      if (cleared > 0) {
        floatingScore.show(`TRAIN THROUGH ON TIME — ${cleared} SECTION${cleared === 1 ? '' : 'S'} CLEARED FOR IT`, '#44ff44');
        if (audioOn) audio.playSegmentComplete();
      } else {
        this.missedWindows++;
        floatingScore.show('TRAIN DELAYED — NO SECTIONS CLEARED', '#ff4444');
        setTimeout(() => {
          floatingScore.show('-1 ★ ON FINAL REPORT', '#ff4444',
            window.innerWidth / 2, window.innerHeight / 2 - 30);
        }, 400);
      }
    }
  }

  /** The countdown as 2:05 (only written when the second changes: writing the page costs a layout) */
  private showClock(): void {
    const left = Math.max(0, this.timer);
    const clock = `${Math.floor(left / 60)}:${Math.floor(left % 60).toString().padStart(2, '0')}`;
    if (this.timeEl.textContent !== clock) this.timeEl.textContent = clock;
  }
}
