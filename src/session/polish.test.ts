/**
 * Tests for the polish round: the event pill's urgency, radio chatter that
 * only says true things, and the end-of-job camera staying outside the train.
 */
import { describe, it, expect } from 'vitest';
import { eventTone } from '../ui/eventTone';
import { CHATTER, nextChatter, type RadioFacts } from '../ui/RadioDispatch';
import { inspectPathAt } from '../core/CameraController';

describe('event pill colours', () => {
  it('red only for things that need you right now', () => {
    expect(eventTone('⚠ SWITCH AHEAD — LIFT THE STONES (SPACE)')).toBe('alert');
    expect(eventTone('👷 SLOW DOWN — WORK CREW, 8 mph limit')).toBe('alert');
    expect(eventTone('🔥 FIRE — hold X to spray it')).toBe('alert');
  });
  it('amber for jobs that can wait a moment, calm for progress and reminders', () => {
    expect(eventTone('🔩 STONES WORN (22%) — stop and hold Z to change')).toBe('warn');
    expect(eventTone('👷 WORK CREW — keep it under 8 mph')).toBe('info');
    expect(eventTone('🔩 CHANGING STONES… 40%')).toBe('info');
    expect(eventTone('🔧 REPAIRING… 10%')).toBe('info');
  });
});

describe('radio chatter', () => {
  const calm: RadioFacts = { raining: false, snowing: false, night: false, done: 0, total: 14, goodSection: 0,
    slowOrderAhead: false, freightNear: false, fires: false, fireBurning: false, trainDue: null };
  /** Every line that could play with these facts, as text */
  const possible = (f: RadioFacts) => CHATTER.filter((c) => c.when?.(f) ?? true)
    .map((c) => (typeof c.text === 'string' ? c.text : c.text(f))).join('\n');

  it('never reports clear skies in the rain', () => {
    expect(possible({ ...calm, raining: true, fires: true })).not.toMatch(/clear skies/);
    expect(possible({ ...calm, raining: true })).toMatch(/rain all along/);
  });
  it('praises only sections you really finished well', () => {
    expect(possible(calm)).not.toMatch(/Section|Good work/);
    expect(possible({ ...calm, done: 3, goodSection: 2 })).toMatch(/Section 2 came back good/);
  });
  it('always has something to say, and goes round the list', () => {
    const first = nextChatter(0, calm);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(nextChatter(first + 1, calm)).not.toBe(first);
  });
});

describe('inspection pass camera', () => {
  it('stays outside the consist, on the left, above the ground', () => {
    for (let t = 0; t <= 1.0001; t += 0.01) {
      const [along, side, height] = inspectPathAt(t);
      // The consist covers -50 .. +76 and is 1.6 m to each side of the track centre
      if (along > -52 && along < 78) expect(side).toBeLessThan(-4);
      expect(side).toBeLessThan(-2.5);
      expect(height).toBeGreaterThan(1.5);
    }
  });
});
