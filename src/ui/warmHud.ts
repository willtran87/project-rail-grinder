/**
 * warmHud - Draw every part of the HUD once, unseen, before play starts.
 *
 * WHY: the game's own shaders are compiled while a job loads (Engine.prewarm),
 * but the browser needs shaders too, to draw the page itself: one for a
 * rounded panel, one for its blurred shadow, one for glowing text, one for a
 * colour gradient, and so on. It makes each one the first time that style
 * is drawn. That takes 40-60 ms, the graphics card's queue waits for it, and
 * the 3D picture freezes along with it. It happened when the first card
 * popped up, again as the first grinding pass began, again at the first
 * banner...
 *
 * Symbols have the same problem: the interface font has no ⌫, ★ or ▶, so the
 * first time one shows, the browser searches the computer's other fonts for
 * it (20-60 ms, mid-frame).
 *
 * So: put a copy of every HUD part on top of the page, almost fully
 * see-through (1/250: too faint to see, but the browser still draws it), move
 * and change them the way play does, and take them away again. Game.ts does
 * this while the job menu is up: a still page that's read for a few seconds,
 * so nobody notices, and the first job doesn't have to wait for it.
 *
 * Added a new HUD part, or a new kind of glow or shadow? Add it to PARTS or
 * EXTRAS. (Forgetting only brings back one small hitch; nothing breaks.)
 */

/** Symbols used in HUD texts that the interface font doesn't have */
const SYMBOLS = '★☆▲▶▼◀▴▾→←↑↓↺↻−×–—·…•°●○◎◉✓✔✗✕❚≫⌫⤡⛶⏱⚡⚙⚠⛈☠🔒🔥🏁🤝🔧🔩🏺🌙📸📋🚂🚆🚉🚨🏆🎨👷💧✨🎥🥇🥈🥉📻';
/** The weights the HUD uses (see the font link in index.html) */
const WEIGHTS = [400, 500, 600, 700, 800];

/** Ids of the HUD parts that can appear during play, and what to put in the empty ones */
const PARTS: Record<string, string> = {
  'top-bar': '',
  'profile-container': '',
  'next-pill': 'NEXT ▶ SECTION 3',
  'prompt-bar': '<span class="prompt"><span class="keycap">SPACE</span><span class="prompt-label">hold to grind</span></span><span class="prompt-sep">·</span>',
  'control-hint': 'Hold <b>SPACE</b>',
  'tip-line': '<span class="tip-from">TIP</span>Right wants −20°',
  'section-banner': `<div class="banner-title" style="color: #fff;">SECTION 1 COMPLETE</div><div class="banner-line" style="color: #ffdd00;">★★☆</div>
    <div class="banner-footer">13 to go</div>`,
  'radio-dispatch': '<div class="radio-header">RADIO</div><span class="radio-from">DISPATCH</span>"Nice and steady."',
  'kind-card': '<div class="card-kicker">NEW</div><div class="card-title">CORRUGATION</div><div class="card-body">Light <span data-term="chatter">pressure</span></div>',
  'event-pill': '<span>WORK CREW</span>',
  'deadline-bar': '',
  'combo-pill': 'COMBO 3 ×1.5',
  'groove-pill': 'IN THE GROOVE',
  'goal-line': 'NEXT: 3 stars',
  'captions': '[stones chattering]',
  'combo-glow': '',
  'overgrind-vignette': '',
  'replay-bars': '',
  'cab-view': '',
  'guided-tutorial': '',
};

/** Parts that are only made at the moment they show */
const EXTRAS = `
  <div class="toast ui-panel" style="position: absolute; left: 16px; top: 84px;">
    <div class="toast-icon"><svg class="ui-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M5 12.5l4.5 4.5L19 7M8 4h8v5a4 4 0 0 1-8 0z"/></svg></div>
    <div><div class="toast-title">NEW BADGE</div><div class="toast-text">Three in a row</div></div></div>
  <div class="float-msg" style="color: #7dff8a; text-shadow: 0 0 10px #7dff8a88, 0 2px 2px rgba(0,0,0,0.85);">PERFECT PASS</div>`;

let done: Promise<void> | null = null;

/** A copy of a HUD part, switched on, with something in it to draw */
function copyOf(el: HTMLElement, sample: string): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  if (sample && !copy.textContent?.trim()) copy.innerHTML = sample;
  copy.dataset.text = copy.textContent ?? ''; // (the combo's glow is drawn from this: index.html)
  copy.style.opacity = '1';
  copy.style.transition = 'none';
  copy.style.willChange = 'transform'; // a layer of its own, so a small change redraws only that spot
  if (getComputedStyle(el).display === 'none') copy.style.display = 'block';
  // The hot-cut glow on the heat gauge
  copy.querySelector('#heat-sweet')?.classList.add('hot');
  copy.querySelector('#hot-cut-label')?.classList.add('on');
  return copy;
}

/**
 * Only the first call does anything (later ones get the same promise).
 * @returns a promise for when everything has been drawn
 */
export function warmUpHud(): Promise<void> {
  if (done) return done;
  const stage = document.createElement('div');
  stage.setAttribute('aria-hidden', 'true');
  stage.className = 'warm-hud'; // (index.html: switches the "in the groove" glow on inside it)
  // Above the job menu (45) and the loading curtain (55): the browser skips
  // drawing what's covered up
  stage.style.cssText = 'position: fixed; inset: 0; z-index: 56; overflow: hidden; opacity: 0.004; will-change: opacity; pointer-events: none;';

  const text = document.createElement('div');
  text.style.cssText = 'position: absolute; left: 0; top: 0; width: 600px; font-size: 12px; will-change: transform;';
  const lines: HTMLElement[] = [];
  for (const family of ['var(--ui-font)', 'monospace', 'sans-serif']) {
    for (const weight of WEIGHTS) {
      const line = document.createElement('div');
      line.style.fontFamily = family;
      line.style.fontWeight = String(weight);
      line.textContent = `Grinding 0123456789%$ ${SYMBOLS}`;
      lines.push(line);
    }
  }
  stage.innerHTML = EXTRAS;
  stage.appendChild(text);
  for (const id in PARTS) {
    const el = document.getElementById(id);
    if (el) stage.appendChild(copyOf(el, PARTS[id]));
  }
  // Last on the page, so looking a part up by its id still finds the real one
  document.body.appendChild(stage);

  // The browser holds back new frames until the last ones are drawn, so after
  // a few of them everything on the stage has really been through the card
  done = new Promise((resolve) => {
    const texts = Array.from(stage.children, textsIn);
    const heat = stage.querySelector<HTMLElement>('#heat-fill');
    const most = Math.max(...texts.map((t) => t.length));
    let frame = 0;
    const next = () => {
      frame++;
      // Finding the symbols takes ~50 ms a line: one line per frame, so the menu never stalls for long
      const line = lines.shift();
      if (line) text.appendChild(line);
      if (frame === 4) popAll(stage);
      // One text per part per frame, as in play (see textsIn)
      if (frame >= 8) for (const t of texts) { const node = t[frame - 8]; if (node) node.data += '1'; }
      if (heat && frame >= 8) heat.style.height = `${(frame - 8) * 5}%`; // the gauge climbs from empty
      if (frame < 8 + most + 3) { requestAnimationFrame(next); return; }
      stage.remove();
      resolve();
    };
    requestAnimationFrame(next);
  });
  return done;
}

/**
 * The texts in a part. When one number on a panel changes, the browser redraws
 * just that spot, and it uses different shaders for a small spot of plain text
 * than for a whole panel. So they're changed one at a time.
 */
function textsIn(part: Element): Text[] {
  const found: Text[] = [];
  const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode as Text;
    if (node.data.trim() && found.length < 24) found.push(node);
  }
  return found;
}

/** The pop, slide and blink animations (FloatingScore, Toast, HudController.angleTick) */
function popAll(stage: HTMLElement): void {
  stage.querySelectorAll('#section-banner, #combo-pill').forEach((el) =>
    el.animate([{ transform: 'translateX(-50%) scale(1.1)' }, { transform: 'translateX(-50%) scale(1)' }], 200));
  stage.querySelectorAll('.angle-tick, .toast, .float-msg').forEach((el) =>
    el.animate([{ opacity: 1 }, { opacity: 0.2 }], 200));
}
