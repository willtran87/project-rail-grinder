/**
 * FloatingScore - The game's ONE channel for big messages (IMPROVEMENTS.md #36).
 *
 * There is one "big message" spot in the middle of the screen, and only one
 * thing is in it at a time:
 *   - a floating line ("FIRE OUT  +$75") that rises and fades, or
 *   - a banner panel (a title, a few lines and a "what's next" footer).
 *
 * Rules:
 *   1. Messages that arrive close together (within MERGE_MS) are MERGED into
 *      one banner. "+66 ft RESTORED / SECTION 3 COMPLETE / ★★☆ / +$35"
 *      used to be four pop-ups; now it's one panel.
 *   2. While something is up, new messages wait in a short queue (the same
 *      text is never queued twice). 'high' priority jumps the queue. When the
 *      spot frees up and several are waiting, they come out as one banner.
 *   3. 'low' priority messages are tips: they go to the small side line
 *      (TipLine), never the middle of the screen.
 *   4. Every message is written the same way (see format.ts): CAPITALS,
 *      "$1,234" money, no emoji.
 *
 * `show()` and `banner()` stay the entry points: the play-test bot wraps
 * `show` to log every message, so queued messages are drawn by the private
 * `display()` (not by calling `show` again, which would log them twice).
 */

import { bannerText } from './format';
import { TipLine } from './TipLine';

export type Priority = 'high' | 'normal' | 'low';

export interface BannerLine { text: string; color?: string }

interface Pending { text: string; color: string; x?: number; priority: Priority }

/** What's in the big-message spot right now */
interface Current {
  kind: 'float' | 'banner';
  /** When it appeared and when it's finished (performance.now() ms) */
  born: number;
  until: number;
  title: string;
  titleColor: string;
  lines: BannerLine[];
  footer: string;
  /** The floating line's element (floats only) */
  el?: HTMLElement;
}

/** Messages this close together become one banner (ms) */
const MERGE_MS = 450;
/** How long a floating line lasts (ms) */
const FLOAT_MS = 1300;
/** Most messages waiting their turn */
const MAX_QUEUE = 4;
/** Most lines in one banner (older extra lines are dropped) */
const MAX_LINES = 6;

/** A row of stars: earned ones gold, landing one after another; the rest just outlines */
function starRow(text: string, animate: boolean): string {
  return `<div class="banner-line stars">${[...text].map((ch, i) => (ch === '★'
    ? `<span class="got" style="${animate ? `animation-delay: ${120 + i * 130}ms` : 'animation: none'}">★</span>`
    : '<span>★</span>')).join('')}</div>`;
}

export class FloatingScore {
  private container: HTMLElement;
  private bannerEl: HTMLElement;
  private current: Current | null = null;
  private queue: Pending[] = [];
  private endTimer = 0;
  /** The small side line for tips ('low' priority messages, the coach) */
  readonly tips = new TipLine();

  constructor() {
    this.container = document.createElement('div');
    this.container.id = 'floating-scores';
    this.container.style.cssText = `
      position: absolute; top: 0; left: 0; width: 100%; height: 100%;
      pointer-events: none; z-index: 15; overflow: hidden;
    `;
    document.body.appendChild(this.container);

    // Styled in index.html (#section-banner)
    this.bannerEl = document.createElement('div');
    this.bannerEl.id = 'section-banner';
    this.bannerEl.className = 'ui-panel';
    document.body.appendChild(this.bannerEl);
  }

  /**
   * Show a message. `x` is kept for older callers (it's ignored: the big
   * message always sits in the same spot, so it's easy to find).
   */
  show(text: string, color: string = '#ffaa00', x?: number, _y?: number, priority: Priority = 'normal'): void {
    // Tips never interrupt: they go to the side line
    if (priority === 'low') { this.tips.show(text); return; }
    this.display({ text, color, x, priority });
  }

  /** Put a message in the spot, merge it into what's there, or queue it */
  private display(m: Pending): void {
    const now = performance.now();
    const cur = this.current && now < this.current.until ? this.current : null;
    const text = bannerText(m.text);
    if (!cur) { this.startFloat(text, m.color); return; }
    // Arrived together with what's up: one banner for both
    if (now - cur.born < MERGE_MS) { this.merge(cur, [{ text, color: m.color }]); return; }
    // Busy: wait in line (the same message only once)
    if (this.queue.some((q) => bannerText(q.text) === text) || cur.title === text) return;
    if (m.priority === 'high') this.queue.unshift(m); else this.queue.push(m);
    while (this.queue.length > MAX_QUEUE) {
      // Too many waiting: drop the oldest normal one (high ones stay)
      const i = this.queue.findIndex((q) => q.priority !== 'high');
      this.queue.splice(i >= 0 ? i : this.queue.length - 1, 1);
    }
  }

  /**
   * A banner for a finished moment (a section, an event). It takes the spot
   * straight away; anything that arrived at the same moment is merged in.
   */
  banner(title: string, titleColor: string, lines: BannerLine[], footer = '', ms = 2800): void {
    const now = performance.now();
    const cur = this.current && now < this.current.until ? this.current : null;
    // What was showing a moment ago joins this banner as extra lines
    const earlier: BannerLine[] = cur && now - cur.born < MERGE_MS
      ? [{ text: cur.title, color: cur.titleColor }, ...cur.lines] : [];
    this.removeFloat();
    this.current = {
      kind: 'banner', born: now, until: now + ms,
      title: bannerText(title), titleColor,
      lines: [...lines, ...earlier].slice(0, MAX_LINES).map((l) => ({ text: bannerText(l.text), color: l.color })),
      footer: footer || (earlier.length && cur ? cur.footer : ''),
    };
    this.renderBanner(true);
    this.scheduleEnd();
  }

  /** Add lines to what's up now (a floating line becomes a banner) */
  private merge(cur: Current, extra: BannerLine[]): void {
    for (const l of extra) {
      if (l.text === cur.title || cur.lines.some((c) => c.text === l.text)) continue; // no repeats
      cur.lines.push(l);
    }
    cur.lines = cur.lines.slice(-MAX_LINES);
    const now = performance.now();
    if (cur.kind === 'float') {
      this.removeFloat();
      cur.kind = 'banner';
      cur.until = Math.max(cur.until, now + 2200);
      this.renderBanner(true);
    } else {
      cur.until = Math.max(cur.until, now + 1600);
      this.renderBanner(false);
    }
    this.scheduleEnd();
  }

  /** A floating line: rises, shrinks and fades (transform / opacity only: cheap) */
  private startFloat(text: string, color: string): void {
    const now = performance.now();
    const el = document.createElement('div');
    el.className = 'float-msg';
    el.textContent = text;
    el.style.color = color;
    el.style.textShadow = `0 0 10px ${color}88, 0 2px 2px rgba(0,0,0,0.85)`;
    this.container.appendChild(el);
    requestAnimationFrame(() => {
      el.style.opacity = '0';
      el.style.transform = 'translate(-50%, -70px) scale(0.9)';
    });
    this.current = { kind: 'float', born: now, until: now + FLOAT_MS, title: text, titleColor: color, lines: [], footer: '', el };
    this.scheduleEnd();
  }

  private removeFloat(): void {
    if (this.current?.el) { this.current.el.remove(); this.current.el = undefined; }
  }

  private renderBanner(pop: boolean): void {
    const c = this.current;
    if (!c) return;
    const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
    this.bannerEl.innerHTML = `
      <div class="banner-title" style="color: ${c.titleColor};">${esc(c.title)}</div>
      ${c.lines.map((l) => (/^[★☆]+$/.test(l.text) ? starRow(l.text, pop)
        : `<div class="banner-line" style="color: ${l.color ?? '#ddd'};">${esc(l.text)}</div>`)).join('')}
      ${c.footer ? `<div class="banner-footer">${esc(c.footer)}</div>` : ''}`;
    this.bannerEl.style.opacity = '1';
    if (pop) {
      this.bannerEl.animate([{ transform: 'translateX(-50%) scale(1.1)' }, { transform: 'translateX(-50%) scale(1)' }],
        { duration: 220, easing: 'cubic-bezier(.2,1.4,.4,1)' });
    }
  }

  /** When the current message is done: hide it and bring on the next */
  private scheduleEnd(): void {
    clearTimeout(this.endTimer);
    const c = this.current;
    if (!c) return;
    this.endTimer = window.setTimeout(() => this.finish(), Math.max(0, c.until - performance.now()));
  }

  private finish(): void {
    const c = this.current;
    if (c) {
      if (c.kind === 'banner') this.bannerEl.style.opacity = '0';
      this.removeFloat();
      this.current = null;
    }
    if (!this.queue.length) return;
    // Several waiting: one banner for all of them (after a short pause, so it
    // reads as a new message)
    const waiting = this.queue.splice(0, this.queue.length);
    window.setTimeout(() => {
      if (waiting.length === 1) { this.display(waiting[0]); return; }
      const [first, ...rest] = waiting;
      this.banner(first.text, first.color, rest.map((w) => ({ text: w.text, color: w.color })), '', 2600);
    }, 150);
  }

  /** Clear everything (new job, menus) */
  clear(): void {
    clearTimeout(this.endTimer);
    this.removeFloat();
    this.container.replaceChildren();
    this.current = null;
    this.queue = [];
    this.bannerEl.style.opacity = '0';
    this.tips.clear();
  }

  /** Section finished, without the details (kept for older callers) */
  showSegmentComplete(segmentNum: number, stars: number, feetRestored: number): void {
    this.banner(`SECTION ${segmentNum} COMPLETE`, '#ffffff',
      [{ text: '★'.repeat(stars) + '☆'.repeat(3 - stars), color: stars === 3 ? '#ffdd00' : '#aaaaaa' },
        { text: `+${feetRestored} ft RESTORED`, color: '#44ff44' }]);
  }

  dispose(): void {
    this.container.remove();
    this.bannerEl.remove();
  }
}
