/**
 * ScreenFade - A curtain for smooth screen changes, with a loading bar.
 *
 * Going from the job menu into a job, the game has to build the world and
 * compile its shaders, which can take a second. Instead of a hard cut (or a
 * frozen / blank frame) the screen fades to a curtain showing the title art
 * and a loading bar, the work happens behind it, then it fades away.
 *
 *   await fadeOut();            // fade the curtain in (screen goes dark)
 *   showLoading('Marias Pass'); // optional: a label and a loading bar
 *   setLoadingProgress(0.5);
 *   await fadeIn();             // fade the curtain away again
 *
 * The other screens (job menu, reports, pause menu) fade themselves in with a
 * CSS animation (see the "round 4: transitions" block in index.html).
 */

let curtain: HTMLDivElement | null = null;
let label: HTMLElement | null = null;
let bar: HTMLElement | null = null;
let loadingBox: HTMLElement | null = null;
/** True while the curtain is (or is becoming) fully dark */
let down = false;

/** Make the curtain the first time it's needed */
function el(): HTMLDivElement {
  if (curtain) return curtain;
  curtain = document.createElement('div');
  curtain.id = 'screen-fade';
  // z-index 55: above the title (50), the job menu (45) and reports, under settings (60) and credits (70)
  curtain.style.cssText = `position: fixed; inset: 0; z-index: 55; background: #1a1636 center / cover no-repeat; image-rendering: pixelated;
    opacity: 0; pointer-events: none; display: flex; flex-direction: column; justify-content: center; align-items: center;
    font-family: var(--ui-font, 'Inter', sans-serif); color: #fff;`;
  curtain.innerHTML = `
    <div style="position: absolute; inset: 0; background: rgba(22,16,48,0.66);"></div>
    <div style="position: relative; text-align: center;">
      <div class="title-staying">STAYING ON</div>
      <div class="title-track" style="font-size: clamp(56px, 11vh, 110px);">TRACK</div>
      <div data-loading style="margin-top: 34px; display: none;">
        <div data-label style="font-size: 16px; font-weight: 700; color: #fff; margin-bottom: 12px; max-width: 80vw;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"></div>
        <div style="width: min(320px, 70vw); height: 8px; margin: 0 auto; background: rgba(10,6,26,0.6); border-radius: 4px; overflow: hidden;">
          <div data-bar style="width: 0%; height: 100%; background: #ffb21e; border-radius: 4px; transition: width 0.2s;"></div>
        </div>
        <div style="font-size: 11px; font-weight: 700; color: #c8c0dc; letter-spacing: 3px; margin-top: 12px;">LOADING</div>
      </div>
    </div>`;
  label = curtain.querySelector('[data-label]');
  bar = curtain.querySelector('[data-bar]');
  loadingBox = curtain.querySelector('[data-loading]');
  document.body.appendChild(curtain);
  return curtain;
}

/** Wait for a number of milliseconds */
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Use a picture (e.g. a still of the title art) behind the curtain's text.
 * @param url - an image URL or data: URL
 */
export function setCurtainImage(url: string): void {
  el().style.backgroundImage = `url(${url})`;
}

/**
 * Fade the curtain IN, darkening the screen. Clicks are blocked while it's up.
 * @param plain - just dark, without the title art: for a quick cut inside a scene
 */
export async function fadeOut(ms = 250, plain = false): Promise<void> {
  const c = el();
  if (down) return;
  c.classList.toggle('plain', plain); // (style: #screen-fade.plain in index.html)
  down = true;
  c.style.pointerEvents = 'auto';
  c.style.transition = `opacity ${ms}ms ease-in`;
  // (a frame between setting the transition and the new opacity, so it animates)
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  c.style.opacity = '1';
  await wait(ms);
}

/** Fade the curtain AWAY, showing whatever is underneath. Also hides the loading bar. */
export async function fadeIn(ms = 400): Promise<void> {
  const c = el();
  down = false;
  c.style.transition = `opacity ${ms}ms ease-out`;
  c.style.opacity = '0';
  c.style.pointerEvents = 'none';
  await wait(ms);
  if (!down && loadingBox) loadingBox.style.display = 'none';
}

/** Show the loading bar (and what's loading) on the curtain */
export function showLoading(text: string): void {
  el();
  if (label) label.textContent = text;
  if (bar) bar.style.width = '0%';
  if (loadingBox) loadingBox.style.display = 'block';
}

/** Move the loading bar (0..1) */
export function setLoadingProgress(fraction: number): void {
  if (bar) bar.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

/** Is the curtain up (or going up)? */
export function isCurtainDown(): boolean { return down; }
