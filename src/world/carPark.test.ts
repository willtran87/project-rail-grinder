import { describe, it, expect } from 'vitest';
import { BAYS, BAY_X, LEAVE_FROM, PARK_FAR, PARK_HALF, RAMP_FROM, RAMP_TO, TAKEN, parkHeight, parkPose, type CarPose } from './carPark';
import { stepCrossingCar, STOP_LINE_LEFT, type CrossingCar } from './Landmarks';

const DT = 1 / 60;
const beachCar = (): CrossingCar => ({ carX: 40, carDir: -1, carSpeed: 9, carWait: 0, near: RAMP_FROM, far: 200, park: true });

/** The corners of a parked or driving car (4.2 x 1.8 m) */
function corners(p: CarPose): [number, number][] {
  const s = Math.sin(p.yaw), c = Math.cos(p.yaw);
  return [[2.1, 0.9], [2.1, -0.9], [-2.1, 0.9], [-2.1, -0.9]].map(([l, w]) => [p.x + s * l + c * w, p.z + c * l - s * w]);
}

/** One whole visit: in, parked, out and away. Every frame's position on the sea side */
function visit(): { poses: CarPose[]; waited: number } {
  const c = beachCar(), poses: CarPose[] = [];
  let waited = 0;
  for (let t = 0; t < 120 && !(c.carDir > 0 && c.carX > STOP_LINE_LEFT); t += DT) {
    stepCrossingCar(c, DT, false, () => 0.5);
    if (c.carWait > 0) waited += DT;
    if (c.carX < -RAMP_FROM + 2) poses.push(parkPose(c.carX, c.carDir));
  }
  return { poses, waited };
}

describe('beach car park', () => {
  it('the car drives in, stays a while, and drives out: it never jumps', () => {
    const { poses, waited } = visit();
    let step = 0;
    for (let i = 1; i < poses.length; i++) step = Math.max(step, Math.hypot(poses[i].x - poses[i - 1].x, poses[i].z - poses[i - 1].z));
    expect(poses.length).toBeGreaterThan(300);
    expect(step).toBeLessThan(0.2); // (12 m/s)
    expect(waited).toBeGreaterThan(8);
    expect(Math.min(...poses.map((p) => p.x))).toBeCloseTo(-BAY_X, 1); // right in its bay
  });

  it('it never turns on the spot: it only turns while it rolls, no tighter than a real car', () => {
    const { poses } = visit();
    let spun = 0, turned = 0; // radians turned without rolling, and in all
    for (let i = 1; i < poses.length; i++) {
      // (facing -90° on the way in is the same as 270° on the way out)
      const turn = Math.abs(Math.atan2(Math.sin(poses[i].yaw - poses[i - 1].yaw), Math.cos(poses[i].yaw - poses[i - 1].yaw)));
      const moved = Math.hypot(poses[i].x - poses[i - 1].x, poses[i].z - poses[i - 1].z);
      turned += turn;
      if (moved < turn * 4.5) spun += turn;
    }
    expect(turned).toBeCloseTo(Math.PI, 1); // half a turn altogether
    expect(spun).toBeLessThan(0.002); // (only the one frame where it stops backing and drives forward)
    expect(Math.sin(poses[poses.length - 1].yaw)).toBeCloseTo(1, 5); // and leaves nose first, toward the track
  });

  it('it stays on the car park, and clear of the parked cars', () => {
    let off = false, hit = false;
    for (const p of visit().poses) {
      for (const [x, z] of corners(p)) {
        if (x < -PARK_FAR || (x < -RAMP_TO - 0.5 && Math.abs(z) > PARK_HALF)) off = true;
        for (const bay of TAKEN) if (Math.abs(x + BAY_X) < 2.3 && Math.abs(z - bay) < 1.1) hit = true;
      }
    }
    expect(off).toBe(false);
    expect(hit).toBe(false);
  });

  it('leaving, it waits at the closed crossing like any other car', () => {
    const c: CrossingCar = { ...beachCar(), carDir: 1, carX: LEAVE_FROM, carSpeed: 0 };
    for (let t = 0; t < 60; t += DT) stepCrossingCar(c, DT, true, () => 0.5);
    expect(c.carX).toBeCloseTo(STOP_LINE_LEFT, 4);
  });

  it('the ramp climbs from the road to the car park without a step', () => {
    expect(parkHeight(-RAMP_FROM)).toBe(0);
    let step = 0;
    for (let x = 0; x > -PARK_FAR; x -= 0.1) step = Math.max(step, Math.abs(parkHeight(x) - parkHeight(x - 0.1)));
    expect(step).toBeLessThan(0.02);
    expect(BAYS).toEqual(expect.arrayContaining(TAKEN));
  });
});
