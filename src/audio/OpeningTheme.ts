/**
 * OpeningTheme - The music of the cinematic opening, and the freight train
 * that thunders through its first shot. Synthesized like everything else: no
 * audio files.
 *
 * Same tempo (96 bpm) and chords (Am F C G) as the game's own score, and it
 * comes home to C major with the first notes of the ending theme, so the
 * opening, the game and the ending belong together. The bars match the shots
 * in game/openingPlan.ts:
 *
 *   (loading)   a low hum, for as long as it takes
 *   bar  0- 2   the freight: rumble and wheels, a dark chord under it
 *   bar  2- 4   a few lonely bells over the worn rail
 *   bar  4- 6   the chord opens up; stars
 *   bar  6- 8   a pulse, growing ... then half a second of nothing
 *   bar  8-12   the stones drop: drums, bass, anvil, melody
 *   bar 12-14   the drums fall away, everything rises
 *   bar 14-17   home: C major
 *
 * All notes are scheduled up front when the film starts, on the audio clock.
 * The film follows that clock (`time`), so sound and picture stay together
 * even if the computer can't draw every frame.
 */

import { BAR, STONES_DROP, LOGO_AT, OPENING_SECONDS, OPENING_FREIGHT_SPEED, freightAt } from '../game/openingPlan';

const BEAT = BAR / 4;
/** Note number (60 = middle C, 69 = the A at 440 Hz) → frequency */
const hz = (note: number): number => 440 * Math.pow(2, (note - 69) / 12);

/** Chords: bass note, then the notes above it */
const AM = [33, 57, 60, 64], F = [29, 57, 60, 65], C = [36, 55, 60, 64], G = [31, 55, 59, 62];

/** The held chords: [first bar, length in bars, chord, loudness] */
const PADS: [number, number, number[], number][] = [
  [0, 2, AM, 0.6], [2, 1, AM, 0.55], [3, 1, F, 0.6], [4, 1, F, 0.8], [5, 1, G, 0.8], [6, 1.75, AM, 0.8],
  [8, 1, AM, 1], [9, 1, F, 1], [10, 1, C, 1], [11, 1, G, 1], [12, 1, F, 1.1], [13, 1, G, 1.2],
];
/** The melody once the stones are down: [bar, beat, note, length in beats] */
const MELODY: [number, number, number, number][] = [
  [8, 0, 69, 1.5], [8, 1.5, 72, 0.5], [8, 2, 76, 2],
  [9, 0, 77, 1], [9, 1, 76, 1], [9, 2, 72, 2],
  [10, 0, 79, 2], [10, 2, 76, 1], [10, 3, 72, 1],
  [11, 0, 74, 2], [11, 2, 71, 1], [11, 3, 74, 1],
  [12, 0, 81, 2], [12, 2, 84, 2],
  [13, 0, 83, 2], [13, 2, 86, 2],
];
/** Bells: over the worn rail, under the stars, and at home [seconds, note, loudness] */
const BELLS: [number, number, number][] = [
  [2.1 * BAR, 76, 0.7], [2.6 * BAR, 72, 0.6], [3.1 * BAR, 77, 0.7], [3.6 * BAR, 72, 0.55],
  [4 * BAR, 81, 0.6], [4.25 * BAR, 84, 0.5], [4.5 * BAR, 88, 0.5], [5 * BAR, 83, 0.6], [5.25 * BAR, 86, 0.5], [5.5 * BAR, 91, 0.45],
  // (the ending theme's opening notes)
  [LOGO_AT, 79, 1], [LOGO_AT + 2 * BEAT, 76, 0.9], [LOGO_AT + 4 * BEAT, 81, 0.9], [LOGO_AT + 6 * BEAT, 84, 1],
];

export class OpeningTheme {
  private readonly music: GainNode;
  private readonly effects: GainNode;
  private readonly warm: BiquadFilterNode;
  private readonly hum: GainNode;
  private readonly playing: AudioScheduledSourceNode[] = [];
  private startAt = NaN;
  private stopped = false;

  /**
   * Starts the low hum right away; call begin() when the film starts.
   * @param musicOut / effectsOut - the music and effects buses
   * @param volume - 0..1, the music volume setting
   * @param noise - the shared white-noise buffer
   */
  constructor(private readonly ctx: BaseAudioContext, musicOut: AudioNode, effectsOut: AudioNode,
              volume: number, private readonly noise: AudioBuffer) {
    this.music = ctx.createGain();
    this.music.gain.value = volume;
    this.music.connect(musicOut);
    this.effects = ctx.createGain();
    this.effects.connect(effectsOut);
    // Everything held or sung goes through one soft low-pass: no sharp edges
    this.warm = ctx.createBiquadFilter();
    this.warm.type = 'lowpass';
    this.warm.frequency.value = 2600;
    this.warm.Q.value = 0.4;
    this.warm.connect(this.music);

    this.hum = ctx.createGain();
    this.hum.gain.setValueAtTime(0, ctx.currentTime);
    this.hum.gain.linearRampToValueAtTime(1, ctx.currentTime + 2.5);
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 180;
    low.connect(this.hum).connect(this.music);
    for (const [note, detune, level] of [[33, -4, 0.09], [33, 5, 0.09], [45, 0, 0.04], [52, 3, 0.03]]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = hz(note);
      o.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = level;
      o.connect(g).connect(low);
      o.start();
      this.playing.push(o);
    }
  }

  /** Seconds into the film, by the audio clock (null before begin()) */
  get time(): number | null {
    return Number.isNaN(this.startAt) ? null : this.ctx.currentTime - this.startAt;
  }

  /** The film starts: write out the whole score */
  begin(): void {
    const t0 = this.startAt = this.ctx.currentTime + 0.12;
    // The hum stays until the black before the stones drop
    this.hum.gain.cancelScheduledValues(t0);
    this.hum.gain.setTargetAtTime(0.8, t0, 0.3);
    this.hum.gain.setTargetAtTime(0, t0 + STONES_DROP - 0.6, 0.03);

    this.freight(t0);
    for (const [bar, bars, chord, level] of PADS) {
      const hard = bar >= 8;
      for (const note of chord.slice(1)) {
        // Two slightly different copies of each note: a wide, soft sound
        this.note(hz(note) * 0.997, t0 + bar * BAR, bars * BAR + (bar === 6 ? 0 : 0.35), 0.026 * level, 'triangle', hard ? 0.05 : 0.7);
        this.note(hz(note) * 1.003, t0 + bar * BAR, bars * BAR + (bar === 6 ? 0 : 0.35), hard ? 0.013 * level : 0.02 * level, hard ? 'sawtooth' : 'triangle', hard ? 0.05 : 0.7);
      }
    }
    for (const [at, note, level] of BELLS) this.bell(note, t0 + at, 0.055 * level);

    // The headlight: a pulse on every eighth, louder and higher as it comes
    for (let i = 0; i < 14; i++) {
      const at = t0 + 6 * BAR + i * BEAT / 2;
      this.note(hz(i % 8 === 6 ? 36 : 33), at, 0.22, 0.05 + 0.011 * i, 'triangle', 0.01);
      if (i % 2 === 0) this.tick(at, 0.02 + i * 0.004, 2600);
    }
    this.rise(t0 + 6.6 * BAR, 1.15 * BAR, 0.1);

    // Grinding: drums on the beat, an anvil on two and four, a running bass
    for (let bar = 8; bar < 12; bar++) {
      const chord = [AM, F, C, G][bar - 8];
      for (let k = 0; k < 8; k++) {
        const at = t0 + bar * BAR + k * BEAT / 2;
        this.note(hz(chord[0] + (k % 4 === 3 ? 12 : 0)), at, 0.26, 0.15, 'triangle', 0.008);
        if (k % 2 === 0) this.drum(at, k === 0 ? 0.34 : 0.26);
        if (k === 2 || k === 6) this.anvil(at, 0.05);
        this.tick(at, k % 2 ? 0.035 : 0.05, 5200);
        this.tick(at + BEAT / 4, 0.02, 6400);
      }
    }
    this.impact(t0 + STONES_DROP, 1);

    // Dawn: only a slow bass and a swell, up to the logo
    for (const [bar, note] of [[12, 29], [13, 31]]) this.note(hz(note), t0 + bar * BAR, BAR + 0.2, 0.15, 'triangle', 0.05);
    this.rise(t0 + 13 * BAR, BAR, 0.07);
    for (const [bar, beat, note, beats] of MELODY) this.sing(note, t0 + bar * BAR + beat * BEAT, beats * BEAT);

    // Home
    this.impact(t0 + LOGO_AT, 0.5);
    const ring = OPENING_SECONDS - LOGO_AT + 1.5;
    this.note(hz(24), t0 + LOGO_AT, ring, 0.14, 'sine', 0.05);
    for (const note of [48, 55, 60, 64, 67, 72]) {
      this.note(hz(note) * 0.997, t0 + LOGO_AT, ring, 0.03, 'triangle', 0.06);
      this.note(hz(note) * 1.003, t0 + LOGO_AT, ring, 0.012, 'sawtooth', 0.06);
    }
  }

  /** Fade out and cancel everything still to come */
  stop(seconds = 0.5): void {
    if (this.stopped) return;
    this.stopped = true;
    const t = this.ctx.currentTime;
    for (const g of [this.music.gain, this.effects.gain]) {
      g.cancelScheduledValues(t);
      g.setTargetAtTime(0, t, seconds / 3);
    }
    for (const s of this.playing) {
      try { s.stop(t + seconds + 0.3); } catch { /* already stopped */ }
    }
    setTimeout(() => { this.music.disconnect(); this.effects.disconnect(); }, (seconds + 0.5) * 1000);
  }

  // ---- The instruments ----

  private keep<T extends AudioScheduledSourceNode>(s: T): T { this.playing.push(s); return s; }

  /** One note that swells in over `attack` s and dies away after `dur` */
  private note(freq: number, start: number, dur: number, vol: number, type: OscillatorType, attack: number, out: AudioNode = this.warm): void {
    const o = this.keep(this.ctx.createOscillator());
    o.type = type;
    o.frequency.value = freq;
    const g = this.ctx.createGain();
    const swell = Math.min(attack, dur * 0.6);
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(vol, start + swell);
    g.gain.setTargetAtTime(0, start + Math.max(swell, dur * 0.6), dur * 0.16);
    o.connect(g).connect(out);
    o.start(start);
    o.stop(start + dur * 1.5 + 0.1);
  }

  /** The melody's voice: a soft horn, two octaves glued together */
  private sing(note: number, start: number, dur: number): void {
    this.note(hz(note), start, dur * 1.1, 0.05, 'triangle', 0.04);
    this.note(hz(note) * 1.004, start, dur * 1.1, 0.016, 'sawtooth', 0.05);
    this.note(hz(note - 12), start, dur * 1.1, 0.035, 'triangle', 0.05);
  }

  private bell(note: number, start: number, vol: number): void {
    for (const [ratio, level, ring] of [[1, 1, 2.4], [2, 0.25, 1.2], [3.01, 0.1, 0.6]]) {
      const o = this.keep(this.ctx.createOscillator());
      o.frequency.value = hz(note) * ratio;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(vol * level, start + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, start + ring);
      o.connect(g).connect(this.warm);
      o.start(start);
      o.stop(start + ring + 0.05);
    }
  }

  /** A deep drum: a tone that falls as it fades */
  private drum(start: number, vol: number, from = 120, to = 42, ring = 0.32): void {
    const o = this.keep(this.ctx.createOscillator());
    o.frequency.setValueAtTime(from, start);
    o.frequency.exponentialRampToValueAtTime(to, start + ring * 0.5);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + ring);
    o.connect(g).connect(this.music);
    o.start(start);
    o.stop(start + ring + 0.05);
  }

  /** Steel on steel: a few tones that don't fit together, as in a real anvil */
  private anvil(start: number, vol: number): void {
    for (const [f, level] of [[1187, 1], [1741, 0.7], [2633, 0.5], [3911, 0.25]]) {
      const o = this.keep(this.ctx.createOscillator());
      o.type = 'triangle';
      o.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol * level, start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
      o.connect(g).connect(this.music);
      o.start(start);
      o.stop(start + 0.3);
    }
  }

  /** A piece of white noise through a filter */
  private hiss(start: number, dur: number, type: BiquadFilterType, freq: number, q: number, out: AudioNode): { gain: AudioParam; freq: AudioParam } {
    const s = this.keep(this.ctx.createBufferSource());
    s.buffer = this.noise;
    s.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.value = 0;
    s.connect(f).connect(g).connect(out);
    s.start(start, Math.random() * 2);
    s.stop(start + dur + 0.05);
    return { gain: g.gain, freq: f.frequency };
  }

  private tick(start: number, vol: number, freq: number): void {
    const n = this.hiss(start, 0.06, 'bandpass', freq, 2, this.music);
    n.gain.setValueAtTime(vol, start);
    n.gain.exponentialRampToValueAtTime(0.0001, start + 0.05);
  }

  /** Air rushing up toward the next moment, then cut dead */
  private rise(start: number, dur: number, vol: number): void {
    const n = this.hiss(start, dur, 'bandpass', 300, 1.2, this.music);
    n.freq.setValueAtTime(300, start);
    n.freq.exponentialRampToValueAtTime(3600, start + dur);
    n.gain.setValueAtTime(0.0001, start);
    n.gain.exponentialRampToValueAtTime(vol, start + dur);
    n.gain.setValueAtTime(0, start + dur + 0.01);
  }

  /** The big one: a deep boom and a burst of air */
  private impact(start: number, size: number): void {
    this.drum(start, 0.6 * size, 95, 30, 1.6);
    const n = this.hiss(start, 1.4, 'lowpass', 2400, 0.5, this.music);
    n.freq.setValueAtTime(2400, start);
    n.freq.exponentialRampToValueAtTime(160, start + 1.2);
    n.gain.setValueAtTime(0.22 * size, start);
    n.gain.exponentialRampToValueAtTime(0.0001, start + 1.3);
  }

  /**
   * The freight in the first two shots: a rumble that swells as it arrives,
   * and the double knock of every truck over a rail joint by the camera.
   */
  private freight(t0: number): void {
    const CAMERA = 92; // (m along the line: see SHOTS)
    const arrives = (CAMERA - (freightAt(0) ?? 0) - 9) / OPENING_FREIGHT_SPEED;
    const END = 2 * BAR;
    const rumble = this.hiss(t0, END + 1.6, 'lowpass', 160, 0.6, this.effects);
    rumble.gain.setValueAtTime(0.05, t0);
    rumble.gain.exponentialRampToValueAtTime(1.5, t0 + arrives);
    rumble.gain.setValueAtTime(1.3, t0 + END - 0.4);
    rumble.gain.exponentialRampToValueAtTime(0.0001, t0 + END + 1.5);
    rumble.freq.setValueAtTime(120, t0);
    rumble.freq.exponentialRampToValueAtTime(420, t0 + arrives);
    rumble.freq.exponentialRampToValueAtTime(90, t0 + END + 1.5);
    const air = this.hiss(t0, END + 0.6, 'bandpass', 1500, 0.5, this.effects);
    air.gain.setValueAtTime(0.0001, t0);
    air.gain.exponentialRampToValueAtTime(0.3, t0 + arrives);
    air.gain.setValueAtTime(0.22, t0 + END - 0.3);
    air.gain.exponentialRampToValueAtTime(0.0001, t0 + END + 0.5);
    const every = 12 / OPENING_FREIGHT_SPEED; // one car length
    for (let at = arrives; at < END; at += every) {
      for (const [later, vol] of [[0, 0.5], [0.075, 0.34]]) {
        const k = this.hiss(t0 + at + later, 0.09, 'bandpass', 420, 1.4, this.effects);
        k.gain.setValueAtTime(vol, t0 + at + later);
        k.gain.exponentialRampToValueAtTime(0.0001, t0 + at + later + 0.08);
      }
    }
  }
}
