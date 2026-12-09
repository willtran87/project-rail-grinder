/**
 * Credits - The credits roll.
 *
 * Two ways in:
 *   - the ENDING: after the last shift of the Grand Contract (game/grand.ts)
 *     the credits roll to the ending theme and finish with Marge's sign-off
 *   - CREDITS / ABOUT on the title screen or the Career page (no sign-off)
 *
 * The text scrolls up slowly (or just sits still with "reduced motion" on).
 * It stops with the last lines still on screen; click CONTINUE or press
 * ESC / ENTER to close it.
 *
 *   await openCredits({ ending: true, audio: game.audio });
 */

import { MARGE_SIGN_OFF } from '../game/grand';
import { getSettings } from '../core/settings';
import { uiSound } from '../audio/uiSound';
import { APP_VERSION } from '../version';

/** The bit of the AudioManager the credits use (the ending theme) */
export interface CreditsAudio {
  /** Starts the theme; returns how long it lasts in seconds (0 if sound is off) */
  playEndingTheme(): number;
  stopEndingTheme(): void;
}

export interface CreditsOptions {
  /** The game's ending: Marge signs off at the end */
  ending?: boolean;
  /** Plays the ending theme while the credits are up (if given) */
  audio?: CreditsAudio | null;
}

/** How long the scroll takes when there's no music to time it to (seconds) */
const DEFAULT_SCROLL_SECONDS = 38;

/** The credit lines: [small heading, big text] */
const CREDITS: Array<[string, string]> = [
  ['', 'Staying on Track'],
  ['A rail grinding simulator', ''],
  ['Made by', 'The Staying on Track team'],
  ['Built with', 'Three.js, TypeScript and Vite'],
  ['Art, sound and music', 'All generated in code'],
  ['Inspired by', 'The crews who keep the rails smooth, night after night'],
  ['Thanks for playing', ''],
];

/**
 * Show the credits. Resolves when they're closed.
 * Only one can be open at a time (a second call just waits for the first).
 */
let openPromise: Promise<void> | null = null;
export function openCredits(opts: CreditsOptions = {}): Promise<void> {
  if (openPromise) return openPromise;
  openPromise = new Promise<void>((resolve) => {
    const reduced = getSettings().reducedMotion;
    const themeSeconds = opts.audio?.playEndingTheme() ?? 0;
    const seconds = themeSeconds > 10 ? themeSeconds : DEFAULT_SCROLL_SECONDS;

    const overlay = document.createElement('div');
    overlay.id = 'credits';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Credits');
    overlay.style.cssText = `position: fixed; inset: 0; z-index: 70; background: #05060b; color: #fff; overflow: hidden;
      font-family: var(--ui-font, 'Inter', sans-serif); opacity: 0; transition: opacity 0.6s;`;

    const lines = CREDITS.map(([small, big]) => `<div style="margin-bottom: 46px;">
      ${small ? `<div style="font-size: 12px; letter-spacing: 4px; color: rgba(255,170,0,0.75); text-transform: uppercase;">${small}</div>` : ''}
      ${big ? `<div style="font-size: ${big === 'Staying on Track' ? 40 : 20}px; font-weight: ${big === 'Staying on Track' ? 700 : 500};
        margin-top: 6px; letter-spacing: ${big === 'Staying on Track' ? 3 : 0.5}px;">${big}</div>` : ''}</div>`).join('');
    const signOff = opts.ending ? `<div style="margin-top: 70px; max-width: 520px; margin-left: auto; margin-right: auto;">
        <div style="font-size: 11px; letter-spacing: 4px; color: #8ad0ff; margin-bottom: 14px;">📻 DISPATCH · MARGE</div>
        ${MARGE_SIGN_OFF.map((l) => `<div style="font-size: 15px; line-height: 1.6; color: #dde; margin-bottom: 12px; font-style: italic;">"${l}"</div>`).join('')}
        <div style="margin-top: 40px; font-size: 13px; color: #7dff8a; letter-spacing: 2px;">THE GRAND CONTRACT IS COMPLETE</div>
        <div style="font-size: 12px; color: #999; margin-top: 6px;">Your career carries on: every contract is still open.</div>
      </div>` : '';

    overlay.innerHTML = `
      <div data-roll style="position: absolute; left: 0; right: 0; top: 0; text-align: center; padding: 0 24px;
        will-change: transform;">
        ${lines}${signOff}
        <div style="font-size: 10px; color: #555; margin-top: 60px;">v${APP_VERSION}</div>
      </div>
      <button data-close style="position: absolute; right: 18px; bottom: 18px; z-index: 1; background: #ffaa00; color: #000; border: none;
        border-radius: 6px; padding: 10px 20px; font: 700 13px var(--ui-font, 'Inter', sans-serif); letter-spacing: 2px; cursor: pointer;">CONTINUE ▶</button>`;
    document.body.appendChild(overlay);

    const roll = overlay.querySelector<HTMLElement>('[data-roll]')!;
    // Start just below the screen and end with the last line above the top
    // (reduced motion: no scrolling, just centre it and let the player read)
    if (reduced) {
      roll.style.top = '50%';
      roll.style.transform = 'translateY(-50%)';
      overlay.style.overflowY = 'auto';
    } else {
      const h = window.innerHeight;
      // (start with the title already a little way up the screen: no empty wait)
      roll.style.transform = `translateY(${Math.round(h * 0.7)}px)`;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        // Stop with the sign-off still readable in the middle of the screen
        const stopAt = -(roll.offsetHeight - h * 0.6);
        roll.style.transition = `transform ${seconds}s linear`;
        roll.style.transform = `translateY(${Math.min(0, stopAt)}px)`;
      }));
    }
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      uiSound('click');
      window.removeEventListener('keydown', onKey, true);
      opts.audio?.stopEndingTheme();
      overlay.style.opacity = '0';
      setTimeout(() => { overlay.remove(); openPromise = null; resolve(); }, 600);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    };
    window.addEventListener('keydown', onKey, true);
    overlay.querySelector('[data-close]')!.addEventListener('click', close);
  });
  return openPromise;
}
