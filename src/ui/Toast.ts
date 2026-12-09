/**
 * Toast - Small notices that slide in at the top left and leave by themselves
 * (achievements unlocked, new paint scheme, …).
 *
 * Part of the one message channel (IMPROVEMENTS.md #36): at most MAX_LIVE
 * toasts are on screen; more wait in a queue and come in one after another
 * (a burst of five achievements no longer covers the screen). The same
 * notice is never queued twice.
 *
 * `show()` stays the entry point: the play-test bot wraps it to log notices.
 */

import { iconForEmoji } from './icons';
import { tidyMoney, stripEmoji } from './format';

interface Pending { icon: string; title: string; text: string; seconds: number }

/** Most toasts on screen at once */
const MAX_LIVE = 2;
/** Gap between toasts coming in from the queue (ms) */
const STAGGER_MS = 600;

export class Toast {
  private box: HTMLElement;
  private live = 0;
  private queue: Pending[] = [];
  private lastShown = 0;
  private waiting = 0;

  constructor() {
    this.box = document.createElement('div');
    this.box.id = 'toast-box';
    document.body.appendChild(this.box);
  }

  /**
   * @param icon - an emoji (drawn as the matching line icon)
   * @param title - bold first line, @param text - second line
   */
  show(icon: string, title: string, text: string, seconds = 4.5): void {
    if (this.queue.some((q) => q.title === title && q.text === text)) return;
    this.queue.push({ icon, title, text, seconds });
    this.pump();
  }

  /** Bring on the next toast if there's room (and it isn't too soon) */
  private pump(): void {
    if (!this.queue.length || this.live >= MAX_LIVE) return;
    const wait = this.lastShown + STAGGER_MS - performance.now();
    if (wait > 0) {
      clearTimeout(this.waiting);
      this.waiting = window.setTimeout(() => this.pump(), wait);
      return;
    }
    this.draw(this.queue.shift()!);
    this.pump();
  }

  private draw(t: Pending): void {
    this.live++;
    this.lastShown = performance.now();
    const el = document.createElement('div');
    el.className = 'toast ui-panel';
    const iconEl = document.createElement('div');
    iconEl.className = 'toast-icon';
    iconEl.innerHTML = iconForEmoji(t.icon);
    const body = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'toast-title';
    title.textContent = tidyMoney(stripEmoji(t.title)).toUpperCase();
    const text = document.createElement('div');
    text.className = 'toast-text';
    text.textContent = tidyMoney(t.text);
    body.append(title, text);
    el.append(iconEl, body);
    this.box.appendChild(el);
    el.animate([{ transform: 'translateX(-120%)', opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }],
      { duration: 280, easing: 'cubic-bezier(.2,1.2,.4,1)' });
    setTimeout(() => {
      el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: 'forwards' }).onfinish = () => {
        el.remove();
        this.live--;
        this.pump();
      };
    }, t.seconds * 1000);
  }
}
