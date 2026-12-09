/** Tests for the controller stick shaping in InputManager (deadzone + response curve) */
import { describe, it, expect } from 'vitest';
import { shapeAxis, STICK_DEADZONE } from './InputManager';

describe('controller sticks', () => {
  it('ignores small wobbles inside the deadzone', () => {
    expect(shapeAxis(0)).toBe(0);
    expect(shapeAxis(STICK_DEADZONE * 0.9)).toBe(0);
    expect(shapeAxis(-STICK_DEADZONE * 0.9)).toBe(0);
  });

  it('starts from zero just past the deadzone (no jump) and reaches ±1 at full push', () => {
    expect(shapeAxis(STICK_DEADZONE + 0.01)).toBeLessThan(0.01);
    expect(shapeAxis(1)).toBe(1);
    expect(shapeAxis(-1)).toBe(-1);
  });

  it('is gentle near the centre for fine aiming (half push < half speed)', () => {
    expect(shapeAxis(0.5)).toBeLessThan(0.5);
    expect(shapeAxis(0.5)).toBeGreaterThan(0);
    expect(shapeAxis(-0.5)).toBe(-shapeAxis(0.5));
  });
});
