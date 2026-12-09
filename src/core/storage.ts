/**
 * storage.ts - Safe wrapper around localStorage.
 *
 * localStorage can be missing or throw (private browsing, blocked cookies,
 * storage full, or running in Node during tests). These helpers never throw:
 * reads fall back to a default and failed writes are silently ignored, so the
 * game always works — it just won't remember things in those cases.
 *
 * It also stamps the save with a version number and upgrades old saves at
 * start-up (migrateStoredSave, using migrate.ts), including imported backups.
 */

import { migrateData, SAVE_VERSION, type SaveData } from './migrate';

const PREFIX = 'staying-on-track:';

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage unavailable or full — progress just won't persist this session
  }
}

// ---------------------------------------------------------------------------
// Save version (see migrate.ts)
// ---------------------------------------------------------------------------

/** The entry that says which save layout the other entries are in */
const VERSION_KEY = 'save-version';

/** Every saved game entry (not the version), key without the prefix → raw JSON text */
function readAllEntries(): SaveData {
  const out: SaveData = {};
  try {
    const ls = globalThis.localStorage;
    for (let i = 0; i < (ls?.length ?? 0); i++) {
      const k = ls!.key(i);
      if (k && k.startsWith(PREFIX) && k !== PREFIX + VERSION_KEY) out[k.slice(PREFIX.length)] = ls!.getItem(k) ?? '';
    }
  } catch { /* storage blocked: nothing saved */ }
  return out;
}

/** The save layout version stored in this browser (1 = saved before versions existed) */
export function storedSaveVersion(): number {
  const v = loadJSON<number | null>(VERSION_KEY, null);
  if (typeof v === 'number') return v;
  // No version entry: an old save if anything is saved, else a brand-new player
  return Object.keys(readAllEntries()).length > 0 ? 1 : SAVE_VERSION;
}

/**
 * Upgrade this browser's save to the current layout. Call once at start-up,
 * before anything reads the save. Safe to call every time (does nothing when
 * the save is already current).
 * @returns the version it was in and the version it is now
 */
export function migrateStoredSave(): { from: number; to: number } {
  const from = storedSaveVersion();
  if (from >= SAVE_VERSION) {
    if (from === SAVE_VERSION) saveJSON(VERSION_KEY, SAVE_VERSION); // a new player: stamp the version
    return { from, to: from };
  }
  const before = readAllEntries();
  const { data, version } = migrateData(before, from);
  try {
    const ls = globalThis.localStorage!;
    for (const k of Object.keys(before)) if (!(k in data)) ls.removeItem(PREFIX + k);
    for (const [k, v] of Object.entries(data)) if (before[k] !== v) ls.setItem(PREFIX + k, v);
  } catch { /* can't write: play on with the old data this session */ }
  saveJSON(VERSION_KEY, version);
  return { from, to: version };
}

/** Everything the game has saved, as one JSON string (for a backup file) */
export function exportSave(): string {
  const out: Record<string, string> = {};
  try {
    const ls = globalThis.localStorage;
    for (let i = 0; i < (ls?.length ?? 0); i++) {
      const k = ls!.key(i);
      if (k === PREFIX + VERSION_KEY) continue; // written as saveVersion below
      if (k && (k.startsWith(PREFIX) || k === 'last-initials')) out[k] = ls!.getItem(k) ?? '';
    }
  } catch { /* nothing to export */ }
  // version: the backup FILE format; saveVersion: the layout of the data inside
  return JSON.stringify({
    game: 'staying-on-track', version: 1, saveVersion: storedSaveVersion(), saved: new Date().toISOString(), data: out,
  });
}

/**
 * Restore a backup made by exportSave(). Replaces the current save. Backups
 * from older versions of the game are upgraded (see migrate.ts) on the way in.
 * @returns how many entries were restored, or an error message
 */
export function importSave(json: string): number | string {
  let parsed: { game?: string; saveVersion?: unknown; data?: Record<string, unknown> };
  try { parsed = JSON.parse(json); } catch { return 'That file is not a save backup.'; }
  if (parsed?.game !== 'staying-on-track' || typeof parsed.data !== 'object' || !parsed.data) return 'That file is not a Staying on Track save.';
  const entries = Object.entries(parsed.data).filter(([k, v]) => (k.startsWith(PREFIX) || k === 'last-initials')
    && typeof v === 'string' && k !== PREFIX + VERSION_KEY);
  // Upgrade the game's entries from the backup's version (old backups have none: version 1)
  const from = typeof parsed.saveVersion === 'number' ? parsed.saveVersion : 1;
  const gameData: SaveData = {};
  for (const [k, v] of entries) if (k.startsWith(PREFIX)) gameData[k.slice(PREFIX.length)] = v as string;
  const { data, version } = migrateData(gameData, from);
  const other = entries.filter(([k]) => !k.startsWith(PREFIX)); // e.g. last-initials
  try {
    const ls = globalThis.localStorage!;
    const old: string[] = [];
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(PREFIX)) old.push(k); }
    old.forEach((k) => ls.removeItem(k));
    for (const [k, v] of Object.entries(data)) ls.setItem(PREFIX + k, v);
    for (const [k, v] of other) ls.setItem(k, v as string);
  } catch { return 'Could not write the save (storage blocked?).'; }
  saveJSON(VERSION_KEY, version);
  return Object.keys(data).length + other.length;
}
