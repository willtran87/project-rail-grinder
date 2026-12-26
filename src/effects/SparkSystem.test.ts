/** Tests for sending only the sparks in use to the graphics card: no spark in the air may ever be left out */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SparkSystem } from './SparkSystem';

const point = { position: new THREE.Vector3(1, 0, 5), forward: new THREE.Vector3(0, 0, 1), right: new THREE.Vector3(1, 0, 0), side: 1 as const };

/** The places on the streaks' list where a spark is (dead ones are parked far below ground) */
function flying(s: SparkSystem): number[] {
  const p = s.streaks.geometry.getAttribute('position');
  return Array.from({ length: p.count }, (_, i) => i).filter((i) => p.getY(i) > -500);
}

describe('spark buffers', () => {
  it('draws and sends every spark in the air, but not the unused rest', () => {
    const s = new SparkSystem();
    const position = s.streaks.geometry.getAttribute('position') as THREE.BufferAttribute;
    s.setEmitPoints([point], 1);
    let most = 0;
    for (let i = 0; i < 200; i++) {
      s.update(1 / 60);
      const up = flying(s), end = s.streaks.geometry.drawRange.count;
      most = Math.max(most, up.length);
      expect(Math.max(-1, ...up)).toBeLessThan(end);
      expect(position.updateRanges).toHaveLength(1);
      expect(position.updateRanges[0]).toEqual({ start: 0, count: end * 3 });
    }
    expect(most).toBeGreaterThan(50);
    expect(s.streaks.geometry.drawRange.count).toBeLessThan(position.count);
  });

  it('goes quiet when the last spark is out, and starts small again', () => {
    const s = new SparkSystem();
    s.burst(new THREE.Vector3(), 600);
    s.update(1 / 60);
    expect(flying(s)).toHaveLength(1200);
    const big = s.streaks.geometry.drawRange.count;
    for (let i = 0; i < 400; i++) s.update(1 / 60);
    expect(flying(s)).toHaveLength(0);
    expect(s.streaks.visible).toBe(false);
    s.burst(new THREE.Vector3(), 10);
    s.update(1 / 60);
    expect(flying(s)).toHaveLength(20);
    expect(s.streaks.geometry.drawRange.count).toBeLessThan(big / 4);
  });
});
