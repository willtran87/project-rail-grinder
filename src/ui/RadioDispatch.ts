/**
 * RadioDispatch - Procedural radio messages from dispatch and other trains.
 *
 * Shows text-based messages in a small panel that add atmosphere and
 * make the world feel alive. Messages appear periodically and fade out.
 */

const MESSAGES = [
  { from: 'DISPATCH', text: 'Grinder 42, you are clear to proceed on Main Track.' },
  { from: 'DISPATCH', text: 'Be advised, slow order in effect ahead. Reduce speed.' },
  { from: 'DISPATCH', text: 'Weather report: clear skies, low humidity. Watch for fire risk.' },
  { from: 'DISPATCH', text: 'Grinder 42, confirm your position, over.' },
  { from: 'DISPATCH', text: 'Good work out there. Keep those rails smooth.' },
  { from: 'DISPATCH', text: 'Next inspection crew coming through in 45 minutes.' },
  { from: 'TRAIN 118', text: 'Eastbound freight passing on Track 2, heads up.' },
  { from: 'TRAIN 204', text: 'Westbound manifest, 118 cars, passing your location.' },
  { from: 'YARD', text: 'Grinder 42, water car status? How are your levels?' },
  { from: 'DISPATCH', text: 'Quality check on Section 4 came back good. Nice work.' },
  { from: 'DISPATCH', text: 'Reminder: document any unusual rail conditions.' },
  { from: 'TRAIN 507', text: 'Horn test... all clear.' },
  { from: 'DISPATCH', text: 'Speed restriction lifted on Section 7. Good grinding.' },
  { from: 'SAFETY', text: 'Fire watch crew reports all clear behind you.' },
  { from: 'DISPATCH', text: 'Keep it up, Grinder 42. Halfway through the shift.' },
];

export class RadioDispatch {
  private container: HTMLElement;
  private messageEl: HTMLElement;
  private timer: number = 8;
  private nextIn: number = 10 + Math.random() * 15;
  private messageIndex: number = 0;
  private visible: boolean = false;
  /** Story calls waiting while the card panel is using this corner */
  private pending: { from: string; text: string }[] = [];
  /** The radio stays out of the way until this time (performance.now() ms) */
  private heldUntil = 0;

  constructor() {
    this.container = document.createElement('div');
    this.container.id = 'radio-dispatch';
    // Styled in index.html (#radio-dispatch): same panel look as the rest of the HUD
    this.container.className = 'ui-panel';

    const header = document.createElement('div');
    header.className = 'radio-header';
    header.textContent = 'RADIO';
    this.container.appendChild(header);

    this.messageEl = document.createElement('div');
    this.container.appendChild(this.messageEl);

    document.body.appendChild(this.container);

    // Shuffle messages
    this.shuffleMessages();
  }

  /**
   * @param busy - something more important is on screen (a card, a banner):
   *               background chatter waits
   */
  update(dt: number, busy = false): void {
    this.timer += dt;
    // A story call that had to wait: play it as soon as the corner is free
    if (this.pending.length && performance.now() >= this.heldUntil) {
      const next = this.pending.shift()!;
      this.play(next.from, next.text); // (not say(): the play-test logs say() calls once)
      return;
    }
    if (performance.now() < this.heldUntil) return;

    if (!this.visible && this.timer >= this.nextIn && !busy) {
      this.showNext();
    }

    if (this.visible && this.timer > 6) {
      this.container.style.opacity = '0';
      this.visible = false;
      // Background chatter now and then (the play-test found it added to the noise)
      this.nextIn = 35 + Math.random() * 35;
      this.timer = 0;
    }
  }

  /**
   * Keep the radio out of the way for a while (a card is showing in the same
   * corner). Calls made meanwhile wait and play afterwards.
   */
  holdFor(ms: number): void {
    this.heldUntil = Math.max(this.heldUntil, performance.now() + ms);
    this.container.style.opacity = '0';
    this.visible = false;
  }

  /** Play a specific message now (story beats); it stays up a little longer */
  say(from: string, text: string): void {
    // The card panel has this corner: wait for it (keep at most two calls)
    if (performance.now() < this.heldUntil) {
      if (!this.pending.some((p) => p.text === text)) this.pending.push({ from, text });
      this.pending = this.pending.slice(-2);
      return;
    }
    this.play(from, text);
  }

  /**
   * Called each time a message appears, with how long it stays on screen (s).
   * Game hooks the radio squelch to it: audio.playRadio(seconds), which also
   * dips the music while the message shows.
   */
  onShow: ((seconds: number) => void) | null = null;

  private play(from: string, text: string): void {
    this.messageEl.innerHTML = `<span class="radio-from">${from}</span>"${text}"`;
    this.container.style.opacity = '1';
    this.visible = true;
    this.timer = -4; // ~10 s on screen instead of 6
    this.onShow?.(10);
  }

  private showNext(): void {
    const msg = MESSAGES[this.messageIndex % MESSAGES.length];
    this.messageIndex++;

    this.messageEl.innerHTML = `<span class="radio-from">${msg.from}</span>"${msg.text}"`;

    this.container.style.opacity = '1';
    this.visible = true;
    this.timer = 0;
    this.onShow?.(6);
  }

  private shuffleMessages(): void {
    for (let i = MESSAGES.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [MESSAGES[i], MESSAGES[j]] = [MESSAGES[j], MESSAGES[i]];
    }
  }

  dispose(): void {
    this.container.remove();
  }
}
