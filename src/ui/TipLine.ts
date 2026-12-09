/**
 * TipLine - The small side line for tips (IMPROVEMENTS.md #36).
 *
 * Tips and coaching are useful but never urgent, so they don't get a big
 * message in the middle of the screen. They go here instead: one quiet line
 * at the lower left, one tip at a time. A newer tip replaces the old one.
 *
 * Used for: low-priority floating messages ("Finish on fine stones for a
 * MIRROR FINISH"), the coach's callouts, weather notices.
 */

import { stripEmoji, tidyMoney } from './format';

export class TipLine {
  private el: HTMLElement;
  private timer = 0;
  private text = '';

  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'tip-line';
    this.el.className = 'ui-panel';
    document.body.appendChild(this.el);
  }

  /**
   * Show a tip.
   * @param text - plain text (sentence case is fine: tips aren't shouted)
   * @param from - a short label in front, e.g. 'COACH' or 'TIP'
   */
  show(text: string, from = 'TIP', seconds = 4.5): void {
    const clean = tidyMoney(stripEmoji(text));
    if (clean === this.text && this.el.style.opacity === '1') return; // already up
    this.text = clean;
    this.el.innerHTML = `<span class="tip-from">${from}</span>`;
    this.el.append(document.createTextNode(clean)); // text, not HTML: safe for any message
    this.el.style.opacity = '1';
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { this.el.style.opacity = '0'; this.text = ''; }, seconds * 1000);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.el.style.opacity = '0';
    this.text = '';
  }
}
