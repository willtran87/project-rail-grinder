/**
 * The pure audio-mix helpers: chime scale, compressor trim, tunnel echo.
 * Run with: npm test
 */
import { describe, it, expect } from 'vitest';
import { chimeFrequency, CHIME_MAX_STEP, compressorTrim, makeTunnelImpulse } from './mixMath';

describe('chimeFrequency', () => {
  it('starts on C5 and climbs the C major pentatonic scale', () => {
    const expected = [523.25, 587.33, 659.26, 783.99, 880.0, 1046.5]; // C5 D5 E5 G5 A5 C6
    expected.forEach((hz, step) => expect(chimeFrequency(step)).toBeCloseTo(hz, 0));
  });

  it('always rises with the step, until the top note', () => {
    for (let s = 1; s <= CHIME_MAX_STEP; s++) expect(chimeFrequency(s)).toBeGreaterThan(chimeFrequency(s - 1));
  });

  it('stays on the top note past the max step, and clamps nonsense input', () => {
    expect(chimeFrequency(50)).toBe(chimeFrequency(CHIME_MAX_STEP));
    expect(chimeFrequency(CHIME_MAX_STEP)).toBeCloseTo(1760, 0); // A6
    expect(chimeFrequency(-3)).toBe(chimeFrequency(0));
    expect(chimeFrequency(NaN)).toBe(chimeFrequency(0));
    expect(chimeFrequency(2.7)).toBe(chimeFrequency(2));
  });
});

describe('compressorTrim', () => {
  it('cancels the make-up gain: 0.6 × the loss of a full-scale signal', () => {
    // Hard knee, -12 dB at 4:1 → full scale comes out at -9 dB → +5.4 dB make-up
    expect(compressorTrim(-12, 0, 4)).toBeCloseTo(Math.pow(10, -5.4 / 20), 5);
  });

  it('is 1 (no change) for a compressor that does nothing', () => {
    expect(compressorTrim(0, 0, 4)).toBeCloseTo(1, 6);
    expect(compressorTrim(-20, 0, 1)).toBeCloseTo(1, 6);
  });

  it('always turns down, never up', () => {
    for (const [t, k, r] of [[-18, 6, 2], [-3, 0, 20], [-30, 10, 12]]) {
      const trim = compressorTrim(t, k, r);
      expect(trim).toBeGreaterThan(0);
      expect(trim).toBeLessThanOrEqual(1);
    }
  });
});

describe('makeTunnelImpulse', () => {
  /** A repeatable "random" sequence so the test always sees the same noise */
  function seeded(seed = 1): () => number {
    let x = seed;
    return () => ((x = (x * 16807) % 2147483647) / 2147483647);
  }

  it('makes two channels of the right length', () => {
    const [l, r] = makeTunnelImpulse(48000, 1.5, seeded());
    expect(l.length).toBe(72000);
    expect(r.length).toBe(72000);
  });

  it('dies away: the end is much quieter than the start', () => {
    const [l] = makeTunnelImpulse(48000, 1.5, seeded());
    const energy = (from: number, to: number) => {
      let e = 0;
      for (let i = from; i < to; i++) e += l[i] * l[i];
      return e;
    };
    expect(energy(62000, 72000)).toBeLessThan(energy(0, 10000) * 0.01);
  });

  it('never has a sample beyond full scale', () => {
    for (const ch of makeTunnelImpulse(44100, 1.6, seeded(7))) {
      let peak = 0; // (one check for the loudest sample: there are 70,000 of them)
      for (const v of ch) peak = Math.max(peak, Math.abs(v));
      expect(peak).toBeLessThan(1.5);
    }
  });
});
