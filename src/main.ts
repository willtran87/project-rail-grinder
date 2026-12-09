/**
 * Staying on Track - Rail Grinding Simulator
 * Entry point. Shows title screen, then starts game on click.
 *
 * Start-up order:
 *   1. core/startup (imported first): upgrade an old save before anything
 *      reads it (see core/migrate.ts)
 *   2. the title screen gets its extras (version, What's new, Settings,
 *      Credits, Fullscreen: ui/TitleMenu.ts) and loses its "loading" bar
 *   3. a click on the title starts the game
 *
 * The game is set up WHILE the title fades out (not after): the fade is an
 * opacity transition, which the browser animates on its own compositor
 * thread, so it stays smooth even while the main thread is busy building the
 * game. The job menu sits just under the title and is ready when it clears.
 */

import './core/startup'; // must stay the first import (see above)
import { Game } from './Game';
import { JobSelect } from './ui/JobSelect';
import { loadStats } from './game/meta';
import { addTitleMenu } from './ui/TitleMenu';
import { setCurtainImage } from './ui/ScreenFade';

const titleScreen = document.getElementById('title-screen')!;
const FADE_MS = 500;

// Title extras: version, What's new, Settings, Credits, Fullscreen
addTitleMenu(titleScreen);

// The code has loaded: swap the title's "loading" bar for "click to start"
// (index.html shows the bar until this class is set: see its round-4 block)
document.body.classList.add('booted');
// On a touch screen it's a tap, not a click
const touchScreen = window.matchMedia('(pointer: coarse)').matches;
if (touchScreen) {
  const start = document.getElementById('title-start');
  if (start && start.textContent?.includes('CLICK TO START')) start.textContent = 'TAP TO START';
}

// Keep a still of the title art for the loading curtain (ui/ScreenFade.ts),
// taken when the browser is idle so it never slows the title down
const grabTitleArt = () => {
  const art = document.getElementById('title-art') as HTMLCanvasElement | null;
  if (!art || art.width === 0) return;
  try { setCurtainImage(art.toDataURL('image/jpeg', 0.7)); } catch { /* blocked: the curtain stays plain */ }
};
const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
setTimeout(() => (idle ? idle(grabTitleArt, { timeout: 2000 }) : grabTitleArt()), 800);

// CONTINUE: a returning player goes straight into the contract we'd suggest
// (the same one as the UP NEXT card on the job menu)
let continueJob: ReturnType<typeof JobSelect.recommend>['job'] | null = null;
try {
  if (loadStats().jobs > 0) {
    const rec = JobSelect.recommend();
    const btn = document.getElementById('title-continue');
    const label = document.getElementById('title-continue-job');
    const start = document.getElementById('title-start');
    if (btn && label) {
      label.textContent = `${rec.job.name.split(' — ')[0]} · ${rec.why}`;
      btn.style.display = 'block';
      if (start) start.textContent = `OR ${touchScreen ? 'TAP' : 'CLICK'} ANYWHERE FOR THE JOB MENU`;
      btn.addEventListener('click', () => { continueJob = rec.job; });
    }
  }
} catch { /* storage blocked: no continue button */ }

titleScreen.addEventListener('click', () => {
  const clickedAt = performance.now();
  // This click is a user gesture, so sound may start: open the audio device
  // now (it takes ~90 ms) while the title fades, not on the job-menu click
  let audioContext: AudioContext | undefined;
  try { audioContext = new AudioContext(); } catch { /* no Web Audio: play silently */ }
  titleScreen.style.willChange = 'opacity'; // own layer: fades on the compositor
  titleScreen.style.transition = `opacity ${FADE_MS / 1000}s`;
  titleScreen.style.opacity = '0';
  titleScreen.style.pointerEvents = 'none'; // clicks go to the job menu underneath

  // Two frames later the fade is running; then build the game underneath it
  requestAnimationFrame(() => requestAnimationFrame(() => {
    try {
      console.log('[STAYING ON TRACK] Starting game...');
      const game = new Game(audioContext, continueJob ?? undefined);
      (window as unknown as Record<string, unknown>).game = game;
    } catch (e) {
      console.error('[STAYING ON TRACK] Failed to start:', e);
      document.body.innerHTML = `
        <div style="color: #ff4444; font-family: monospace; padding: 40px;">
          <h2>Error starting game</h2>
          <pre>${e instanceof Error ? e.stack : e}</pre>
        </div>
      `;
      return;
    }
    // Remove the title once the fade has finished (this also stops its animation)
    const left = Math.max(0, FADE_MS - (performance.now() - clickedAt));
    setTimeout(() => { titleScreen.style.display = 'none'; }, left);
  }));
}, { once: true });
