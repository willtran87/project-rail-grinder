/**
 * PromptBar - One small bar near the bottom of the screen that shows only the
 * 2-3 controls that matter RIGHT NOW (IMPROVEMENTS.md #33):
 *
 *   driving to work     W drive · W×2 cruise · SHIFT fast travel
 *   reaching a section  SPACE grind · Q/E U/O aim
 *   left a section      ⌫ line up another pass · W×2 cruise
 *   grinding            Q/E U/O aim · A/D J/L pressure · W/S speed
 *   end of a section    ⌫ grind back · Q/E U/O aim · A/D J/L pressure
 *   fire in reach       hold X spray
 *   worn stones         S stop  →  hold Z change stones
 *   …
 *
 * Keys come from the current keymap (rebinding shows the new key), and when
 * a gamepad was used last it shows the pad's buttons instead. On a touch
 * screen it shows the on-screen controls' labels (GRIND, ▲ …), and prompts
 * for actions that have no on-screen button of their own (SPRAY, STONES,
 * CRUISE, TURN …) become buttons you can tap right in the bar. The full
 * list of controls stays in the settings menu (H).
 *
 * promptsFor() decides WHAT to show (plain logic, unit-tested);
 * PromptBar draws it, touching the page only when the text changes.
 */

import { getSettings } from '../core/settings';
import { keyCap, keyFor, keyPair, type Device } from './keyGlyphs';

/** What the bar needs to know about the game this frame */
export interface PromptState {
  /** A job is being played (not paused, not in a menu or cinematic) */
  playing: boolean;
  grinding: boolean;
  /** Grinder speed, m/s (+ forward) */
  speed: number;
  /** The section under the stones still needs work */
  onUnfinished: boolean;
  /** Metres to the start of the next unfinished section ahead (Infinity if none) */
  nextAhead: number;
  /** The next section (one the player planned on the map) is BEHIND: nextAhead is then the distance back */
  nextBehind?: boolean;
  /** Turning around would start another pass on this section, or on the one just behind (see GrindingController.turnUseful) */
  turnUseful?: boolean;
  /** Stone life 0..100, and whether stone wear is switched on yet (lessons) */
  stoneLife: number;
  wearOn: boolean;
  /** The text in the event pill (job events mention the key they need) */
  eventText: string;
  device: Device;
}

/**
 * One prompt: the key(s) and what they do. `action` (the default key name,
 * e.g. 'x') is set for one-key actions that touch screens have no fixed
 * button for: on a touch screen the prompt becomes a button for it.
 */
export interface Prompt { keys: string[]; label: string; action?: string }

const STOPPED = 0.15;

/** The 1-3 prompts for this moment, most important first */
export function promptsFor(s: PromptState): Prompt[] {
  if (!s.playing) return [];
  const d = s.device;
  const ev = s.eventText;
  const stopped = Math.abs(s.speed) < STOPPED;
  const out: Prompt[] = [];
  const add = (keys: string[], label: string, action?: string) => { if (out.length < 3) out.push({ keys, label, action }); };
  // (touch screens: the button already says what it does, so the label adds to it)
  const touch = d === 'touch';
  const grindLabel = touch || getSettings().grindMode === 'toggle' ? 'grind on/off' : 'hold to grind';

  // ---- Job events first: they need you now ----
  if (ev.includes('BROKEN RAIL AHEAD')) {
    if (!stopped) add([keyFor('s', d)], 'stop before the red flag');
    return out;
  }
  if (ev.includes('WELDING')) return out; // nothing to do but wait
  if (ev.includes('hold X to spray') || ev.includes('SPRAYING')) add([keyFor('x', d)], 'hold to spray the fire', 'x');
  else if (ev.includes('FIRE BEHIND')) add([keyFor('s', d)], 'back up to the fire');
  if (ev.includes('hold Z to repair') || ev.includes('REPAIRING')) {
    if (stopped && !s.grinding) add([keyFor('z', d)], 'hold to repair', 'z');
    else add([keyFor('s', d)], 'stop to repair');
  }
  if (ev.includes('press T')) add([keyFor('t', d)], 'ask dispatch to hold the train', 't');
  if (ev.includes('SWITCH AHEAD')) add([keyFor(' ', d)], 'lift the stones');
  // Worn stones: stop, then hold Z
  if (s.wearOn && s.stoneLife <= 30 && !s.grinding && out.length === 0) {
    if (stopped) add([keyFor('z', d)], 'hold to change stones', 'z');
    else add([keyFor('s', d)], 'stop to change stones');
  }
  if (out.length) return out;
  // An offer, not an emergency: the usual controls stay up beside it
  if (ev.includes('Press Y')) add([keyFor('y', d)], 'retry the section', 'y');

  // ---- The normal flow of work ----
  const aim = [keyPair('q', 'e', d), keyPair('u', 'o', d)];
  if (s.grinding) {
    // Near the end and it still needs work: grind straight back through it
    if (s.turnUseful) add([keyFor('backspace', d)], 'grind back', 'backspace');
    // (phones: just the buttons then. The sticks have their own labels, and
    // the full row would run into the messages beside it)
    if (touch && out.length) return out;
    add(aim, 'aim');
    add([keyPair('a', 'd', d), keyPair('j', 'l', d)], 'pressure');
    add([keyPair('w', 's', d)], 'grinding speed');
  } else if (s.onUnfinished) {
    add([keyFor(' ', d)], grindLabel);
    add(aim, 'aim at the arrow');
    // Partway in: you can also line up at the nearer end for a full pass
    if (s.turnUseful) add([keyFor('backspace', d)], 'line up a full pass', 'backspace');
  } else if (s.turnUseful && s.nextAhead >= 30) {
    // Just drove off the end of a section that isn't finished yet
    add([keyFor('backspace', d)], touch ? 'for another pass' : 'go back for another pass', 'backspace');
    if (s.nextAhead !== Infinity) add([keyFor('cruise', d)], touch ? 'to the next section' : 'cruise to the next', 'cruise');
  } else if (s.nextAhead < 30) {
    // Almost there: get ready to grind
    add([keyFor(' ', d)], `${grindLabel} at the flag`);
    if (stopped) add([keyFor(s.nextBehind ? 's' : 'w', d)], s.nextBehind ? 'back up to it' : 'drive up to it');
    else if (s.speed > 3) add([keyFor('s', d)], 'slow down');
  } else if (s.nextBehind) {
    add([keyFor('s', d)], 'back up to your planned section');
  } else {
    add([keyFor('w', d)], stopped ? 'drive to the next section' : 'drive');
    // Cruise drives there and stops at the start by itself (GrindingController)
    if (s.nextAhead !== Infinity) add([keyFor('cruise', d)], touch ? 'drives you there' : 'cruise', 'cruise');
    if (s.nextAhead > 60 && s.nextAhead !== Infinity) add([keyFor('shift', d)], 'hold for fast travel');
  }
  return out;
}

export class PromptBar {
  private el: HTMLElement;
  private last = '';
  /** Another message (a control hint) is using this spot */
  hiddenBy = false;
  /**
   * Touch screens: a prompt button was pressed (down) or let go (up).
   * HudController passes it on to the InputManager as a virtual key.
   */
  onAction?: (action: string, down: boolean) => void;
  /** The action whose button is held right now ('' = none) */
  private held = '';

  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'prompt-bar';
    this.el.className = 'ui-panel';
    document.body.appendChild(this.el);
    // One set of listeners for the whole bar ("event delegation"): the
    // buttons inside are rebuilt whenever the prompts change
    this.el.addEventListener('pointerdown', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (!btn) return;
      e.preventDefault();
      this.release();
      this.held = btn.dataset.action!;
      this.onAction?.(this.held, true);
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) this.el.addEventListener(ev, () => this.release());
  }

  /** Let go of a held prompt button */
  private release(): void {
    if (!this.held) return;
    this.onAction?.(this.held, false);
    this.held = '';
  }

  update(state: PromptState): void {
    const prompts = this.hiddenBy ? [] : promptsFor(state);
    const touch = state.device === 'touch';
    const html = prompts
      .map((p) => {
        const inner = `${p.keys.map(keyCap).join('')}<span class="prompt-label">${p.label}</span>`;
        // On a touch screen, an action without its own on-screen button is a button here
        return touch && p.action
          ? `<button class="prompt prompt-tap" data-action="${p.action}">${inner}</button>`
          : `<span class="prompt">${inner}</span>`;
      })
      .join('<span class="prompt-sep">·</span>');
    if (html === this.last) return;
    this.last = html;
    // The button under a finger is about to be replaced: let go of it first
    this.release();
    if (html) this.el.innerHTML = html;
    this.el.style.opacity = html ? '1' : '0';
    // Hidden buttons must not catch taps
    this.el.classList.toggle('has-taps', !!html && touch && prompts.some((p) => p.action));
  }
}
