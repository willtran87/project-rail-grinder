import { describe, it, expect } from 'vitest';
import { BlockStreak, blockStrength, CHIME_GAP } from './blockStreak';

describe('blockStrength', () => {
  it('maps just-passed to 0.5 and perfect to 1.5', () => {
    expect(blockStrength(0.8, 0.8)).toBeCloseTo(0.5);
    expect(blockStrength(1, 0.8)).toBeCloseTo(1.5);
    expect(blockStrength(0.9, 0.8)).toBeCloseTo(1.0);
    expect(blockStrength(0.5, 0.8)).toBeCloseTo(0.5); // never below
  });
});

describe('BlockStreak', () => {
  it('rings once per block, climbing the scale', () => {
    const s = new BlockStreak();
    s.restored(1);
    expect(s.update(0.016)).toEqual({ step: 0, strength: 1 });
    s.restored(0.7);
    expect(s.update(CHIME_GAP + 0.01)).toEqual({ step: 1, strength: 0.7 });
  });

  it('several blocks in the same frame ring one bell with the strongest flare', () => {
    const s = new BlockStreak();
    s.restored(0.6); s.restored(1.4); s.restored(0.9);
    expect(s.update(0.016)).toEqual({ step: 0, strength: 1.4 });
    expect(s.update(0.016)).toBe(null);
    expect(s.step).toBe(3); // the chain still counts all three
  });

  it('waits for the gap between chimes instead of spamming', () => {
    const s = new BlockStreak();
    s.restored(1);
    expect(s.update(0.016)).not.toBe(null);
    s.restored(1);
    expect(s.update(0.016)).toBe(null);          // too soon
    expect(s.update(CHIME_GAP)).toEqual({ step: 1, strength: 1 });
  });

  it('a miss resets the chain', () => {
    const s = new BlockStreak();
    s.restored(1); s.update(1);
    s.restored(1); s.update(1);
    s.miss();
    s.restored(1);
    expect(s.update(1)?.step).toBe(0);
  });
});
