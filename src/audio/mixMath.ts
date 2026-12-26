/**
 * mixMath - Small pure helpers for the audio mix (no Web Audio needed, so
 * they can be unit tested; see mixMath.test.ts).
 *
 *   chimeFrequency()      pitch of the "rail block on target" chime for a step
 *   compressorTrim()      volume to put after a compressor to undo its
 *                         built-in "make-up gain" (so it doesn't get louder)
 *   makeTunnelImpulse()   the echo "fingerprint" of a tunnel, for a ConvolverNode
 */

/**
 * The chime scale: C major pentatonic (C D E G A), as semitones above C.
 * Pentatonic notes never clash with each other, and they fit every chord the
 * music plays (Am, F, C, G), so a chime always sounds "right".
 */
const PENTATONIC = [0, 2, 4, 7, 9];
/** C5: the first chime of a chain */
const CHIME_BASE_HZ = 523.25;
/** Highest step: after this the chime stays on its top note (A6, 1760 Hz) */
export const CHIME_MAX_STEP = 9;

/**
 * Frequency (Hz) of the block chime for a step in a chain of good blocks.
 * Step 0 is C5; each step climbs one note of the pentatonic scale, so step 5
 * is C6 (an octave up). Steps past CHIME_MAX_STEP stay on the top note so it
 * never gets shrill. Negative / fractional steps are clamped / floored.
 */
export function chimeFrequency(step: number): number {
  const s = Math.max(0, Math.min(CHIME_MAX_STEP, Math.floor(step) || 0));
  const octave = Math.floor(s / PENTATONIC.length);
  const semitones = octave * 12 + PENTATONIC[s % PENTATONIC.length];
  return CHIME_BASE_HZ * Math.pow(2, semitones / 12);
}

/**
 * A browser DynamicsCompressorNode secretly turns the result UP afterwards
 * ("make-up gain") so compressed sound isn't quieter. We only want it to
 * catch loud peaks, not to make the whole game louder, so we put a gain of
 * compressorTrim(...) right after it to cancel that boost.
 *
 * How the browser works it out (Chromium/WebKit/Firefox share the code): it
 * asks "what would a full-scale (0 dB) signal come out at?" and boosts by
 * 0.6 × that loss. Below the threshold the sound is unchanged; the knee is a
 * gentle bend (average slope halfway between 1 and 1/ratio) just above it.
 *
 * @param thresholdDb - e.g. -18 (negative, in decibels)
 * @param kneeDb - e.g. 6
 * @param ratio - e.g. 2 (2:1)
 * @returns linear gain (0..1) to multiply by after the compressor
 */
export function compressorTrim(thresholdDb: number, kneeDb: number, ratio: number): number {
  const t = Math.min(0, thresholdDb);
  const k = Math.max(0, Math.min(kneeDb, -t));
  // Output level (dB) of a 0 dB input: flat up to the threshold, the knee's
  // average slope across the knee, then 1/ratio slope up to 0 dB
  const outAtFullScale = t + k * (1 + 1 / ratio) / 2 + (-t - k) / ratio;
  const makeupDb = -0.6 * outAtFullScale;
  return Math.pow(10, -makeupDb / 20);
}

/**
 * Build a stereo impulse response that sounds like a stone/concrete tunnel:
 *   - a few distinct early slaps off the walls (the "tunnel" character)
 *   - then a hissy tail that dies away, getting darker as it fades (the
 *     rough walls swallow the high notes first)
 *
 * @param sampleRate - the AudioContext's sample rate
 * @param seconds - how long the tail rings (to about -60 dB)
 * @param rand - random number source (pass a seeded one in tests)
 * @returns [left, right] sample arrays, ready for AudioBuffer.copyToChannel
 */
export function makeTunnelImpulse(
  sampleRate: number,
  seconds: number,
  rand: () => number = Math.random,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const length = Math.max(1, Math.floor(sampleRate * seconds));
  const channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [
    new Float32Array(length),
    new Float32Array(length),
  ];
  // Early reflections: [time (s), loudness] — a little different in each ear
  const slaps: Array<[number, number]> = [[0.011, 0.7], [0.023, 0.5], [0.041, 0.38], [0.067, 0.28], [0.118, 0.2]];
  channels.forEach((data, ch) => {
    let smooth = 0; // a one-pole low-pass that closes as the tail fades
    for (let i = 0; i < length; i++) {
      const p = i / length;                       // 0..1 through the tail
      const env = Math.exp(-6.9 * p);             // -60 dB by the end
      const brightness = 0.85 - 0.7 * p;          // 0.85 (bright) → 0.15 (dull)
      smooth += brightness * ((rand() * 2 - 1) - smooth);
      data[i] = smooth * env * 0.5;
    }
    for (const [time, level] of slaps) {
      const i = Math.floor((time + ch * 0.0017) * sampleRate); // right ear ~1.7 ms later
      if (i < length) data[i] += level * (ch === 0 ? 1 : 0.85);
    }
  });
  return channels;
}
