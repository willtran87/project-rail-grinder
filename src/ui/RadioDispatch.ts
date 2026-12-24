/**
 * RadioDispatch - Procedural radio messages from dispatch and other trains.
 *
 * Shows text-based messages in a small panel that add atmosphere and
 * make the world feel alive. Messages appear periodically and fade out.
 */

/** What's going on in the game, so the chatter never says something untrue */
export interface RadioFacts {
  raining: boolean;
  snowing: boolean;
  night: boolean;
  /** Sections finished, and how many there are */
  done: number;
  total: number;
  /** Number of the last section finished with 3 stars (0 = none yet) */
  goodSection: number;
  slowOrderAhead: boolean;
  /** A freight is about to come past on the other track */
  freightNear: boolean;
  /** Grass fires can happen on this job, and one is burning now */
  fires: boolean;
  fireBurning: boolean;
  /** Seconds until the next revenue train (null = none due) */
  trainDue: number | null;
}

interface ChatterLine {
  from: string;
  text: string | ((f: RadioFacts) => string);
  /** Only when this is true (left out = any time) */
  when?: (f: RadioFacts) => boolean;
}

/**
 * Background chatter. Every line that states a fact has a `when`, so you never
 * hear "clear skies" in the rain or "good work on Section 4" before you've
 * been there. To add a line: put it here, with a `when` if it can be wrong.
 */
export const CHATTER: ChatterLine[] = [
  { from: 'DISPATCH', text: 'Grinder 42, you are clear to work on Main Track.' },
  { from: 'DISPATCH', text: 'Grinder 42, confirm your position, over.' },
  { from: 'DISPATCH', text: 'Reminder: write down any unusual rail conditions.' },
  { from: 'YARD', text: 'Grinder 42, water car status? How are your levels?' },
  { from: 'TRAIN 507', text: 'Horn test... all clear.' },
  { from: 'DISPATCH', text: 'Slow order in effect ahead of you. Watch your speed.', when: (f) => f.slowOrderAhead },
  { from: 'DISPATCH', text: 'Weather report: clear skies, low humidity. Watch for fire risk.', when: (f) => !f.raining && !f.snowing && f.fires },
  { from: 'DISPATCH', text: 'Weather report: rain all along the division. Wet rail cuts slower.', when: (f) => f.raining },
  { from: 'DISPATCH', text: 'Weather report: snow all along the division. Mind your footing.', when: (f) => f.snowing },
  { from: 'YARD', text: 'Night shift\'s on. We can see your work lights from here.', when: (f) => f.night },
  { from: 'TRAIN 118', text: 'Freight coming past you on Track 2, heads up.', when: (f) => f.freightNear },
  { from: 'TRAIN 204', text: 'Grinder 42, that\'s us coming up on Track 2. Looking good down there.', when: (f) => f.freightNear },
  { from: 'DISPATCH', text: (f) => `Quality check on Section ${f.goodSection} came back good. Nice work.`, when: (f) => f.goodSection > 0 },
  { from: 'DISPATCH', text: 'Good work out there. Keep those rails smooth.', when: (f) => f.done > 0 },
  { from: 'DISPATCH', text: (f) => `Speed restriction lifted on Section ${f.goodSection}. Good grinding.`, when: (f) => f.goodSection > 0 },
  { from: 'SAFETY', text: 'Fire watch reports all clear behind you.', when: (f) => f.fires && !f.fireBurning && f.done > 0 },
  { from: 'DISPATCH', text: 'That\'s the halfway mark, Grinder 42. Keep it up.', when: (f) => f.total > 3 && f.done / f.total >= 0.45 && f.done / f.total <= 0.6 },
  { from: 'DISPATCH', text: (f) => `Next train is about ${Math.round(f.trainDue! / 60)} minutes out from you.`, when: (f) => f.trainDue !== null && f.trainDue >= 90 },
];

/** The next line that's true right now, going round the list from `from`; -1 = none */
export function nextChatter(from: number, facts: RadioFacts): number {
  for (let k = 0; k < CHATTER.length; k++) {
    const i = (from + k) % CHATTER.length;
    if (CHATTER[i].when?.(facts) ?? true) return i;
  }
  return -1;
}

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
   * @param facts - what's true right now (only asked when a line is due)
   */
  update(dt: number, busy = false, facts?: () => RadioFacts): void {
    this.timer += dt;
    // A story call that had to wait: play it as soon as the corner is free
    if (this.pending.length && performance.now() >= this.heldUntil) {
      const next = this.pending.shift()!;
      this.play(next.from, next.text); // (not say(): the play-test logs say() calls once)
      return;
    }
    if (performance.now() < this.heldUntil) return;

    if (!this.visible && this.timer >= this.nextIn && !busy && facts) {
      this.showNext(facts());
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

  private showNext(facts: RadioFacts): void {
    const i = nextChatter(this.messageIndex, facts);
    if (i < 0) return;
    this.messageIndex = i + 1;
    const msg = CHATTER[i];
    const text = typeof msg.text === 'string' ? msg.text : msg.text(facts);
    this.messageEl.innerHTML = `<span class="radio-from">${msg.from}</span>"${text}"`;

    this.container.style.opacity = '1';
    this.visible = true;
    this.timer = 0;
    this.onShow?.(6);
  }

  private shuffleMessages(): void {
    for (let i = CHATTER.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [CHATTER[i], CHATTER[j]] = [CHATTER[j], CHATTER[i]];
    }
  }

  dispose(): void {
    this.container.remove();
  }
}
