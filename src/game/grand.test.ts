/** Tests for the Grand Contract (the ending). Run with: npm test */
import { describe, it, expect } from 'vitest';
import { GRAND_SHIFTS, newGrandState, recordGrandShift, grandUnlocked, grandSeverity, isGrandJob, GRAND_RANK_INDEX } from './grand';
import { RANKS } from './engage';

describe('Grand Contract', () => {
  it('opens at Chief Engineer, the top rank', () => {
    expect(RANKS[GRAND_RANK_INDEX].name).toBe('Chief Engineer');
    expect(grandUnlocked(GRAND_RANK_INDEX - 1)).toBe(false);
    expect(grandUnlocked(GRAND_RANK_INDEX)).toBe(true);
  });

  it('has three hand-made shifts in different regions, each long enough for its sections', () => {
    expect(GRAND_SHIFTS).toHaveLength(3);
    expect(new Set(GRAND_SHIFTS.map((s) => s.region)).size).toBe(3);
    for (const s of GRAND_SHIFTS) {
      expect(isGrandJob(s.id)).toBe(true);
      const end = s.points[s.points.length - 1][1];
      // 50 m lead-in + 20 m a section + room to run out
      expect(end).toBeGreaterThan(50 + s.sections * 20 + 60);
    }
  });

  it('moves through the shifts and pays the bonus at the end, then can be run again', () => {
    let st = newGrandState();
    let r = recordGrandShift(st, 4);
    expect(r.finished).toBe(false);
    st = r.state;
    expect(st.shift).toBe(1);
    r = recordGrandShift(st, 2);
    st = r.state;
    expect(grandSeverity(st)).toBeGreaterThan(1); // a weak shift leaves more damage
    r = recordGrandShift(st, 3);
    expect(r.finished).toBe(true);
    expect(r.bonus).toBeGreaterThan(0);
    expect(r.state).toEqual({ shift: 0, stars: [], completions: 1 });
  });
});
