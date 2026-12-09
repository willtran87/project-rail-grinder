/**
 * UiSounds - The menu / feedback sound family (all synthesized, no files).
 *
 * One "family": every sound is a few soft sine/triangle notes from the same
 * C-major-pentatonic palette as the music, with fast, gentle attacks, all
 * going through one shared low-pass filter that rounds off any edge. They
 * are deliberately short and quiet: UI sounds should be felt more than heard.
 *
 *   hover     a tiny high "tik"                     (rate-limited)
 *   click     a soft wooden "tok" with a little tap
 *   tab       two quick notes, up
 *   purchase  a light three-note "ka-ching" with a shimmer
 *   star      a bell; later stars ring higher
 *   rankUp    a rising arpeggio that settles into a chord
 *   error     two low soft notes, down (gentle, never a buzzer)
 *   blockChime(step)  a bell whose pitch climbs the scale as `step` rises
 *
 * Cost per call: each note is one oscillator + one gain that stop and clean
 * themselves up. The filter, bus and noise buffer are shared and reused, and
 * a cap on how many notes can ring at once stops spam (e.g. hover sweeps).
 */

import { chimeFrequency } from './mixMath';
import type { UiSoundName } from './uiSound';

/** Never more than this many UI notes ringing at once */
const MAX_VOICES = 14;
/** Seconds between hover sounds (sweeping the mouse over a list) */
const HOVER_GAP = 0.05;

export class UiSounds {
  /** Shared low-pass that every UI note goes through (keeps them soft) */
  private tone: BiquadFilterNode;
  /** Shared band-pass for the little noise "tap" in clicks */
  private tapFilter: BiquadFilterNode;
  private voices = 0;
  private lastHover = -1;

  /**
   * @param ctx - the game's AudioContext
   * @param uiOut - where menu sounds go (the UI bus: not ducked, no reverb)
   * @param chimeOut - where the in-game block chime goes (the effects bus)
   * @param noise - the shared white-noise buffer
   */
  constructor(private ctx: AudioContext, uiOut: AudioNode, private chimeOut: AudioNode, private noise: AudioBuffer) {
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 5200;
    this.tone.Q.value = 0.5;
    this.tone.connect(uiOut);
    this.tapFilter = ctx.createBiquadFilter();
    this.tapFilter.type = 'bandpass';
    this.tapFilter.frequency.value = 3500;
    this.tapFilter.Q.value = 1.2;
    this.tapFilter.connect(this.tone);
  }

  /** Play one of the named UI sounds */
  play(name: UiSoundName, arg = 0): void {
    switch (name) {
      case 'hover': this.hover(); break;
      case 'click': this.click(); break;
      case 'tab': this.tab(); break;
      case 'purchase': this.purchase(); break;
      case 'star': this.star(arg); break;
      case 'rankUp': this.rankUp(); break;
      case 'error': this.error(); break;
    }
  }

  // ---- The sounds ----

  private hover(): void {
    const t = this.ctx.currentTime;
    if (t - this.lastHover < HOVER_GAP) return;
    this.lastHover = t;
    this.voice(1318.5, t, 0.05, 0.02, 'sine');               // E6, very short and quiet
  }

  private click(): void {
    const t = this.ctx.currentTime;
    this.voice(880, t, 0.09, 0.05, 'triangle', 660);         // A5 dropping a little: "tok"
    this.tap(t, 0.025);
  }

  private tab(): void {
    const t = this.ctx.currentTime;
    this.voice(784, t, 0.07, 0.035, 'triangle');             // G5
    this.voice(1047, t + 0.045, 0.1, 0.035, 'triangle');     // C6
  }

  private purchase(): void {
    const t = this.ctx.currentTime;
    this.tap(t, 0.02);
    this.voice(1047, t, 0.12, 0.04, 'triangle');             // C6
    this.voice(1319, t + 0.05, 0.12, 0.04, 'triangle');      // E6
    this.voice(1568, t + 0.1, 0.25, 0.04, 'triangle');       // G6
    this.voice(2093, t + 0.12, 0.4, 0.015, 'sine');          // C7 shimmer
  }

  /** @param index - which star (0, 1, 2): each one rings a step higher */
  private star(index: number): void {
    const t = this.ctx.currentTime;
    const f = [1047, 1319, 1568][Math.max(0, Math.min(2, Math.floor(index) || 0))];
    this.bell(f, t, 0.055, 0.8, this.tone);
  }

  private rankUp(): void {
    const t = this.ctx.currentTime;
    [523, 659, 784, 1047].forEach((f, i) => this.voice(f, t + i * 0.07, 0.18, 0.04, 'triangle'));
    // ...then the chord, held and fading
    for (const f of [523, 659, 784, 1047]) this.voice(f, t + 0.3, 0.9, 0.022, 'sine');
  }

  private error(): void {
    const t = this.ctx.currentTime;
    this.voice(330, t, 0.12, 0.045, 'triangle');             // E4
    this.voice(247, t + 0.1, 0.18, 0.045, 'triangle');       // B3
  }

  /**
   * Rail block chime: a soft bell. `step` is how many good blocks in a row
   * (0 = first); each step climbs the pentatonic scale (see chimeFrequency).
   * Goes to the effects bus so it echoes in tunnels like the grinding does.
   */
  blockChime(step: number): void {
    const t = this.ctx.currentTime;
    this.bell(chimeFrequency(step), t, 0.07, 1.1, this.chimeOut);
  }

  // ---- Building blocks ----

  /**
   * A soft bell: the main note plus two quieter overtones that die away
   * faster (that's what makes a bell sound like a bell, not a beep).
   */
  private bell(freq: number, t: number, vol: number, dur: number, dest: AudioNode): void {
    this.voice(freq, t, dur, vol, 'sine', 0, dest);
    this.voice(freq * 2, t, dur * 0.45, vol * 0.25, 'sine', 0, dest);
    this.voice(freq * 3.01, t, dur * 0.2, vol * 0.1, 'sine', 0, dest); // a hair sharp: shimmer
  }

  /**
   * One note: an oscillator through a gain envelope (5 ms fade in, then an
   * exponential fade out). Both nodes stop themselves and are then freed.
   * @param endFreq - if set, the pitch slides to this over the note
   */
  private voice(freq: number, start: number, dur: number, vol: number,
                type: OscillatorType, endFreq = 0, dest: AudioNode = this.tone): void {
    if (this.voices >= MAX_VOICES) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (endFreq > 0) osc.frequency.exponentialRampToValueAtTime(endFreq, start + dur * 0.6);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g).connect(dest);
    this.voices++;
    osc.onended = () => { this.voices--; g.disconnect(); };
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  /** A tiny burst of filtered noise: the "tap" of a finger on a key */
  private tap(start: number, vol: number): void {
    if (this.voices >= MAX_VOICES) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + 0.018);
    src.connect(g).connect(this.tapFilter);
    this.voices++;
    src.onended = () => { this.voices--; g.disconnect(); };
    src.start(start, Math.random() * 2, 0.025);
  }
}
