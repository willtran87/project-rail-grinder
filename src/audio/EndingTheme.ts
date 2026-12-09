/**
 * EndingTheme - A short, warm closing cue (~14 s) for the credits / ending
 * screen. Synthesized like everything else: no audio files.
 *
 * In C major, slow and gentle: a soft pad, a sine bass and a bell melody over
 *     C – Am – F – G – F – G – C (held, fading)
 * which ends "at home" on C, so it feels finished.
 *
 * All notes are scheduled up front on the audio clock when it starts (about
 * 120 small nodes, once). stop() fades it out and cancels any notes that
 * haven't started yet.
 */

/** Seconds per chord */
const BAR = 1.8;
/** Chords as frequencies (Hz): [bass, pad note, pad note, pad note] */
const CHORDS: number[][] = [
  [65.41, 261.63, 329.63, 392.0],   // C   (C2 | C4 E4 G4)
  [55.0, 261.63, 329.63, 440.0],    // Am  (A1 | C4 E4 A4)
  [43.65, 261.63, 349.23, 440.0],   // F   (F1 | C4 F4 A4)
  [49.0, 246.94, 293.66, 392.0],    // G   (G1 | B3 D4 G4)
  [43.65, 261.63, 349.23, 440.0],   // F
  [49.0, 246.94, 293.66, 392.0],    // G
  [65.41, 261.63, 329.63, 392.0],   // C   (the last one rings out)
];
/** Melody: [bar (can be fractional), frequency, length in seconds] */
const MELODY: Array<[number, number, number]> = [
  [0, 783.99, 0.9], [0.5, 659.25, 1.2],     // G5 E5
  [1, 880.0, 0.9], [1.5, 659.25, 1.2],      // A5 E5
  [2, 698.46, 0.9], [2.5, 880.0, 1.2],      // F5 A5
  [3, 783.99, 0.9], [3.5, 587.33, 1.2],     // G5 D5
  [4, 880.0, 0.9], [4.5, 1046.5, 1.2],      // A5 C6
  [5, 1174.66, 0.9], [5.5, 987.77, 1.2],    // D6 B5
  [6, 1046.5, 4.5],                         // C6, held
];
/** How long the last chord rings, seconds */
const LAST_CHORD = 5;
/** Total length of the cue, seconds */
export const ENDING_THEME_SECONDS = (CHORDS.length - 1) * BAR + LAST_CHORD;

export class EndingTheme {
  private out: GainNode;
  private sources: OscillatorNode[] = [];
  private stopped = false;

  /**
   * Start playing right away.
   * @param ctx - the game's AudioContext
   * @param destination - where to send it (the music bus)
   * @param volume - 0..1 (the music volume setting)
   */
  constructor(private ctx: AudioContext, destination: AudioNode, volume: number) {
    this.out = ctx.createGain();
    this.out.gain.value = volume;
    this.out.connect(destination);
    // A warm low-pass over the whole cue: no sharp edges
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = 2400;
    warm.Q.value = 0.4;
    warm.connect(this.out);

    const t0 = ctx.currentTime + 0.05;
    CHORDS.forEach((chord, i) => {
      const start = t0 + i * BAR;
      const last = i === CHORDS.length - 1;
      const dur = last ? LAST_CHORD : BAR + 0.5; // overlap a little: smooth changes
      this.note(chord[0], start, dur, 0.07, 'sine', 0.15, warm);                // bass
      for (const f of chord.slice(1)) {
        // Pad: two slightly detuned triangles per note = a soft, wide chorus
        this.note(f * 0.998, start, dur, 0.018, 'triangle', 0.4, warm);
        this.note(f * 1.002, start, dur, 0.018, 'triangle', 0.4, warm);
      }
    });
    for (const [bar, f, len] of MELODY) {
      const start = t0 + bar * BAR;
      // Bell: the note plus a soft octave that fades sooner
      this.note(f, start, len, 0.045, 'sine', 0.01, warm);
      this.note(f * 2, start, len * 0.4, 0.008, 'sine', 0.01, warm);
    }
  }

  /** Fade out over ~0.5 s and cancel everything still to come */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.15);
    for (const o of this.sources) {
      try { o.stop(t + 0.8); } catch { /* already stopped */ }
    }
    setTimeout(() => this.out.disconnect(), 1000);
  }

  /** One note with a soft swell in (`attack` s) and a smooth fade out */
  private note(freq: number, start: number, dur: number, vol: number,
               type: OscillatorType, attack: number, dest: AudioNode): void {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(vol, start + attack);
    g.gain.setTargetAtTime(0, start + Math.max(attack, dur * 0.45), dur * 0.22);
    o.connect(g).connect(dest);
    o.start(start);
    o.stop(start + dur + 0.3);
    this.sources.push(o);
  }
}
