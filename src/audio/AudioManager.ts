/**
 * AudioManager - Procedural audio for the rail grinder using Web Audio API.
 *
 * Generates sounds without any audio files:
 * - Grinding drone (filtered noise that changes pitch with rail condition)
 * - Spark crackle (random short bursts)
 * - Completion ding (synthesized bell tone)
 * - Diesel rumble (low-frequency oscillator)
 * - Wind ambient (filtered noise)
 * - Route ambience: birds, crickets, surf, traffic, crossing bell (see Ambience.ts)
 * - UI sounds and the block chime (see UiSounds.ts), the ending theme (EndingTheme.ts)
 *
 * ─── How the sound is wired (the "mix") ──────────────────────────────────────
 *
 *   grind tone ┐
 *   grind grit ├─► grindSoft ─► grindLevel ─┐       (low-pass closes with pressure,
 *   grind sing ┘   (low-pass)    (×1.3)     │        so hard grinding never gets harsh)
 *                                           ▼
 *   diesel, wind, clicks, alarms, horn ─► sfxBus ──────────────────────┐
 *   fanfares, thunder, block chime…     (effects volume)  │            │
 *                                                         ▼            │
 *                                    reverbSend ─► convolver ─► reverbReturn
 *                                    (tunnel reverb: only connected     │
 *                                     while inside a tunnel/cutting)    │
 *                                                                       ▼
 *   Music (pad, pulse, arp, flow) ─► musicBus ─┐                     mixBus
 *   ending theme ──────────────────►───────────┤                        ▲
 *                                              ├─► bgDuck ─► bgFocus ───┤
 *   Ambience (wind, birds, rain) ─► ambBus ────┘   (dips    (dips while │
 *                                (muffled in tunnels) for    grinding)  │
 *                                                  horn/alarm/radio)    │
 *   UI sounds (hover, click…) ─► uiBus (effects volume, no duck/reverb) ┘
 *
 *   mixBus ─► glue compressor ─► trim ─► outGain ─► limiter ─► trim ─► speakers
 *             (gentle 2:1, evens       (master volume  (catches any peak
 *              out the loud bits)        & mute)         so it never clips)
 *
 * The "trim" gains cancel the boost ("make-up gain") browsers add after a
 * compressor, so quiet sounds stay exactly as loud as before (see mixMath.ts).
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { Ambience } from './Ambience';
import { Music } from './Music';
import { glide, forgetGlide } from './glide';
import { UiSounds } from './UiSounds';
import { EndingTheme, ENDING_THEME_SECONDS } from './EndingTheme';
import { OpeningTheme } from './OpeningTheme';
import { compressorTrim, makeTunnelImpulse } from './mixMath';
import { setActiveAudio, type UiSoundName, type UiSoundTarget } from './uiSound';
import type { Region } from '../types/rail';

// Mix settings (see the diagram above)
/** How loud the grinding is relative to the other effects: it's the star */
const GRIND_LEVEL = 1.3;
/** Music + ambience level while grinding (so the grind is the focus) */
const GRIND_FOCUS_BG = 0.7;
/** Glue compressor: gentle, only evens out stacked loud sounds */
const GLUE = { threshold: -18, knee: 6, ratio: 2, attack: 0.02, release: 0.3 };
/** Limiter: a hard ceiling just under full scale, so nothing ever clips */
const LIMIT = { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.1 };

export class AudioManager implements UiSoundTarget {
  private ctx: AudioContext | null = null;
  /** The effects bus: grinding, engine, alarms… (effects volume) */
  private sfxBus: GainNode | null = null;
  /** Sound captions: called with a short description when an important sound plays */
  onCue: ((text: string) => void) | null = null;
  /** The adaptive score (see Music.ts); null until the audio starts */
  music: Music | null = null;
  private musicVolume = 0.6;
  /** 0..1 how high the combo is: the grinding sound sings a little higher */
  comboLift = 0;

  // ---- Mix buses (see the diagram at the top) ----
  /** Everything meets here before the compressor */
  private mixBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  /** Ambience goes through this (muffled a bit inside tunnels) */
  private ambBus: GainNode | null = null;
  /** Music + ambience dip here when the horn, an alarm or the radio plays */
  private bgDuck: GainNode | null = null;
  /** Music + ambience dip here while grinding */
  private bgFocus: GainNode | null = null;
  /** Until when (audio clock) the current duck holds, and how deep it is */
  private duckUntil = 0;
  private duckDepth = 1;
  /** UI sounds bus (menus): not ducked, no tunnel reverb */
  private uiBus: GainNode | null = null;
  private ui: UiSounds | null = null;
  /** Grinding goes through a low-pass that softens it at high pressure */
  private grindSoft: BiquadFilterNode | null = null;
  private grindLevel: GainNode | null = null;
  /** Tunnel reverb (built on the first tunnel) */
  private reverbSend: GainNode | null = null;
  private reverbReturn: GainNode | null = null;
  private reverbConnected = false;
  /** Audio-clock time the echo amount was last above zero */
  private echoLastOn = 0;
  /** Flow layer wanted (remembered if flowOn() comes before the music exists) */
  private flowWanted = false;
  private ending: EndingTheme | null = null;

  constructor() {
    // Let plain DOM code play UI sounds through us: uiSound('click')
    setActiveAudio(this);
  }

  // Sound channels
  private grindNode: OscillatorNode | null = null;
  private grindGain: GainNode | null = null;
  private grindNoiseGain: GainNode | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;

  private dieselNode: OscillatorNode | null = null;
  private dieselGain: GainNode | null = null;

  private windGain: GainNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;

  private initialized = false;
  private noise: AudioBuffer | null = null;
  private _muted = false;

  // Route-specific background sound (birds, surf, traffic, crossing bell…)
  private ambience: Ambience | null = null;
  private region: Region = 'prairie';

  /**
   * Tunnel / cutting reverb: the effects ring off the walls, and the outside
   * world (birds, wind) gets muffled. Call every frame (cheap: it only sends
   * changes, and the reverb is unplugged entirely when you're in open air).
   * @param amount - 0 (open air) .. 1 (deep in a tunnel). A rock cutting
   *   could use ~0.3 for a lighter echo.
   */
  setEcho(amount: number): void {
    if (!this.ctx || !this.sfxBus || !this.mixBus || !this.ambBus) return;
    const now = this.ctx.currentTime;
    const a = Math.max(0, Math.min(1, amount));
    if (a >= 0.01) this.echoLastOn = now;
    if (!this.reverbSend) {
      if (a < 0.01) return;
      this.buildReverb();
    }
    // Plug in while there's echo; unplug ~2 s after leaving (the tail has
    // died by then) so the convolver costs nothing out in the open
    if (a >= 0.01 && !this.reverbConnected) {
      this.sfxBus.connect(this.reverbSend!);
      this.reverbConnected = true;
    } else if (a < 0.01 && this.reverbConnected && now - this.echoLastOn > 2) {
      this.sfxBus.disconnect(this.reverbSend!);
      this.reverbConnected = false;
    }
    glide(this.reverbReturn!.gain, a * 0.45, now, 0.2);
    glide(this.ambBus.gain, 1 - a * 0.6, now, 0.25);
  }

  /** Build the tunnel reverb: send → filters → convolver → return */
  private buildReverb(): void {
    if (!this.ctx || !this.mixBus) return;
    const ctx = this.ctx;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 1;
    // Don't feed the reverb the deep rumble or the hiss: it gets muddy/hissy
    const lowCut = ctx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.value = 120;
    const highCut = ctx.createBiquadFilter();
    highCut.type = 'lowpass';
    highCut.frequency.value = 3800;
    // The tunnel's "echo fingerprint": 1.6 s of fading, darkening noise
    // with a few slaps off the walls at the start (see mixMath.ts)
    const convolver = ctx.createConvolver();
    const [left, right] = makeTunnelImpulse(ctx.sampleRate, 1.6);
    const ir = ctx.createBuffer(2, left.length, ctx.sampleRate);
    ir.copyToChannel(left, 0);
    ir.copyToChannel(right, 1);
    convolver.buffer = ir; // (normalize is on: the browser evens out its loudness)
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0;
    this.reverbSend.connect(lowCut).connect(highCut).connect(convolver).connect(this.reverbReturn);
    this.reverbReturn.connect(this.mixBus);
  }

  /** Which route's background sounds to play (safe to call before init) */
  setRegion(region: Region): void {
    this.region = region;
    this.ambience?.setRegion(region);
  }

  /**
   * Call every frame during play.
   * @param darkness - 0 day .. 1 night; @param rain / @param snow - 0..1;
   * @param bell - 0..1 level-crossing bell loudness
   */
  updateAmbience(dt: number, darkness: number, rain: number, snow: number, bell: number): void {
    this.ambience?.update(dt, darkness, rain, snow, bell);
  }

  /**
   * Must be called from a user gesture (click/key) to unlock audio — or be
   * given a context that was created in one (opening the audio device takes
   * ~90 ms, so main.ts does that on the title click, hidden by the fade).
   */
  init(context?: AudioContext): void {
    if (this.initialized) {
      // Already built (and paused until now, see Game): just start playing
      void this.ctx?.resume();
      return;
    }

    try {
      this.ctx = context ?? new AudioContext();
      this.buildMix(this.ctx);
      this.applyVolumes();

      // One noise buffer shared by wind, grinding grit and the route ambience
      // (filling it is the slow part of starting the audio: once is enough)
      this.noise = this.createNoiseBuffer(3);
      this.setupDiesel();
      this.setupWind();
      this.setupClickVoice();
      // The grinding sound is built now, silent, rather than on the first grind
      this.ensureGrindNodes();
      this.ambience = new Ambience(this.ctx, this.ambBus!, this.noise);
      this.applyVolumes();
      this.ambience.setRegion(this.region);
      this.music = new Music(this.ctx, this.musicBus!, this.noise);
      this.music.setVolume(this.musicVolume);
      this.music.setFlow(this.flowWanted);
      this.ui = new UiSounds(this.ctx, this.uiBus!, this.sfxBus!, this.noise);
      this.initialized = true;
    } catch {
      // Web Audio not supported
    }
  }

  /** Build the buses, compressor and limiter (see the diagram at the top) */
  private buildMix(ctx: AudioContext): void {
    // The end of the chain first: mix → glue → trim → master → limiter → trim → speakers
    this.mixBus = ctx.createGain();
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = GLUE.threshold;
    glue.knee.value = GLUE.knee;
    glue.ratio.value = GLUE.ratio;
    glue.attack.value = GLUE.attack;
    glue.release.value = GLUE.release;
    const glueTrim = ctx.createGain();
    glueTrim.gain.value = compressorTrim(GLUE.threshold, GLUE.knee, GLUE.ratio); // ≈ 0.6
    this.outGain = ctx.createGain(); // master volume and mute
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMIT.threshold;
    limiter.knee.value = LIMIT.knee;
    limiter.ratio.value = LIMIT.ratio;
    limiter.attack.value = LIMIT.attack;
    limiter.release.value = LIMIT.release;
    const limitTrim = ctx.createGain();
    limitTrim.gain.value = compressorTrim(LIMIT.threshold, LIMIT.knee, LIMIT.ratio); // ≈ 0.82
    this.mixBus.connect(glue).connect(glueTrim).connect(this.outGain)
      .connect(limiter).connect(limitTrim).connect(ctx.destination);

    // Effects
    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(this.mixBus);
    // Background (music + ambience) → duck → focus → mix
    this.bgDuck = ctx.createGain();
    this.bgFocus = ctx.createGain();
    this.bgDuck.connect(this.bgFocus).connect(this.mixBus);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.bgDuck);
    this.ambBus = ctx.createGain();
    this.ambBus.connect(this.bgDuck);
    // UI
    this.uiBus = ctx.createGain();
    this.uiBus.connect(this.mixBus);
  }

  get muted(): boolean { return this._muted; }
  set muted(v: boolean) {
    this._muted = v;
    this.applyVolumes();
  }

  /** Volumes 0..1 from the settings menu */
  setVolumes(master: number, effects: number, ambience: number, music = this.musicVolume): void {
    this.musicVolume = music;
    this.music?.setVolume(music);
    this.volumes = { master, effects, ambience };
    this.applyVolumes();
  }
  private volumes = { master: 0.8, effects: 1, ambience: 1 };
  private outGain: GainNode | null = null;

  private applyVolumes(): void {
    if (!this.outGain || !this.sfxBus) return;
    this.outGain.gain.value = this._muted ? 0 : this.volumes.master;
    this.sfxBus.gain.value = 0.375 * this.volumes.effects; // 0.3 at the old default (0.8 master)
    if (this.uiBus) this.uiBus.gain.value = 0.375 * this.volumes.effects; // UI sounds follow "effects"
    this.ambience?.setLevel(0.375 * this.volumes.ambience); // 0.3 overall at the defaults, as before
  }

  // "Sweet spot" layer: a clean metallic singing tone when the stone is on a defect
  private singNode: OscillatorNode | null = null;
  private singGain: GainNode | null = null;
  private grindNoiseFilter: BiquadFilterNode | null = null;

  /**
   * Start or update the grinding sound — it tells you how well you're aiming:
   *   - on a defect: a bright "singing" tone rises with how much metal is coming off
   *   - over-grinding: harsh, low scrape (noise opens up, tone drops and wobbles)
   *   - grinding rail that's already good: dull, quiet rumble
   * @param grindIntensity 0-1 (pressure)
   * @param onDefect 0-1, how much excess metal is under the stones
   * @param overgrinding true if a stone is cutting below the target line
   */
  startGrinding(grindIntensity: number, onDefect: number = 0, overgrinding: boolean = false): void {
    if (!this.ctx || !this.sfxBus) return;
    this.ensureGrindNodes();
    this.grindingSilent = false;

    const now = this.ctx.currentTime;
    // ROUGH → SMOOTH (#42): accuracyLift is 0 on rusty, humped rail and 1 as
    // the section nears its target. The difference should be obvious by ear:
    //   rough  - harsh: louder grit, a deep 17 Hz shudder, a lower, buzzier tone
    //   smooth - clean: the grit fades, the shudder stops, the steel "sings"
    const rough = 1 - this.accuracyLift;
    const smooth = this.accuracyLift * this.accuracyLift; // comes in near the end
    // (glide: smooth, and only sent when the value moves — see glide.ts)
    // Base metallic tone: pitch climbs when you're on a defect (and as the rail
    // comes good), drops when over-grinding
    const basePitch = overgrinding ? 85 + Math.random() * 25 : 100 + onDefect * 140 + grindIntensity * 30 + smooth * 40;
    glide(this.grindNode!.frequency, basePitch, now);
    glide(this.grindGain!.gain, grindIntensity * (overgrinding ? 0.2 : (0.1 + onDefect * 0.08) * (0.75 + rough * 0.45)), now);

    // Grit: loud and wide when over-grinding or on rough rail, quiet on good rail
    glide(this.grindNoiseFilter!.frequency, overgrinding ? 900 : 3000 - onDefect * 800 - rough * 700, now);
    glide(this.grindNoiseGain!.gain, grindIntensity * (overgrinding ? 0.2 : (0.05 + onDefect * 0.05) * (0.45 + rough * 1.1)), now);

    // Sweet-spot sing: when taking metal off a defect, and more and more as
    // the profile comes good (a clean cut ringing in the steel)
    const sing = overgrinding ? 0 : Math.min(1, onDefect + smooth * 0.6);
    // ...and the closer the section is to perfect, the higher it sings
    glide(this.singNode!.frequency, 620 + sing * 260 + this.accuracyLift * 220 + this.comboLift * 160, now);
    glide(this.singGain!.gain, sing * grindIntensity * (0.07 + smooth * 0.03), now);
    // Rough rail shudders hard; a finished profile runs smooth
    if (this.chatterDepth) glide(this.chatterDepth.gain, grindIntensity * 0.11 * rough * rough, now);

    // Mix: soften the top end as the pressure rises (7 kHz light → 3.2 kHz
    // full), so heavy grinding sounds weighty rather than harsh, and a bit
    // more again on smooth rail (rounder, calmer)…
    const p = Math.max(0, Math.min(1, grindIntensity));
    glide(this.grindSoft!.frequency, 7000 - p * 3800 - smooth * 900, now, 0.08);
    // …and dip the music and ambience so the grind is the focus
    if (this.bgFocus) glide(this.bgFocus.gain, p > 0.02 ? GRIND_FOCUS_BG : 1, now, 0.25);
  }

  /** Build the grinding sound graph the first time it's needed */
  private ensureGrindNodes(): void {
    if (this.grindNode || !this.ctx || !this.sfxBus) return;

    {
      // All three grinding layers meet in a soft low-pass (it closes as the
      // pressure rises, see startGrinding) and then a level boost: the grind
      // is the sound you're listening to, so it sits on top of the mix
      this.grindSoft = this.ctx.createBiquadFilter();
      this.grindSoft.type = 'lowpass';
      this.grindSoft.frequency.value = 7000;
      this.grindSoft.Q.value = 0.5; // no resonant peak: just rounds off the top
      this.grindLevel = this.ctx.createGain();
      this.grindLevel.gain.value = GRIND_LEVEL;
      this.grindSoft.connect(this.grindLevel).connect(this.sfxBus);

      // Grinding tone (sawtooth oscillator + noise for texture)
      this.grindNode = this.ctx.createOscillator();
      this.grindNode.type = 'sawtooth';
      this.grindNode.frequency.value = 180;

      this.grindGain = this.ctx.createGain();
      this.grindGain.gain.value = 0;

      // Filter for metallic quality
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 2000;
      filter.Q.value = 2;

      this.grindNode.connect(filter);
      filter.connect(this.grindGain);
      this.grindGain.connect(this.grindSoft);
      this.grindNode.start();
      // Chatter: a fast wobble on the grind volume, deeper on rough rail
      const chatter = this.ctx.createOscillator();
      chatter.type = 'square';
      chatter.frequency.value = 17;
      this.chatterDepth = this.ctx.createGain();
      this.chatterDepth.gain.value = 0;
      chatter.connect(this.chatterDepth);
      this.chatterDepth.connect(this.grindGain.gain);
      chatter.start();

      // Noise layer for gritty texture
      this.grindNoiseGain = this.ctx.createGain();
      this.grindNoiseGain.gain.value = 0;
      const noiseFilter = this.ctx.createBiquadFilter();
      noiseFilter.type = 'highpass';
      noiseFilter.frequency.value = 3000;

      this.noiseSource = this.ctx.createBufferSource();
      this.noiseSource.buffer = this.noise ?? this.createNoiseBuffer(3);
      this.noiseSource.loop = true;
      this.noiseSource.connect(noiseFilter);
      noiseFilter.connect(this.grindNoiseGain);
      this.grindNoiseGain.connect(this.grindSoft);
      this.noiseSource.start();
      this.grindNoiseFilter = noiseFilter;

      // Sweet-spot "sing": a triangle wave with gentle vibrato through a
      // resonant bandpass — sounds like a clean cut ringing in the steel
      this.singNode = this.ctx.createOscillator();
      this.singNode.type = 'triangle';
      this.singNode.frequency.value = 620;
      const vibrato = this.ctx.createOscillator();
      vibrato.frequency.value = 6;
      const vibratoDepth = this.ctx.createGain();
      vibratoDepth.gain.value = 9; // ±9 Hz wobble
      vibrato.connect(vibratoDepth);
      vibratoDepth.connect(this.singNode.frequency);
      const ring = this.ctx.createBiquadFilter();
      ring.type = 'bandpass';
      ring.frequency.value = 760;
      ring.Q.value = 6;
      this.singGain = this.ctx.createGain();
      this.singGain.gain.value = 0;
      this.singNode.connect(ring);
      ring.connect(this.singGain);
      this.singGain.connect(this.grindSoft);
      this.singNode.start();
      vibrato.start();
    }
  }

  /** 0..1 how accurate the section being ground is (raises the "sing" pitch) */
  accuracyLift = 0;
  /** Chatter: rough rail makes the grind sound shudder; it smooths out as the profile improves */
  private chatterDepth: GainNode | null = null;

  /** The stones hit the rail: a heavy clunk and a short scrape */
  playStoneDrop(): void {
    if (!this.ctx || !this.sfxBus || !this.noise) return;
    const t = this.ctx.currentTime;
    this.note(70, t, 0.25, 0.22, 'sine');
    this.note(140, t, 0.12, 0.08, 'square');
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1800;
    band.Q.value = 1.5;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.25, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    src.connect(band).connect(gain).connect(this.sfxBus);
    src.start(t, Math.random());
    src.stop(t + 0.32);
  }

  /** True once stopGrinding() has faded the grinding sound out (it's called every frame while not grinding) */
  private grindingSilent = true;

  /** Stop the grinding sound */
  stopGrinding(): void {
    if (!this.ctx || !this.grindGain) return;
    if (this.grindingSilent) return; // already faded out: nothing to schedule
    this.grindingSilent = true;
    const now = this.ctx.currentTime;
    for (const g of [this.grindGain, this.grindNoiseGain, this.singGain]) {
      if (!g) continue;
      g.gain.cancelScheduledValues(now);
      g.gain.setTargetAtTime(0, now, 0.05); // ~0.15 s fade, as before
      forgetGlide(g.gain); // so the next startGrinding() fades back in
    }
    // Music and ambience come back up
    if (this.bgFocus) {
      this.bgFocus.gain.cancelScheduledValues(now);
      this.bgFocus.gain.setTargetAtTime(1, now, 0.5);
      forgetGlide(this.bgFocus.gain);
    }
  }

  /** Play a completion ding (synthesized bell) */
  playDing(): void {
    this.onCue?.('[radio chime]');
    if (!this.ctx || !this.sfxBus) return;
    this.duck(0.8, 0.7);

    const now = this.ctx.currentTime;

    // Bell tone: two detuned sine waves
    for (const freq of [880, 1320]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);

      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.8);
    }
  }

  /** Play a short positive jingle for completing a segment */
  playSegmentComplete(): void {
    if (!this.ctx || !this.sfxBus) return;

    const now = this.ctx.currentTime;
    const notes = [523, 659, 784]; // C5, E5, G5 - major chord arpeggio

    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;

      const gain = this.ctx!.createGain();
      const start = now + i * 0.08;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.15, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.4);

      osc.connect(gain);
      gain.connect(this.sfxBus!);
      osc.start(start);
      osc.stop(start + 0.4);
    });
  }

  /**
   * Play a two-blast locomotive air horn (revenue train approaching).
   * Real US horns are a chord of several reed tones — we layer three
   * sawtooth oscillators through a lowpass filter for a brassy sound.
   * Deliberately different from the over-grind buzzer so the two warnings
   * can't be confused.
   */
  /** A crowd cheering (filtered noise swells with a few whoops) */
  playCheer(): void {
    this.onCue?.('[crowd cheering]');
    if (!this.ctx || !this.sfxBus || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 0.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.22, t + 0.4);
    g.gain.linearRampToValueAtTime(0.16, t + 1.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    src.connect(f); f.connect(g); g.connect(this.sfxBus);
    src.start(t, 0, 3.3);
    for (let i = 0; i < 4; i++) {
      const s = t + 0.3 + i * 0.45 + Math.random() * 0.2;
      const base = 500 + Math.random() * 300;
      const o = this.ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(base, s);
      o.frequency.exponentialRampToValueAtTime(base * 1.8, s + 0.25);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0, s);
      og.gain.linearRampToValueAtTime(0.05, s + 0.05);
      og.gain.exponentialRampToValueAtTime(0.0001, s + 0.35);
      o.connect(og); og.connect(this.sfxBus);
      o.start(s); o.stop(s + 0.4);
    }
  }

  playTrainHorn(): void {
    this.onCue?.('[horn]');
    if (!this.ctx || !this.sfxBus) return;
    this.duck(2.0, 0.5); // both blasts
    const now = this.ctx.currentTime;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1400;
    filter.connect(this.sfxBus);

    // Two blasts: long, short
    const blasts = [{ start: 0, length: 1.1 }, { start: 1.35, length: 0.6 }];
    for (const blast of blasts) {
      const t0 = now + blast.start;
      const t1 = t0 + blast.length;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.09, t0 + 0.06);   // quick swell
      gain.gain.setValueAtTime(0.09, t1 - 0.1);
      gain.gain.linearRampToValueAtTime(0, t1);             // quick release
      gain.connect(filter);

      for (const freq of [277, 349, 415]) { // C#4, F4, G#4 — classic horn chord
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq * 0.97, t0);       // slight pitch rise as air builds
        osc.frequency.linearRampToValueAtTime(freq, t0 + 0.12);
        osc.connect(gain);
        osc.start(t0);
        osc.stop(t1 + 0.05);
      }
    }
  }

  // ---- Skill feedback (sweet spot, combo, fanfares) ----

  /** One short synthesized note (a few nodes that stop themselves) */
  private note(freq: number, start: number, dur: number, vol: number, type: OscillatorType = 'sine'): void {
    if (!this.ctx || !this.sfxBus) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(vol, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain).connect(this.sfxBus);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  /** Bright "tink": the stone is aimed right at the worst spot */
  playSweetSpot(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.note(1568, t, 0.22, 0.07);          // G6
    this.note(2349, t + 0.04, 0.18, 0.04);   // D7
  }

  /** Harsh metal screech: a stone cut below the target line */
  playScreech(): void {
    this.onCue?.('[stones screech]');
    if (!this.ctx || !this.sfxBus || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 9;
    band.frequency.setValueAtTime(3200, t);
    band.frequency.exponentialRampToValueAtTime(1100, t + 0.35);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.35, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    src.connect(band).connect(gain).connect(this.sfxBus);
    src.start(t, Math.random() * 2);
    src.stop(t + 0.45);
  }

  /**
   * Thunder: a low rumble that swells and rolls away.
   * @param delay - seconds after the flash (sound is slower than light)
   * @param loud - 0..1, nearer strikes are louder and sharper
   */
  playThunder(delay: number, loud: number): void {
    this.onCue?.('[thunder]');
    if (!this.ctx || !this.sfxBus || !this.noise) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const low = this.ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.setValueAtTime(300 + loud * 500, t);
    low.frequency.exponentialRampToValueAtTime(90, t + 3);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.25 + loud * 0.45, t + 0.08 + (1 - loud) * 0.4);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
    src.connect(low).connect(gain).connect(this.sfxBus);
    src.start(t, Math.random() * 2);
    src.stop(t + 3.6);
  }

  /** Two falling tones: the combo was lost */
  playComboBreak(): void {
    this.onCue?.('[combo lost]');
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.note(587, t, 0.16, 0.08, 'triangle');
    this.note(392, t + 0.12, 0.3, 0.08, 'triangle');
  }

  /**
   * Section finished, scaled to how well:
   *   1 star  - a ding
   *   2 stars - the major arpeggio
   *   3 stars - arpeggio + a sparkling octave on top (pitch rises with the combo)
   *   perfect - all that + a bright held chord
   */
  playSectionFanfare(stars: number, perfect: boolean, combo: number): void {
    if (!this.ctx) return;
    if (stars <= 1 && !perfect) { this.playDing(); return; }
    this.playSegmentComplete();
    const t = this.ctx.currentTime + 0.24;
    if (stars >= 3 || perfect) {
      const lift = Math.pow(2, Math.min(6, Math.max(0, combo - 1)) / 12); // up a semitone per combo step
      this.note(1047 * lift, t, 0.3, 0.07);
      this.note(1319 * lift, t + 0.06, 0.3, 0.06);
      this.note(1568 * lift, t + 0.12, 0.45, 0.06);
    }
    if (perfect) {
      for (const f of [523, 659, 784, 1047]) this.note(f, t + 0.25, 0.9, 0.05, 'triangle');
    }
  }

  /** Play harsh buzzer for over-grinding */
  playOvergrindAlarm(): void {
    this.onCue?.('[alarm]');
    if (!this.ctx || !this.sfxBus) return;
    this.duck(0.5, 0.6);
    const now = this.ctx.currentTime;

    for (let pulse = 0; pulse < 2; pulse++) {
      const t = now + pulse * 0.15;
      const osc = this.ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = 220;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.12, t + 0.01);
      gain.gain.linearRampToValueAtTime(0, t + 0.1);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.12);
    }
  }

  private clickTimer = 0;
  private clickInterval = 1;

  /**
   * Call each frame with speed and rail condition to generate wheel clicks.
   * condition: 0 = damaged (rough), 1 = perfect (smooth)
   */
  updateWheelSound(speed: number, dt: number, condition: number = 0): void {
    if (!this.ctx || Math.abs(speed) < 0.3) return;
    this.clickInterval = Math.max(0.15, 1.5 / Math.abs(speed));
    this.clickTimer += dt;
    if (this.clickTimer >= this.clickInterval) {
      this.clickTimer -= this.clickInterval;
      this.playClickWithCondition(condition);
    }
  }

  // Wheel clicks: one permanent voice (oscillator → filter → gain) that is
  // re-triggered for each click, instead of three new audio nodes per click
  private clickOsc: OscillatorNode | null = null;
  private clickFilter: BiquadFilterNode | null = null;
  private clickGain: GainNode | null = null;

  private setupClickVoice(): void {
    if (!this.ctx || !this.sfxBus) return;
    this.clickOsc = this.ctx.createOscillator();
    this.clickFilter = this.ctx.createBiquadFilter();
    this.clickFilter.type = 'lowpass';
    this.clickGain = this.ctx.createGain();
    this.clickGain.gain.value = 0;
    this.clickOsc.connect(this.clickFilter).connect(this.clickGain).connect(this.sfxBus);
    this.clickOsc.start();
  }

  /** Play click that varies with rail condition — rough on damaged, smooth on good */
  private playClickWithCondition(condition: number): void {
    if (!this.ctx || !this.clickOsc || !this.clickGain || !this.clickFilter) return;
    const now = this.ctx.currentTime;
    // Damaged rail: lower pitch, louder, longer. Good rail: higher pitch, softer, shorter.
    this.clickOsc.type = condition > 0.7 ? 'sine' : 'triangle';
    this.clickOsc.frequency.setValueAtTime(60 + condition * 60 + Math.random() * (30 - condition * 20), now);
    this.clickFilter.frequency.setValueAtTime(150 + condition * 200, now); // brighter on good rail
    const volume = 0.08 - condition * 0.05; // louder on damaged rail
    const decay = 0.1 - condition * 0.05; // longer on damaged rail
    const g = this.clickGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(volume, now);
    g.exponentialRampToValueAtTime(0.001, now + Math.min(0.12, 0.05 + decay));
    g.setValueAtTime(0, now + 0.12); // the old click's oscillator stopped at 0.12 s
  }

  /** Update diesel rumble based on speed */
  /**
   * @param speed - m/s
   * @param load - 0..1 how hard the engine works (stone pressure while grinding)
   */
  setDieselSpeed(speed: number, load = 0): void {
    if (!this.dieselNode || !this.dieselGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Idle at low frequency, rising with speed; labouring (deeper and louder) under load
    glide(this.dieselNode.frequency, 25 + Math.abs(speed) * 5 + load * 9, now, 0.04);
    glide(this.dieselGain.gain, 0.03 + Math.abs(speed) * 0.01 + load * 0.035, now, 0.04);
  }

  private setupDiesel(): void {
    if (!this.ctx || !this.sfxBus) return;

    this.dieselNode = this.ctx.createOscillator();
    this.dieselNode.type = 'sawtooth';
    this.dieselNode.frequency.value = 28;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 80;

    this.dieselGain = this.ctx.createGain();
    this.dieselGain.gain.value = 0.02;

    this.dieselNode.connect(filter);
    filter.connect(this.dieselGain);
    this.dieselGain.connect(this.sfxBus);
    this.dieselNode.start();
  }

  private setupWind(): void {
    if (!this.ctx || !this.sfxBus) return;

    this.windSource = this.ctx.createBufferSource();
    this.windSource.buffer = this.noise ?? this.createNoiseBuffer(3);
    this.windSource.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 400;
    filter.Q.value = 0.5;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.02;

    this.windSource.connect(filter);
    filter.connect(this.windGain);
    this.windGain.connect(this.sfxBus);
    this.windSource.start();
  }

  private createNoiseBuffer(duration: number): AudioBuffer {
    const sampleRate = this.ctx!.sampleRate;
    const length = sampleRate * duration;
    const buffer = this.ctx!.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  // ---- Ducking: music and ambience politely step aside ----

  /**
   * Dip the music and ambience for a while so an important sound (horn,
   * alarm, radio message) is clearly heard, then bring them back smoothly.
   * Overlapping calls combine: the deepest dip and the latest end win.
   * The horn, the over-grind alarm and the radio chime already call this.
   * @param seconds - how long to stay dipped
   * @param depth - level while dipped: 1 = no change, 0.5 = half, 0 = silent
   */
  duck(seconds: number, depth = 0.5): void {
    if (!this.ctx || !this.bgDuck) return;
    const now = this.ctx.currentTime;
    const g = this.bgDuck.gain;
    // Still inside an earlier duck? Keep whichever is deeper
    const level = now < this.duckUntil ? Math.min(this.duckDepth, depth) : depth;
    this.duckDepth = level;
    this.duckUntil = Math.max(this.duckUntil, now + seconds);
    g.cancelScheduledValues(now);
    g.setTargetAtTime(level, now, 0.06);              // down in ~0.2 s
    g.setTargetAtTime(1, this.duckUntil, 0.45);       // back up over ~1.5 s
  }

  /**
   * A radio message is coming in: a soft two-note "squelch" blip, and the
   * music and ambience dip while it is on screen.
   * @param seconds - how long the message shows (the dip lasts that long)
   */
  playRadio(seconds = 3): void {
    this.onCue?.('[radio]');
    if (!this.ctx || !this.sfxBus) return;
    this.duck(seconds, 0.65);
    const t = this.ctx.currentTime;
    this.note(1175, t, 0.06, 0.035, 'square');       // D6 "click-in"
    this.note(1568, t + 0.07, 0.09, 0.03, 'sine');   // G6
  }

  // ---- UI sound family (see UiSounds.ts). All safe to call any time: ----
  // ---- they do nothing until the sound has been unlocked by a click. ----

  /** True if sounds can play right now (scheduling while paused would make them pile up) */
  private get live(): boolean {
    return !!this.ctx && this.ctx.state === 'running' && !!this.ui;
  }

  /** Play a UI sound by name (what uiSound() in uiSound.ts calls) */
  playUi(name: UiSoundName, arg?: number): void {
    if (this.live) this.ui!.play(name, arg);
  }
  /** Mouse/focus moves onto a button or list item (rate-limited, so sweeping is fine) */
  uiHover(): void { this.playUi('hover'); }
  /** A button is pressed */
  uiClick(): void { this.playUi('click'); }
  /** Switching tabs / pages in a menu */
  uiTab(): void { this.playUi('tab'); }
  /** Something bought or unlocked in the shop */
  uiPurchase(): void { this.playUi('purchase'); }
  /** A star appears on the results screen. @param index - 0, 1, 2 (later stars ring higher) */
  uiStar(index = 0): void { this.playUi('star', index); }
  /** The player's rank / level went up */
  uiRankUp(): void { this.playUi('rankUp'); }
  /** Not allowed: can't afford it, locked, invalid choice (soft, never a buzzer) */
  uiError(): void { this.playUi('error'); }

  /**
   * A 5 m rail block reached its target: a soft bell. Pass how many blocks
   * in a row so far (0 for the first); the pitch climbs a pentatonic scale
   * with each step, topping out after 10. Reset your counter to 0 on a miss.
   */
  blockChime(step: number): void {
    if (this.live) this.ui!.blockChime(step);
  }

  // ---- Music extras ----

  /** "In the groove": fade in the flow layer of the music (call once when the flow state starts) */
  flowOn(): void {
    this.flowWanted = true;
    this.music?.setFlow(true);
  }

  /** The groove was broken (or the run ended): the flow layer drops out quickly */
  flowOff(): void {
    this.flowWanted = false;
    this.music?.setFlow(false);
  }

  /**
   * Play the short warm ending / credits cue (~14 s, see EndingTheme.ts).
   * Quiets the game music while it plays. Uses the music volume setting.
   * Calling it again restarts it.
   * @returns how long the cue lasts in seconds (0 if the sound isn't ready)
   */
  playEndingTheme(): number {
    if (!this.live || !this.musicBus) return 0;
    this.stopEndingTheme();
    this.flowOff();
    this.music?.setIntensity(0);
    this.ending = new EndingTheme(this.ctx!, this.musicBus, this.musicVolume * 0.9);
    return ENDING_THEME_SECONDS;
  }

  /** Fade out the ending cue (e.g. the player skipped the credits) */
  stopEndingTheme(): void {
    this.ending?.stop();
    this.ending = null;
  }

  // ---- The opening film (session/OpeningCinematic.ts, OpeningTheme.ts) ----

  private opening: OpeningTheme | null = null;

  /** Start the opening's low hum: it lasts until beginOpeningTheme() */
  playOpeningTheme(): void {
    if (!this.ctx || !this.musicBus || !this.sfxBus || !this.noise) return;
    this.stopOpeningTheme();
    this.music?.setIntensity(0);
    this.opening = new OpeningTheme(this.ctx, this.musicBus, this.sfxBus, this.musicVolume, this.noise);
  }

  /** The film starts now: play the score */
  beginOpeningTheme(): void { this.opening?.begin(); }

  /** Seconds into the film by the sound's own clock (null: no sound to follow) */
  get openingTime(): number | null {
    return this.ctx?.state === 'running' ? this.opening?.time ?? null : null;
  }

  stopOpeningTheme(seconds?: number): void {
    this.opening?.stop(seconds);
    this.opening = null;
  }

  /** Hold every sound exactly where it is (true), or carry on (false) */
  wait(on: boolean): void {
    void (on ? this.ctx?.suspend() : this.ctx?.resume());
  }

  dispose(): void {
    setActiveAudio(null);
    this.grindNode?.stop();
    this.singNode?.stop();
    this.dieselNode?.stop();
    this.noiseSource?.stop();
    this.windSource?.stop();
    this.clickOsc?.stop();
    this.ctx?.close();
  }
}
