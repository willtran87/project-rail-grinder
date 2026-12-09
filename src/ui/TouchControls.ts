/**
 * TouchControls - On-screen controls for phones and tablets.
 *
 *   left stick    left stone:  ◀▶ angle, ▲▼ pressure      (bottom-left corner)
 *   right stick   right stone: ◀▶ angle, ▲▼ pressure      (bottom-right corner)
 *   ▲ ▼ ≫        drive forward / back, fast travel        (above the left stick)
 *   GRIND         stones down / up (a toggle)              (above the right stick)
 *   🎥 ❚❚         next camera, pause                       (top right)
 *
 * Everything becomes "virtual keys" in the InputManager, exactly like the
 * gamepad, so the game reads touch the same way it reads the keyboard.
 * Actions that are only needed now and then (spray a fire, change stones,
 * cruise, back up …) have no fixed button: the prompt bar turns into a
 * tappable button for them exactly when they're useful (ui/PromptBar.ts).
 *
 * Only made on touch screens. It also adds `touch-ui` to <body>, and the
 * "TOUCH SCREENS" styles at the end of index.html use that to place these
 * controls and fit the rest of the HUD around them (phones in landscape
 * and portrait).
 *
 * Why the controls used to be missing on phones: the profile panels and the
 * track map were wider than a phone screen, so the mobile browser widened
 * the page to fit them, and controls pinned to the bottom / right of that
 * wider page ended up outside the visible screen. The phone styles now keep
 * every HUD piece inside the screen.
 */

import type { InputManager } from '../core/InputManager';
import { getSettings } from '../core/settings';

/** Is this a touch screen? (a finger is the main pointer, not a mouse) */
export function isTouchScreen(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches === true;
  return coarse && ('ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0);
}

export class TouchControls {
  readonly enabled: boolean;
  private root: HTMLElement | null = null;
  private grindBtn: HTMLElement | null = null;
  /** Hold-to-grind setting: is our GRIND button holding the stones down? */
  private grindHeld = false;
  private shown = false;
  private lastGrinding = false;

  constructor(private input: InputManager) {
    this.enabled = isTouchScreen();
    if (!this.enabled) return;
    document.body.classList.add('touch-ui');
    // Prompts and hints use the on-screen labels from the start (no keyboard here)
    input.lastDevice = 'touch';
    this.build();
  }

  /** Show only during play */
  setVisible(on: boolean): void {
    if (!this.root || on === this.shown) return;
    this.shown = on;
    this.root.style.display = on ? 'block' : 'none';
    // Leaving play (pause, results): let go of the stones
    if (!on && this.grindHeld) { this.grindHeld = false; this.input.setTouchKey(' ', false); }
  }

  /**
   * Every frame (Game.update): light the GRIND button while the stones are
   * really down. (The game can lift them by itself, e.g. over a switch.)
   */
  syncGrinding(grinding: boolean): void {
    if (!this.grindBtn || grinding === this.lastGrinding) return;
    this.lastGrinding = grinding;
    this.grindBtn.classList.toggle('on', grinding);
  }

  private build(): void {
    const root = document.createElement('div');
    root.id = 'touch-controls';
    root.appendChild(this.stick('tc-left', 'LEFT STONE', { x: ['q', 'e'], y: ['d', 'a'] }));
    root.appendChild(this.stick('tc-right', 'RIGHT STONE', { x: ['u', 'o'], y: ['l', 'j'] }));

    const drive = this.group('tc-drive');
    drive.appendChild(this.holdButton('▲', 'w', 'Drive forward'));
    drive.appendChild(this.holdButton('▼', 's', 'Drive back'));
    // (≫ rather than the ⏩ emoji, which phones draw as a coloured picture)
    drive.appendChild(this.holdButton('≫', 'shift', 'Fast travel'));
    root.appendChild(drive);

    const grind = this.group('tc-grind-wrap');
    this.grindBtn = this.grindButton();
    grind.appendChild(this.grindBtn);
    root.appendChild(grind);

    const sys = this.group('tc-sys');
    sys.appendChild(this.tapButton('🎥', 'camnext', 'Next camera'));
    sys.appendChild(this.tapButton('❚❚', 'escape', 'Pause'));
    root.appendChild(sys);

    document.body.appendChild(root);
    this.root = root;
  }

  /** A box that places a few buttons together (positions: index.html) */
  private group(cls: string): HTMLElement {
    const g = document.createElement('div');
    g.className = `tc-group ${cls}`;
    return g;
  }

  private baseButton(label: string, title: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = 'tc-btn';
    b.textContent = label;
    b.setAttribute('aria-label', title);
    return b;
  }

  /** Held down while the finger is on it (driving, fast travel) */
  private holdButton(label: string, key: string, title: string): HTMLElement {
    const b = this.baseButton(label, title);
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.input.setTouchKey(key, true); b.classList.add('on'); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) {
      b.addEventListener(ev, () => { this.input.setTouchKey(key, false); b.classList.remove('on'); });
    }
    return b;
  }

  /** One quick press (camera, pause) */
  private tapButton(label: string, key: string, title: string): HTMLElement {
    const b = this.baseButton(label, title);
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.input.setTouchKey(key, true);
      setTimeout(() => this.input.setTouchKey(key, false), 80);
    });
    return b;
  }

  /**
   * GRIND is a toggle on touch screens, because both thumbs are busy on the sticks.
   *  - "Hold to grind" setting: the button holds the grind key down for you
   *    until you tap it again.
   *  - "Press to toggle" setting: the game already toggles on each press,
   *    so the button just sends one press.
   */
  private grindButton(): HTMLElement {
    const b = this.baseButton('GRIND', 'Grind on / off');
    b.classList.add('tc-grind');
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (getSettings().grindMode === 'toggle') {
        this.input.setTouchKey(' ', true);
        setTimeout(() => this.input.setTouchKey(' ', false), 80);
        return;
      }
      // Hold setting. If the game lifted the stones by itself while we were
      // "holding", this tap lowers them again (instead of seeming to do nothing)
      this.grindHeld = !(this.grindHeld && this.lastGrinding);
      this.input.setTouchKey(' ', false);
      if (this.grindHeld) this.input.setTouchKey(' ', true);
    });
    return b;
  }

  /** A thumb stick: drag from its centre; past a dead zone it holds the matching keys */
  private stick(cls: string, label: string, keys: { x: [string, string]; y: [string, string] }): HTMLElement {
    const base = document.createElement('div');
    base.className = `tc-stick ${cls}`;
    const knob = document.createElement('div');
    knob.className = 'tc-knob';
    base.appendChild(knob);
    const name = document.createElement('div');
    name.className = 'tc-stick-label';
    name.textContent = label;
    base.appendChild(name);
    let id = -1;
    /** dx, dy: finger offset from the centre (px); radius: the stick's radius (px) */
    const set = (dx: number, dy: number, radius: number) => {
      const len = Math.hypot(dx, dy);
      const k = len > radius ? radius / len : 1; // the knob stays inside the ring
      knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
      const dead = radius * 0.3;
      this.input.setTouchKey(keys.x[0], dx < -dead);
      this.input.setTouchKey(keys.x[1], dx > dead);
      this.input.setTouchKey(keys.y[0], dy < -dead); // up
      this.input.setTouchKey(keys.y[1], dy > dead);  // down
    };
    // The stick's size comes from CSS (smaller on phones), so measure it each time
    const move = (e: PointerEvent) => {
      const r = base.getBoundingClientRect();
      set(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2, r.width / 2);
    };
    base.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      id = e.pointerId;
      base.setPointerCapture(e.pointerId);
      move(e);
    });
    base.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
    const end = () => { id = -1; set(0, 0, 1); };
    base.addEventListener('pointerup', end);
    base.addEventListener('pointercancel', end);
    return base;
  }
}
