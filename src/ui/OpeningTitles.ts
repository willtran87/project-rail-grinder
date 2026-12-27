/**
 * OpeningTitles - Everything flat in the cinematic opening: the black
 * screen, the black bars, the words, the logo and the SKIP button.
 *
 * While the world is being built the screen is black, with the first words
 * and a rail that gets longer: that's the loading bar. Then show(t) is called
 * every frame and sets how visible each part is at that moment of the film
 * (the times are in game/openingPlan.ts).
 *
 * It sits just under the title screen, which fades away over it, and just
 * above the job menu, which is there when this fades away in turn.
 */

import { FIRST_WORDS, LINES, LOGO_AT, blackAt, shownAt } from '../game/openingPlan';

/** Not quite 0: then the browser has the logo painted and ready when it's needed */
const HIDDEN = 0.004;

const CSS = `
  #opening { position: fixed; inset: 0; z-index: 49; overflow: hidden; color: #fff; font-family: var(--ui-font); cursor: default; user-select: none; transition: opacity 0.7s; }
  #opening .op-black, #opening .op-bar { position: absolute; left: 0; right: 0; background: #05060c; }
  #opening .op-black { top: 0; bottom: 0; }
  #opening .op-bar { height: 11%; will-change: transform; }
  #opening .op-line, #opening .op-first {
    position: absolute; left: 6vw; right: 6vw; text-align: center; font-weight: 700; letter-spacing: 0.01em; text-wrap: balance;
    font-size: clamp(20px, min(4.6vh, 4.6vw), 52px); line-height: 1.2; text-shadow: 0 2px 0 rgba(12,8,28,0.75), 0 0 18px rgba(12,8,28,0.7);
  }
  #opening .op-line { bottom: 16%; opacity: 0; }
  #opening .op-first { top: 50%; transform: translateY(-50%); }
  #opening .op-first > span { display: inline-block; animation: op-in 1.6s 0.5s both ease-out; }
  @keyframes op-in { from { opacity: 0; transform: scale(0.97); } }
  #opening .op-rail { height: 3px; width: min(420px, 60vw); margin: 1.1em auto 0; background: linear-gradient(90deg, #6a4030, #e2e6ee); transform-origin: left; transform: scaleX(0); transition: transform 0.35s ease-out; }
  #opening .op-line.radio, #opening .op-line.name { right: auto; text-align: left; max-width: min(620px, 80vw); }
  #opening .op-line.radio { font-size: clamp(15px, min(2.7vh, 3.6vw), 28px); font-weight: 600; line-height: 1.4; }
  #opening .op-line.name { font-size: clamp(26px, min(6.4vh, 7vw), 72px); font-weight: 800; letter-spacing: -0.02em; line-height: 1; }
  #opening .op-who { display: block; font-size: clamp(10px, 1.5vh, 14px); font-weight: 700; letter-spacing: 0.24em; color: #ffb21e; margin-bottom: 0.7em; line-height: 1.2; }
  #opening .op-logo { position: absolute; left: 0; right: 0; top: 17%; text-align: center; opacity: ${HIDDEN}; will-change: transform, opacity; /* drawn once, then only scaled */ }
  #opening .op-logo .title-tag { margin-bottom: 0; }
  #opening .op-caption { position: absolute; left: 6vw; right: 6vw; bottom: 12.5%; text-align: center; font-size: 13px; font-weight: 600; color: #e8ecff; opacity: 0; transition: opacity 0.2s; text-shadow: 0 1px 2px #000; }
  #opening-skip { position: absolute; right: 18px; bottom: calc(5.5% - 17px); padding: 8px 14px; min-height: 34px; background: rgba(20,20,40,0.55); opacity: 0.75; transition: opacity 0.2s; }
  #opening-skip:hover, #opening-skip:focus-visible { opacity: 1; }
`;

export class OpeningTitles {
  private readonly root: HTMLElement;
  private readonly black: HTMLElement;
  private readonly first: HTMLElement;
  private readonly rail: HTMLElement;
  private readonly lines: HTMLElement[];
  private readonly logo: HTMLElement;
  private readonly captionLine: HTMLElement;
  private captionTimer = 0;
  /** When the film started, as far as the words are concerned */
  private rolling = false;

  constructor(onSkip: () => void) {
    const root = this.root = document.createElement('div');
    root.id = 'opening';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Opening film');
    const lines = LINES.map((l) => `<div class="op-line ${l.kind}">${l.who ? `<span class="op-who">${l.who}</span>` : ''}${l.kind === 'radio' ? `“${l.text}”` : l.text}</div>`).join('');
    // (the logo uses the title screen's own styles: .title-… in index.html)
    root.innerHTML = `<style>${CSS}</style>
      <div class="op-black"></div>
      <div class="op-bar" style="top: 0;"></div><div class="op-bar" style="bottom: 0;"></div>
      <div class="op-first"><span>${FIRST_WORDS}<div class="op-rail"></div></span></div>
      ${lines}
      <div class="op-logo"><div class="title-staying">STAYING ON</div><div class="title-track">TRACK</div>
        <div class="title-rail"></div><div class="title-tag">RAIL GRINDING SIMULATOR</div></div>
      <div class="op-caption"></div>
      <button id="opening-skip" type="button" class="btn">SKIP ▶</button>`;
    const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
    this.black = find('.op-black');
    this.first = find('.op-first');
    this.rail = find('.op-rail');
    this.logo = find('.op-logo');
    this.captionLine = find('.op-caption');
    this.lines = Array.from(root.querySelectorAll<HTMLElement>('.op-line'));
    find('#opening-skip').addEventListener('click', onSkip);
    document.body.appendChild(root);
  }

  /** The world is being built: how far along it is (0..1) */
  setProgress(done: number): void {
    this.rail.style.transform = `scaleX(${done.toFixed(3)})`;
  }

  /** Behind the black: move the logo and the bars once, so the browser is ready for it (0..1) */
  rehearse(at: number): void { this.landing(LOGO_AT + at); }

  /** The film at `t` seconds */
  show(t: number): void {
    if (!this.rolling) {
      this.rolling = true;
      // The first words stay a moment, over the first picture
      this.first.style.transition = 'opacity 0.5s';
      this.first.style.opacity = '0';
    }
    fade(this.black, blackAt(t));
    LINES.forEach((l, i) => fade(this.lines[i], shownAt(t, l.from, l.to)));
    fade(this.logo, Math.max(HIDDEN, Math.min(1, (t - LOGO_AT) / 0.18)));
    this.landing(t);
  }

  /** The logo lands on the beat, a touch too big, settling at once; the bars open */
  private landing(t: number): void {
    const since = t - LOGO_AT;
    if (since >= 0) this.logo.style.transform = `scale(${(1 + 0.09 * Math.exp(-since * 7) + since * 0.004).toFixed(4)})`;
    // The bars slide away as the logo comes: from film to game
    const open = Math.max(0, Math.min(1, (t - (LOGO_AT - 0.2)) / 1.4));
    const slide = open * open * (3 - 2 * open) * 100;
    const bars = this.root.querySelectorAll<HTMLElement>('.op-bar');
    bars[0].style.transform = `translateY(${-slide}%)`;
    bars[1].style.transform = `translateY(${slide}%)`;
  }

  /** What a sound is (Settings → Captions) */
  caption(text: string): void {
    this.captionLine.textContent = text;
    this.captionLine.style.opacity = '1';
    clearTimeout(this.captionTimer);
    this.captionTimer = window.setTimeout(() => { this.captionLine.style.opacity = '0'; }, 2200);
  }

  /** Quickly to black (SKIP). Resolves when it's dark */
  async blackout(): Promise<void> {
    this.black.style.transition = 'opacity 0.25s';
    this.black.style.opacity = '1';
    for (const el of [this.first, this.logo, ...this.lines]) { el.style.transition = 'opacity 0.2s'; el.style.opacity = '0'; }
    await new Promise((r) => setTimeout(r, 260));
  }

  /** Fade all of it away, showing what's underneath, and clean up */
  close(): void {
    this.root.style.pointerEvents = 'none';
    this.root.querySelector('#opening-skip')?.remove();
    // (two frames: whatever is underneath gets drawn first)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      this.root.style.opacity = '0';
      setTimeout(() => this.root.remove(), 750);
    }));
  }
}

/** Set how visible something is, but only touch the page when it changed */
function fade(el: HTMLElement, amount: number): void {
  const v = amount.toFixed(3);
  if (el.dataset.shown === v) return;
  el.dataset.shown = v;
  el.style.opacity = v;
}
