/**
 * migrate.ts - Keeps old saves working when the game changes.
 *
 * The save is many small localStorage entries ("career-v1", "records-v1", …).
 * One extra entry, "save-version", says which layout they are in. When the
 * game starts (and when a backup file is imported) any save older than
 * SAVE_VERSION is upgraded one step at a time by the functions in STEPS.
 *
 * HOW TO CHANGE THE SAVE LAYOUT LATER
 *   1. Bump SAVE_VERSION (e.g. 2 → 3).
 *   2. Add STEPS[2]: a function that takes the version-2 data and returns
 *      version-3 data (rename a key, fill in a new field, …).
 *   3. Add a test in migrate.test.ts with a small version-2 save.
 * Never edit an old step: players may still have saves that need it.
 *
 * This file is pure (no localStorage): it works on a plain object of
 * key → raw JSON text, so it's easy to test. storage.ts does the reading and
 * writing.
 */

/** The save layout this build of the game writes */
export const SAVE_VERSION = 2;

/** A save as plain data: key (without the "staying-on-track:" prefix) → raw JSON text */
export type SaveData = Record<string, string>;

/** Parse JSON text, or undefined if it isn't valid JSON */
function parse(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

/**
 * Version 1 → 2.
 * Version 1 is every save made before saves had a version number. Nothing was
 * renamed, so this step only repairs things an older build could leave broken:
 *   - entries that aren't valid JSON are dropped (they'd be ignored anyway)
 *   - career money that isn't a sensible number is reset to 0
 *   - a long haul stuck past its last shift is cleared (a fresh one starts)
 */
function v1to2(data: SaveData): SaveData {
  const out: SaveData = {};
  for (const [key, raw] of Object.entries(data)) {
    if (parse(raw) !== undefined) out[key] = raw;
  }
  const career = parse(out['career-v1']) as { money?: unknown } | undefined;
  if (career && typeof career === 'object') {
    const m = career.money;
    if (typeof m !== 'number' || !Number.isFinite(m) || m < 0) {
      out['career-v1'] = JSON.stringify({ ...career, money: 0 });
    }
  }
  const haul = parse(out['longhaul-v1']) as { shift?: unknown; stars?: unknown } | undefined;
  if (haul && (typeof haul.shift !== 'number' || haul.shift >= 3 || !Array.isArray(haul.stars))) {
    delete out['longhaul-v1'];
  }
  return out;
}

/** STEPS[n] upgrades a version-n save to version n + 1 */
const STEPS: Record<number, (data: SaveData) => SaveData> = {
  1: v1to2,
};

/**
 * Upgrade a save to SAVE_VERSION.
 * @param data - the save, key → raw JSON text (not changed: a copy is returned)
 * @param from - the version it was saved in (1 for saves without a version)
 * @returns the upgraded data, its version, and which steps ran
 */
export function migrateData(data: SaveData, from: number): { data: SaveData; version: number; applied: number[] } {
  let out: SaveData = { ...data };
  // A save from a NEWER build (or nonsense): leave it exactly as it is
  if (!Number.isInteger(from) || from < 1 || from >= SAVE_VERSION) {
    return { data: out, version: Number.isInteger(from) && from >= 1 ? from : SAVE_VERSION, applied: [] };
  }
  const applied: number[] = [];
  for (let v = from; v < SAVE_VERSION; v++) {
    const step = STEPS[v];
    if (step) { out = step(out); applied.push(v); }
  }
  return { data: out, version: SAVE_VERSION, applied };
}
