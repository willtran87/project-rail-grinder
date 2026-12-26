import { describe, it, expect } from 'vitest';
import { snowCover, valleyShare } from './Ridgelines';

describe('distant hills', () => {
  it('leave a valley for a road or river, and stand at full height away from it', () => {
    expect(valleyShare(-3, 70)).toBe(0);
    expect(valleyShare(0, 70)).toBe(0);
    expect(valleyShare(200, 70)).toBe(1);
    expect(valleyShare(Infinity, 70)).toBe(1);
    for (let d = 0; d < 100; d += 2) expect(valleyShare(d + 2, 70)).toBeGreaterThanOrEqual(valleyShare(d, 70));
  });

  it('the furthest range closes the view: no valley in that one', () => {
    expect(valleyShare(0, 0)).toBe(1);
  });

  it('snowy hills are pure snow at the foot, whatever the patches do', () => {
    for (let patch = 0; patch <= 1; patch += 0.1) expect(snowCover(1, 0.02, 0.5, patch)).toEqual({ woods: 0, rock: 0 });
  });

  it('woods stop at the tree line, rock only shows higher up, and snow always shows through', () => {
    expect(snowCover(15, 0.15, 0.5, 0.9).woods).toBeGreaterThan(0.4);
    expect(snowCover(50, 0.8, 0.5, 0.9).woods).toBe(0);
    expect(snowCover(15, 0.15, 0.5, 0.05).rock).toBe(0);
    expect(snowCover(50, 0.8, 0.5, 0.05).rock).toBeGreaterThan(0.3);
    for (let up = 0; up < 80; up += 4) for (let patch = 0; patch <= 1; patch += 0.1) {
      const { woods, rock } = snowCover(up, up / 80, 0.5, patch);
      expect(woods).toBeLessThan(0.8);
      expect(rock).toBeLessThan(0.6);
    }
  });
});
