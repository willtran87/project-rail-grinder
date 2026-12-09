/**
 * Fullscreen - A fullscreen on/off button that works next to F11.
 *
 * The browser's own F11 fullscreen and the Fullscreen API are separate: F11
 * can't be undone from a page, so the button only leaves fullscreen that it
 * entered itself, and otherwise just follows the window's size. Either way
 * the game resizes itself (Engine listens for 'resize').
 */

import { uiSound } from '../audio/uiSound';

/** Is the page in (API) fullscreen right now? */
export function isFullscreen(): boolean { return !!document.fullscreenElement; }

/** Can this browser do it at all? (iPhone Safari can't, for example) */
export function canFullscreen(): boolean {
  return typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;
}

/** Enter fullscreen, or leave it if we're in */
export async function toggleFullscreen(): Promise<void> {
  try {
    if (isFullscreen()) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    uiSound('error'); // refused (not from a click, or blocked by the browser)
  }
}

/** The button's text for the current state */
export function fullscreenLabel(): string { return isFullscreen() ? '⤡ EXIT FULLSCREEN' : '⛶ FULLSCREEN'; }

/**
 * Make a fullscreen button. It keeps its label right when fullscreen changes
 * (including Esc). Returns null where fullscreen isn't possible.
 * @param style - CSS for the button
 */
export function makeFullscreenButton(style: string): HTMLButtonElement | null {
  if (!canFullscreen()) return null;
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.fullscreen = '';
  b.style.cssText = style;
  b.textContent = fullscreenLabel();
  b.title = 'Fullscreen (F11 works too)';
  b.addEventListener('click', (e) => { e.stopPropagation(); void toggleFullscreen(); });
  document.addEventListener('fullscreenchange', () => { b.textContent = fullscreenLabel(); });
  return b;
}
