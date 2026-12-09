/** Tests for the three optional contract goals. Run with: npm test */
import { describe, it, expect } from 'vitest';
import { goalsFor, goalMet, scoreGoals, makeGoal, goalsNote, goalsResultHTML, GOAL_IDS, type GoalRun } from './goals';

/** A run that meets every goal */
const perfectRun: GoalRun = { overgrinds: 0, perfects: 20, elapsed: 10, missedWindows: 0, bestCombo: 20, rqi: 99 };
/** A run that meets none */
const badRun: GoalRun = { overgrinds: 3, perfects: 0, elapsed: 99999, missedWindows: 2, bestCombo: 0, rqi: 50 };

describe('contract goals', () => {
  it('gives three different goals, the same every time for the same contract', () => {
    const a = goalsFor('transcon', 14);
    expect(a).toHaveLength(3);
    expect(new Set(a.map((g) => g.id)).size).toBe(3);
    expect(goalsFor('transcon', 14)).toEqual(a);
  });

  it('different contracts get different mixes', () => {
    const mixes = new Set(['transcon', 'marias', 'clearing', 'coast', 'mojave', 'cascade', 'pocahontas', 'daily-2026-12-09']
      .map((id) => goalsFor(id, 14).map((g) => g.id).sort().join()));
    expect(mixes.size).toBeGreaterThan(2);
  });

  it('every kind of goal can be met and missed', () => {
    for (const id of GOAL_IDS) {
      const g = makeGoal(id, 14);
      expect(goalMet(g, perfectRun)).toBe(true);
      expect(goalMet(g, badRun)).toBe(false);
      expect(g.bonus).toBeGreaterThan(0);
    }
  });

  it('targets scale with the job, and never ask for more than it has', () => {
    expect(makeGoal('perfects', 14).target).toBe(2);
    expect(makeGoal('perfects', 3).target).toBe(1);
    expect(makeGoal('combo', 3).target).toBeLessThanOrEqual(3);
    expect(makeGoal('fast', 10).target).toBeGreaterThan(makeGoal('fast', 3).target);
  });

  it('pays the bonus only for goals met', () => {
    const goals = [makeGoal('noOvergrind', 10), makeGoal('rqi', 10), makeGoal('fast', 10)];
    const run: GoalRun = { ...badRun, overgrinds: 0, rqi: 95 };
    const r = scoreGoals(goals, run);
    expect(r.met).toBe(2);
    expect(r.bonus).toBe(goals[0].bonus + goals[1].bonus);
    expect(scoreGoals(goals, badRun).bonus).toBe(0);
  });

  it('formats a report line and a results panel', () => {
    const goals = goalsFor('coast', 21);
    expect(goalsNote(goals)).toContain(goals[0].text);
    const html = goalsResultHTML(scoreGoals(goals, perfectRun).results);
    expect(html).toContain('GOALS 3/3');
    expect(goalsResultHTML([])).toBe('');
  });
});
