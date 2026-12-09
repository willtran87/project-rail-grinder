/**
 * uiSound - Play a menu / UI sound from anywhere, without a reference to the
 * game or its AudioManager.
 *
 *   import { uiSound } from '../audio/uiSound';
 *   button.addEventListener('click', () => uiSound('click'));
 *
 * The AudioManager registers itself here when it is created, and the call is
 * passed on to it. If there is no AudioManager yet, or the sound isn't
 * unlocked yet (browsers need a click first), nothing happens: it is always
 * safe to call.
 */

/** The UI sound family (all short and quiet; see UiSounds.ts) */
export type UiSoundName = 'hover' | 'click' | 'tab' | 'purchase' | 'star' | 'rankUp' | 'error';

/** Anything that can play UI sounds (the AudioManager) */
export interface UiSoundTarget {
  /** @param arg - optional extra, e.g. which star (0, 1, 2) for 'star' */
  playUi(name: UiSoundName, arg?: number): void;
}

let active: UiSoundTarget | null = null;

/** Called by AudioManager's constructor: route uiSound() calls to it */
export function setActiveAudio(target: UiSoundTarget | null): void {
  active = target;
}

/**
 * Play a UI sound (no-op if audio isn't ready).
 * @param name - 'hover' | 'click' | 'tab' | 'purchase' | 'star' | 'rankUp' | 'error'
 * @param arg - for 'star': which star on the results screen (0, 1, 2) — later stars ring higher
 */
export function uiSound(name: UiSoundName, arg?: number): void {
  active?.playUi(name, arg);
}
