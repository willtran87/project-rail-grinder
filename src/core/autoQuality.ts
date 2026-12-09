/**
 * autoQuality.ts - Pick a graphics preset that this machine can actually run.
 *
 * Two parts:
 *
 * 1. A STARTING GUESS for players who have never chosen a preset (G key):
 *    phones, tablets and machines with few CPU cores start on Medium instead
 *    of High. (Low is never guessed: it looks clearly worse, so it has to be
 *    earned by real slow frames, below.)
 *
 * 2. A WATCHER that steps the preset down one level when play has been slow
 *    for a few seconds (frames averaging slower than ~45 fps). It only ever
 *    steps DOWN, never back up, so it can't flip back and forth. It waits a
 *    while after each step for things to settle, and stays quiet while a job
 *    is loading, paused or in a menu (those frames say nothing about play).
 *
 * Pressing G marks the choice as the player's own: from then on the watcher
 * never touches it again.
 *
 * This file only decides; Game applies the preset and shows a message.
 */

import type { QualityLevel } from './quality';

/** What the guess looks at (passed in, so tests can pretend to be a phone) */
export interface DeviceInfo {
  /** Logical CPU cores (navigator.hardwareConcurrency), if the browser says */
  cores?: number;
  /** Approximate RAM in GB (navigator.deviceMemory, Chrome only), if known */
  memoryGB?: number;
  /** True when the main pointer is a finger (phones and tablets) */
  touch: boolean;
}

/** The starting preset for a player who has never pressed G */
export function guessQuality(d: DeviceInfo): QualityLevel {
  if (d.touch) return 'medium';
  if (d.cores !== undefined && d.cores <= 4) return 'medium';
  if (d.memoryGB !== undefined && d.memoryGB <= 4) return 'medium';
  return 'high';
}

/** Read DeviceInfo from the browser */
export function browserDeviceInfo(): DeviceInfo {
  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  return {
    cores: nav?.hardwareConcurrency || undefined,
    memoryGB: nav?.deviceMemory,
    touch: globalThis.matchMedia?.('(pointer: coarse)').matches ?? false,
  };
}

/** Average frame time (ms) above which play counts as too slow: ~45 fps */
export const SLOW_FRAME_MS = 1000 / 45;
/** Seconds of play the average is taken over before deciding */
export const WATCH_SECONDS = 4;
/** Seconds to wait after a step (or a job load) before watching again */
export const SETTLE_SECONDS = 6;

const NEXT_DOWN: Record<QualityLevel, QualityLevel | null> = { high: 'medium', medium: 'low', low: null };

export class QualityWatcher {
  /** Sum and count of frame times in the current window */
  private sumMs = 0;
  private frames = 0;
  /** Seconds left before watching starts again */
  private settle = SETTLE_SECONDS;

  /**
   * Feed one frame. `playing` is false in menus, while loading or paused.
   * @param frameMs - real time since the last frame (not slowed by game speed)
   * @returns the preset to switch to now, or null to keep the current one
   */
  frame(frameMs: number, playing: boolean, current: QualityLevel): QualityLevel | null {
    if (!playing) { this.reset(); return null; }
    // A single huge gap (tab switched, a hitch while something loads) isn't
    // "the game runs slowly": cap what one frame can add
    const ms = Math.min(frameMs, 100);
    if (this.settle > 0) { this.settle -= ms / 1000; return null; }
    this.sumMs += ms;
    this.frames++;
    if (this.sumMs < WATCH_SECONDS * 1000) return null;
    const avg = this.sumMs / this.frames;
    this.sumMs = 0; this.frames = 0;
    if (avg <= SLOW_FRAME_MS) return null;
    const next = NEXT_DOWN[current];
    if (next) this.settle = SETTLE_SECONDS;
    return next;
  }

  /** Start over (after a menu, a pause or a job load): wait, then watch afresh */
  reset(): void {
    this.sumMs = 0; this.frames = 0;
    this.settle = SETTLE_SECONDS;
  }
}
