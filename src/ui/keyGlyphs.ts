/**
 * keyGlyphs - How to show a control to the player: the key they really have
 * to press (after rebinding, see core/keymap.ts), or the gamepad button when
 * a pad was used last, or the on-screen control's label on a touch screen.
 *
 * Game code names actions by their DEFAULT key ('q', ' ', 'x' …). Ask this
 * file for the label instead of writing "Q" into a message, and the text
 * stays right when the player rebinds keys or picks up a controller.
 */

import { getSettings } from '../core/settings';
import { boundKey, keyLabel } from '../core/keymap';

/**
 * How the player is playing right now (InputManager.lastDevice):
 *   keyboard  key names ("SPACE", "Q")
 *   gamepad   Xbox-style button names ("A", "RB")
 *   touch     the on-screen touch controls' labels ("GRIND", "▲")
 */
export type Device = 'keyboard' | 'gamepad' | 'touch';

/**
 * Gamepad buttons for each action. This MUST match InputManager.pollGamepad:
 *   buttons 0 A ' ' · 1 B shift · 2 X x · 3 Y camnext · 4 LB t · 5 RB z
 *           6 LT s · 7 RT w · 9 START escape · 12 d-pad ↑ cruise · 13 d-pad ↓ backspace
 *   sticks  left = left stone, right = right stone (◀▶ angle, ▲▼ pressure)
 * Uses the common Xbox-style names.
 */
const PAD: Record<string, string> = {
  ' ': 'A', shift: 'B', x: 'X', camnext: 'Y', t: 'LB', z: 'RB', w: 'RT', s: 'LT', escape: 'START',
  cruise: 'D-PAD ▲', backspace: 'D-PAD ▼',
  q: 'L◀', e: 'L▶', a: 'L▼', d: 'L▲', u: 'R◀', o: 'R▶', j: 'R▼', l: 'R▲',
};
/** Pairs of actions that share one stick on the gamepad */
const PAD_PAIRS: Record<string, string> = {
  'q/e': 'L-STICK ◀▶', 'a/d': 'L-STICK ▲▼', 'u/o': 'R-STICK ◀▶', 'j/l': 'R-STICK ▲▼', 'w/s': 'RT/LT',
};

/**
 * Touch screens: the labels on the on-screen controls (ui/TouchControls.ts).
 * The sticks and GRIND / ▲ / ▼ / ≫ / 🎥 / ❚❚ are always on screen; the rest
 * (SPRAY, STONES, CRUISE, BACK UP …) appear as tappable buttons in the
 * prompt bar exactly when they're useful (see PromptBar).
 */
const TOUCH: Record<string, string> = {
  ' ': 'GRIND', w: '▲', s: '▼', shift: '≫', escape: '❚❚', camnext: '🎥',
  x: 'SPRAY', z: 'STONES', t: 'HOLD TRAIN', y: 'RETRY', cruise: 'CRUISE', backspace: 'BACK UP',
  q: 'L◀', e: 'L▶', a: 'L▼', d: 'L▲', u: 'R◀', o: 'R▶', j: 'R▼', l: 'R▲',
};
const TOUCH_PAIRS: Record<string, string> = {
  'q/e': 'L-STICK ◀▶', 'a/d': 'L-STICK ▲▼', 'u/o': 'R-STICK ◀▶', 'j/l': 'R-STICK ▲▼', 'w/s': '▲/▼',
};

/** The label for one action's key: "SPACE", "Q", on a pad "A", "RB", on touch "GRIND" */
export function keyFor(action: string, device: Device = 'keyboard'): string {
  if (device === 'gamepad' && PAD[action]) return PAD[action];
  if (device === 'touch' && TOUCH[action]) return TOUCH[action];
  // Cruise has no key of its own on the keyboard: it's a double-tap of drive ("W×2")
  if (action === 'cruise') return `${keyFor('w', 'keyboard')}×2`;
  return keyLabel(boundKey(getSettings().keymap, action));
}

/** The label for a pair of actions: "Q/E", on a pad or touch screen "L-STICK ◀▶" */
export function keyPair(a: string, b: string, device: Device = 'keyboard'): string {
  if (device === 'gamepad' && PAD_PAIRS[`${a}/${b}`]) return PAD_PAIRS[`${a}/${b}`];
  if (device === 'touch' && TOUCH_PAIRS[`${a}/${b}`]) return TOUCH_PAIRS[`${a}/${b}`];
  return `${keyFor(a, 'keyboard')}/${keyFor(b, 'keyboard')}`;
}

/** A key drawn as a little key cap (HTML; style: .keycap in index.html) */
export function keyCap(label: string): string {
  return `<span class="keycap">${label}</span>`;
}

/**
 * Rewrite the default key letters inside a message ("hold X to spray",
 * "press T", "(SPACE)") to the keys the player actually uses now.
 */
export function rebindText(text: string, device: Device = 'keyboard'): string {
  return text
    .replace(/\b(hold|press|Press|Hold|HOLD|PRESS)\s+([A-Z])\b/g, (_m, verb: string, k: string) => `${verb} ${keyFor(k.toLowerCase(), device)}`)
    .replace(/\(SPACE\)/g, `(${keyFor(' ', device)})`);
}
