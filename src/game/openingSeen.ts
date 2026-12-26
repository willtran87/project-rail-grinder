/**
 * openingSeen.ts - Has this player seen the opening film? (Tiny and on its
 * own, because the title screen needs it before the game has downloaded.)
 */

import { loadJSON, saveJSON } from '../core/storage';

const KEY = 'opening-seen';

/** Seen it, or skipped it */
export const openingSeen = (): boolean => loadJSON(KEY, false);
export const markOpeningSeen = (): void => saveJSON(KEY, true);

/**
 * Play the opening when the game starts? The first time, and whenever it's
 * asked for; never for CONTINUE, which goes straight to work.
 * ?opening in the address always plays it.
 * @param robot - an automated test run: only plays it with ?opening
 */
export function wantsOpening(o: { asked: boolean; seen: boolean; continuing: boolean; robot: boolean; address: string }): boolean {
  if (o.continuing) return false;
  if (new URLSearchParams(o.address).has('opening')) return true;
  return !o.robot && (o.asked || !o.seen);
}
