/**
 * goals.ts - Three optional goals for each contract.
 *
 * Every contract (except the practice yard and your very first job) gets
 * three small side goals, such as "no over-grinds" or "2 perfect passes".
 * They are shown on the pre-job report and checked on the results screen;
 * each one met pays a small bonus. They give a reason to replay a route
 * without adding a new system.
 *
 * The goals come from the contract's id, so the same contract always has the
 * same goals (replaying it means chasing the ones you missed).
 *
 * Plain data in, plain data out: no DOM, no Three.js, fully unit-tested
 * (goals.test.ts). The results screen formats them with goalsResultHTML().
 */

import { hashSeed, seededRandom } from './defects';

/** The kinds of goal there are */
export type GoalId = 'noOvergrind' | 'perfects' | 'fast' | 'noLateTrain' | 'combo' | 'rqi';

export interface Goal {
  id: GoalId;
  /** Short text for the report, e.g. "2 perfect passes" */
  text: string;
  /** The number to reach (perfect passes, seconds, combo length, RQI); 0 if none */
  target: number;
  /** Bonus pay when met ($) */
  bonus: number;
}

/** What happened on the job: everything the goals can check */
export interface GoalRun {
  overgrinds: number;
  perfects: number;
  /** Seconds of play (not counting time paused) */
  elapsed: number;
  /** Revenue trains delayed */
  missedWindows: number;
  /** Longest run of 3-star sections */
  bestCombo: number;
  /** Track quality after the job, 0..100 */
  rqi: number;
}

/** A goal and whether the run met it */
export interface GoalResult { goal: Goal; met: boolean }

/** Seconds per section for the time goal (same pace as a silver medal, see meta.timeMedal) */
export const GOAL_SECONDS_PER_SECTION = 42;
/** Track quality needed for the RQI goal */
export const GOAL_RQI = 90;

/** "4:12" from seconds */
function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Bonus for one goal: small, a bit more on longer contracts and for harder goals */
function bonusFor(sections: number, hard: boolean): number {
  const base = 200 + sections * 15;
  return Math.round((hard ? base * 1.5 : base) / 50) * 50;
}

/** Build one goal of a kind for a contract with this many sections */
export function makeGoal(id: GoalId, sections: number): Goal {
  switch (id) {
    case 'noOvergrind':
      return { id, text: 'No over-grinds', target: 0, bonus: bonusFor(sections, false) };
    case 'perfects': {
      const n = Math.max(1, Math.min(sections, Math.round(sections * 0.15)));
      return { id, text: `${n} perfect pass${n > 1 ? 'es' : ''}`, target: n, bonus: bonusFor(sections, false) };
    }
    case 'fast': {
      const t = sections * GOAL_SECONDS_PER_SECTION;
      return { id, text: `Finish in under ${clock(t)}`, target: t, bonus: bonusFor(sections, true) };
    }
    case 'noLateTrain':
      return { id, text: "Don't delay a revenue train", target: 0, bonus: bonusFor(sections, false) };
    case 'combo': {
      const n = Math.max(2, Math.min(sections, Math.round(sections * 0.3)));
      return { id, text: `A ${n}-section 3★ streak`, target: n, bonus: bonusFor(sections, true) };
    }
    case 'rqi':
      return { id, text: `Finish with RQI ${GOAL_RQI}+`, target: GOAL_RQI, bonus: bonusFor(sections, false) };
  }
}

/** Every kind, in a fixed order (the seeded shuffle below picks three) */
export const GOAL_IDS: GoalId[] = ['noOvergrind', 'perfects', 'fast', 'noLateTrain', 'combo', 'rqi'];

/**
 * The three goals for a contract. Always the same for the same id.
 * @param jobId - the contract's id (built-in, daily, random, …)
 * @param sections - how many sections the job has
 */
export function goalsFor(jobId: string, sections: number): Goal[] {
  const rand = seededRandom(hashSeed('goals-' + jobId));
  // Shuffle a copy (Fisher-Yates with the seeded random) and take three
  const ids = [...GOAL_IDS];
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, 3).map((id) => makeGoal(id, sections));
}

/** Did this run meet the goal? */
export function goalMet(goal: Goal, run: GoalRun): boolean {
  switch (goal.id) {
    case 'noOvergrind': return run.overgrinds === 0;
    case 'perfects': return run.perfects >= goal.target;
    case 'fast': return run.elapsed < goal.target;
    case 'noLateTrain': return run.missedWindows === 0;
    case 'combo': return run.bestCombo >= goal.target;
    case 'rqi': return run.rqi >= goal.target;
  }
}

/** Check every goal; `bonus` is the pay for the ones met */
export function scoreGoals(goals: Goal[], run: GoalRun): { results: GoalResult[]; bonus: number; met: number } {
  const results = goals.map((goal) => ({ goal, met: goalMet(goal, run) }));
  const won = results.filter((r) => r.met);
  return { results, bonus: won.reduce((sum, r) => sum + r.goal.bonus, 0), met: won.length };
}

/** One line for the pre-job report: "GOALS: ○ No over-grinds (+$400) · ○ …" */
export function goalsNote(goals: Goal[]): string {
  return 'OPTIONAL GOALS: ' + goals.map((g) => `○ ${g.text} (+$${g.bonus})`).join(' · ');
}

/** The results-screen panel (trusted HTML: the text is ours, not the player's) */
export function goalsResultHTML(results: GoalResult[]): string {
  if (!results.length) return '';
  const met = results.filter((r) => r.met).length;
  const rows = results.map((r) => `<div style="margin: 3px 0; color: ${r.met ? '#7dff8a' : '#777'};">
      ${r.met ? '✓' : '✗'} ${r.goal.text} <span style="color: ${r.met ? '#ffcc55' : '#555'};">${r.met ? `+$${r.goal.bonus}` : `$${r.goal.bonus}`}</span></div>`).join('');
  return `<div data-goals style="margin: 12px auto 0; max-width: 420px; padding: 8px 12px; border: 1px solid rgba(255,204,85,0.3);
    background: rgba(255,204,85,0.05); font-size: 8px; text-align: left;">
    <div style="color: #ffcc55; letter-spacing: 2px; margin-bottom: 6px;">GOALS ${met}/${results.length}</div>${rows}</div>`;
}
