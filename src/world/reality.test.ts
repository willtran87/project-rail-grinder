/**
 * The parts of the world that carry on when you're not looking: roads and
 * rivers to the horizon, signals, and trains that come from somewhere.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { AcrossLine } from './acrossLine';
import { signalIsGreen, SIGNAL_BLOCK } from './Signals';
import { PassingTrain, approachDistance, freightAllowedSpeed, WORK_ZONE_SPEED } from './PassingTrain';
import { RailTrack } from '../rail/RailTrack';

describe('AcrossLine (roads and rivers)', () => {
  const angle = 0.35; // the track runs 20° off "up the map" here
  for (const flip of [1, -1]) {
    const line = new AcrossLine({ x: 10, z: 200, rightX: flip * Math.cos(angle), rightZ: -flip * Math.sin(angle), straight: 60 });

    it(`is square to the track near it (right = ${flip}x)`, () => {
      for (const out of [-55, -20, 0, 20, 55]) {
        const p = line.pointAt(out);
        expect(p.x).toBeCloseTo(10 + out * flip * Math.cos(angle), 6);
        expect(p.z).toBeCloseTo(200 - out * flip * Math.sin(angle), 6);
      }
    });

    it(`runs straight across the map far away, with no jump on the way (right = ${flip}x)`, () => {
      let last = line.pointAt(-600);
      for (let out = -599; out <= 600; out++) {
        const p = line.pointAt(out);
        expect(Math.hypot(p.x - last.x, p.z - last.z)).toBeLessThan(1.1);
        last = p;
      }
      expect(line.pointAt(600).z).toBeCloseTo(line.pointAt(500).z, 1);
    });

    it(`outAt undoes pointAt, and points on it are at distance 0 (right = ${flip}x)`, () => {
      for (const out of [-500, -90, -30, 0.5, 45, 130, 600]) {
        const p = line.pointAt(out);
        expect(line.outAt(p.x)).toBeCloseTo(out, 6);
        expect(line.distanceTo(p.x, p.z)).toBeCloseTo(0, 6);
      }
    });
  }
});

describe('AcrossLine on banked track', () => {
  it('the quick "certainly further away than" check never hides a road or river that is near', () => {
    let skipped = 0, near = 0;
    for (const angle of [-0.9, -0.3, 0, 0.4, 1.1]) for (const wander of [0, 14, -30]) {
      const line = new AcrossLine({ x: 10, z: 200, rightX: Math.cos(angle), rightZ: Math.sin(angle), straight: 60, wander, phase: 0.3 });
      for (let x = -500; x <= 500; x += 9) for (let z = -400; z <= 800; z += 13) for (const metres of [3, 45]) {
        const close = line.distanceTo(x, z) <= metres;
        if (close) near++;
        if (!line.farFrom(z, metres)) continue;
        skipped++;
        if (close) throw new Error(`skipped a line ${line.distanceTo(x, z)} m away`);
      }
    }
    expect(near).toBeGreaterThan(1000);
    expect(skipped).toBeGreaterThan(10000); // (or it wouldn't save anything)
  });

  it('60 m along the road is 60 m, however steeply the track leans', () => {
    const lean = 0.12, angle = 0.3; // "right" points 7 degrees downhill
    const line = new AcrossLine({ x: 0, z: 0, rightX: Math.cos(lean) * Math.cos(angle), rightZ: Math.cos(lean) * Math.sin(angle), straight: 60 });
    const p = line.pointAt(60);
    expect(Math.hypot(p.x, p.z)).toBeCloseTo(60, 6);
  });
});

describe('signals', () => {
  it('are green with no train about', () => {
    expect(signalIsGreen(100, null)).toBe(true);
  });
  it('turn red once a train has passed, and clear when it is well away', () => {
    expect(signalIsGreen(100, { front: 95, rear: -20 })).toBe(true);
    expect(signalIsGreen(100, { front: 105, rear: -10 })).toBe(false);
    expect(signalIsGreen(100, { front: 105 + SIGNAL_BLOCK + 200, rear: 100 + SIGNAL_BLOCK + 1 })).toBe(true);
  });
  it('are red while a train comes the other way on the stretch they guard', () => {
    expect(signalIsGreen(100, { front: 300, rear: 420 })).toBe(false);
    expect(signalIsGreen(100, { front: -30, rear: 90 })).toBe(true); // all of it past
  });
});

describe('trains on the next track', () => {
  function train() {
    const track = new RailTrack([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 300), new THREE.Vector3(0, 0, 600)], undefined, 20, 50);
    const t = new PassingTrain();
    t.setTrack(track);
    return t;
  }

  it('approachDistance fits the braking curve', () => {
    for (const seconds of [8, 14, 20]) {
      let front = -approachDistance(seconds, 24);
      let t = 0;
      while (front < 0 && t < 60) { front += freightAllowedSpeed(front, front - 112, 0, 200, 24) / 60; t += 1 / 60; }
      expect(Math.abs(t - seconds)).toBeLessThan(0.6);
    }
  });

  it('the revenue train comes toward you and is there when the clock runs out', () => {
    const t = train();
    t.sendRevenueTrain(300, 20);
    expect(t.span()!.dir).toBe(-1);
    const start = t.span()!.front;
    expect(start - 300).toBeGreaterThan(300); // it sets off well down the line
    for (let i = 0; i < 20 * 60; i++) t.update(1 / 60, 300, 0);
    const s = t.span()!;
    expect(s.front).toBeLessThan(300 + 100 + 10); // reaching the work zone
    expect(s.front).toBeGreaterThan(300 + 60);
    expect(s.rear).toBeGreaterThan(s.front);
    expect(s.speed).toBeLessThan(WORK_ZONE_SPEED + 2);
  });

  it('never appears or vanishes near you, whichever way it runs', () => {
    for (const dir of ['revenue', 'celebration']) {
      const t = train();
      if (dir === 'revenue') t.sendRevenueTrain(300, 20); else t.celebratePass(300, 550, 33);
      expect(Math.abs(t.span()!.front - 300)).toBeGreaterThan(300);
      let last = t.span()!.rear;
      for (let i = 0; i < 200 * 60 && t.span(); i++) { t.update(1 / 60, 300, 0); last = t.span()?.rear ?? last; }
      expect(t.span()).toBeNull();
      expect(Math.abs(last - 300)).toBeGreaterThan(500);
    }
  });

  it('an ordinary train waits for a revenue train that is nearly due', () => {
    const t = train();
    t.revenueIn = 30;
    for (let i = 0; i < 300 * 10; i++) t.update(0.1, 300, 0);
    expect(t.span()).toBeNull();
    t.revenueIn = null;
    for (let i = 0; i < 20; i++) t.update(0.1, 300, 0);
    expect(t.span()).not.toBeNull();
  });
});
