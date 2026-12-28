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
const SAFE_HEX = /^#[0-9a-f]{6}$/i;
const SAFE_KEY_RE = /^(?: |[A-Za-z0-9]{1,20})$/;
const SAFE_STORAGE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const SAFE_ID_RE = /^[a-z0-9_-]{1,64}$/i;
const SAFE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_WEEK_RE = /^[A-Za-z0-9-]{1,24}$/;
const VALID_GRADES = new Set(['S', 'A', 'B', 'C', 'D']);
const VALID_MEDALS = new Set(['gold', 'silver', 'bronze']);
const VALID_QUALITIES = new Set(['low', 'medium', 'high']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Escape untrusted or saved strings before interpolating into HTML/attribute contexts */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  ));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNum(v: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function stripHtmlChars(v: unknown, maxLen: number): string {
  return typeof v === 'string' ? v.replace(/[<>&"']/g, '').slice(0, maxLen) : '';
}

export function sanitizeCustomPaint(raw: unknown): { body: string; trim: string; number: string; crew: string } {
  const o = isPlainObject(raw) ? raw : {};
  const body = typeof o.body === 'string' && SAFE_HEX.test(o.body) ? o.body : '#2a6fb0';
  const trim = typeof o.trim === 'string' && SAFE_HEX.test(o.trim) ? o.trim : '#e8c020';
  const number = typeof o.number === 'string' ? o.number.replace(/[^0-9A-Z]/gi, '').slice(0, 4) || '42' : '42';
  const crew = stripHtmlChars(o.crew, 24);
  return { body, trim, number, crew };
}

export function sanitizeKeymap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  for (const [action, physical] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(action)) continue;
    if (typeof physical === 'string' && SAFE_KEY_RE.test(action) && SAFE_KEY_RE.test(physical)) {
      out[action] = physical;
    }
  }
  return out;
}

export interface SanitizedBoardEntry {
  initials: string;
  score: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  stars: number;
  time: number;
  date: string;
}

export function sanitizeBoardEntry(raw: unknown): SanitizedBoardEntry | null {
  if (!isPlainObject(raw)) return null;
  const initials = typeof raw.initials === 'string'
    ? raw.initials.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3) || 'AAA'
    : 'AAA';
  const grade = (typeof raw.grade === 'string' && VALID_GRADES.has(raw.grade) ? raw.grade : 'D') as SanitizedBoardEntry['grade'];
  const score = finiteNum(raw.score, 0, 0, 1e12);
  const stars = Math.round(finiteNum(raw.stars, 0, 0, 5));
  const time = finiteNum(raw.time, 0, 0, 1e9);
  const date = stripHtmlChars(raw.date, 32);
  return { initials, score, grade, stars, time, date };
}

export function sanitizeLeaderboards(raw: unknown): Record<string, SanitizedBoardEntry[]> {
  const out: Record<string, SanitizedBoardEntry[]> = {};
  if (!isPlainObject(raw)) return out;
  for (const [jobId, entries] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(jobId) || !SAFE_ID_RE.test(jobId) || !Array.isArray(entries)) continue;
    const clean: SanitizedBoardEntry[] = [];
    for (const item of entries.slice(0, 10)) {
      const e = sanitizeBoardEntry(item);
      if (e) clean.push(e);
    }
    out[jobId] = clean;
  }
  return out;
}

export function sanitizeGrades(raw: unknown): Record<string, { grade: 'S' | 'A' | 'B' | 'C' | 'D'; medal: 'gold' | 'silver' | 'bronze' | null }> {
  const out: Record<string, { grade: 'S' | 'A' | 'B' | 'C' | 'D'; medal: 'gold' | 'silver' | 'bronze' | null }> = {};
  if (!isPlainObject(raw)) return out;
  for (const [jobId, val] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(jobId) || !SAFE_ID_RE.test(jobId) || !isPlainObject(val)) continue;
    if (typeof val.grade !== 'string' || !VALID_GRADES.has(val.grade)) continue;
    const medal = typeof val.medal === 'string' && VALID_MEDALS.has(val.medal)
      ? (val.medal as 'gold' | 'silver' | 'bronze')
      : null;
    out[jobId] = { grade: val.grade as 'S' | 'A' | 'B' | 'C' | 'D', medal };
  }
  return out;
}

export function sanitizeSettingsData(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const k of ['masterVolume', 'effectsVolume', 'ambienceVolume', 'musicVolume'] as const) {
    if (typeof raw[k] === 'number' && Number.isFinite(raw[k])) out[k] = finiteNum(raw[k], 1, 0, 1);
  }
  for (const k of ['reducedMotion', 'screenShake', 'captions', 'reducedFlashing', 'rumble', 'hints', 'simpleProfile', 'linkedStones'] as const) {
    if (typeof raw[k] === 'boolean') out[k] = raw[k];
  }
  if (typeof raw.uiScale === 'number' && Number.isFinite(raw.uiScale)) out.uiScale = finiteNum(raw.uiScale, 1, 0.5, 3);
  if (typeof raw.gameSpeed === 'number' && Number.isFinite(raw.gameSpeed)) out.gameSpeed = finiteNum(raw.gameSpeed, 1, 0.5, 2);
  if (raw.grindMode === 'hold' || raw.grindMode === 'toggle') out.grindMode = raw.grindMode;
  if (raw.keymap !== undefined) out.keymap = sanitizeKeymap(raw.keymap);
  return out;
}

export function sanitizeStatsData(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const k of [
    'jobs', 'sections', 'perfects', 'metalMm', 'feetRestored', 'bestCombo',
    'sGrades', 'overgrinds', 'dailies', 'randoms', 'dailyStreak', 'totalEarned', 'nightJobs', 'snowJobs',
  ] as const) {
    if (typeof raw[k] === 'number' && Number.isFinite(raw[k])) out[k] = finiteNum(raw[k], 0, 0, 1e12);
  }
  if (typeof raw.lastDaily === 'string') out.lastDaily = SAFE_DATE_RE.test(raw.lastDaily) ? raw.lastDaily : '';
  return out;
}

function sanitizeDeepValue(val: unknown, depth = 0): unknown {
  if (depth > 16) return null;
  if (val === null || typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') return val.replace(/[<>&"']/g, '').slice(0, 4096);
  if (Array.isArray(val)) return val.slice(0, 2500).map((item) => sanitizeDeepValue(item, depth + 1));
  if (isPlainObject(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = sanitizeDeepValue(v, depth + 1);
    }
    return out;
  }
  return null;
}

function sanitizeImportedEntry(key: string, rawJson: string): string | null {
  let val: unknown;
  try { val = JSON.parse(rawJson); } catch { return null; }

  switch (key) {
    case 'custom-paint-v1':
      return JSON.stringify(sanitizeCustomPaint(val));
    case 'leaderboards-v1':
      return JSON.stringify(sanitizeLeaderboards(val));
    case 'settings-v1':
      return JSON.stringify(sanitizeSettingsData(val));
    case 'grades-v1':
      return JSON.stringify(sanitizeGrades(val));
    case 'career-stats-v1':
      return JSON.stringify(sanitizeStatsData(val));
    case 'career-v1': {
      if (!isPlainObject(val)) return null;
      const clean = sanitizeDeepValue(val) as Record<string, unknown>;
      if ('money' in clean) clean.money = finiteNum(clean.money, 0, 0, 1e12);
      return JSON.stringify(clean);
    }
    case 'savers-v1': {
      if (!isPlainObject(val)) return null;
      return JSON.stringify({
        savers: Math.round(finiteNum(val.savers, 0, 0, 100)),
        progress: Math.round(finiteNum(val.progress, 0, 0, 1000)),
      });
    }
    case 'longhaul-v1': {
      if (!isPlainObject(val)) return null;
      const stars = Array.isArray(val.stars)
        ? val.stars.slice(0, 10).map((s) => Math.round(finiteNum(s, 0, 0, 5)))
        : [];
      return JSON.stringify({
        seed: Math.round(finiteNum(val.seed, 1, 0, 0xffffffff)),
        shift: Math.round(finiteNum(val.shift, 0, 0, 10)),
        stars,
      });
    }
    case 'ladder-v1': {
      if (!isPlainObject(val) || typeof val.week !== 'string' || !SAFE_WEEK_RE.test(val.week)) return null;
      const cleanIds = (arr: unknown) => (Array.isArray(arr)
        ? arr.filter((x): x is string => typeof x === 'string' && SAFE_ID_RE.test(x)).slice(0, 10)
        : []);
      return JSON.stringify({ week: val.week, routes: cleanIds(val.routes), done: cleanIds(val.done) });
    }
    case 'login-v1': {
      if (!isPlainObject(val)) return null;
      const last = typeof val.last === 'string' && SAFE_DATE_RE.test(val.last) ? val.last : '';
      return JSON.stringify({ day: Math.round(finiteNum(val.day, 0, 0, 100)), last });
    }
    case 'livery-v1':
      return typeof val === 'string' && SAFE_ID_RE.test(val) ? JSON.stringify(val) : JSON.stringify('safety');
    case 'quality-v1':
      return typeof val === 'string' && VALID_QUALITIES.has(val) ? JSON.stringify(val) : null;
    default:
      return JSON.stringify(sanitizeDeepValue(val));
  }
}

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
  if (parsed?.game !== 'staying-on-track' || !isPlainObject(parsed.data)) return 'That file is not a Staying on Track save.';
  const entries = Object.entries(parsed.data).filter(([k, v]) => {
    if (typeof v !== 'string') return false;
    if (k === 'last-initials') return true;
    if (!k.startsWith(PREFIX) || k === PREFIX + VERSION_KEY) return false;
    const sub = k.slice(PREFIX.length);
    return !FORBIDDEN_KEYS.has(sub) && SAFE_STORAGE_KEY_RE.test(sub);
  });
  // Upgrade the game's entries from the backup's version (old backups have none: version 1)
  const from = typeof parsed.saveVersion === 'number' && Number.isInteger(parsed.saveVersion) && parsed.saveVersion >= 1
    ? parsed.saveVersion : 1;
  const gameData: SaveData = {};
  for (const [k, v] of entries) if (k.startsWith(PREFIX)) gameData[k.slice(PREFIX.length)] = v as string;
  const { data: migrated, version } = migrateData(gameData, from);
  const sanitizedData: SaveData = {};
  for (const [k, v] of Object.entries(migrated)) {
    if (FORBIDDEN_KEYS.has(k) || !SAFE_STORAGE_KEY_RE.test(k)) continue;
    const clean = sanitizeImportedEntry(k, v);
    if (clean !== null) sanitizedData[k] = clean;
  }
  const other = entries
    .filter(([k]) => k === 'last-initials')
    .map(([k, v]) => [k, String(v).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3) || 'AAA'] as const);
  try {
    const ls = globalThis.localStorage!;
    const old: string[] = [];
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(PREFIX)) old.push(k); }
    old.forEach((k) => ls.removeItem(k));
    for (const [k, v] of Object.entries(sanitizedData)) ls.setItem(PREFIX + k, v);
    for (const [k, v] of other) ls.setItem(k, v);
  } catch { return 'Could not write the save (storage blocked?).'; }
  saveJSON(VERSION_KEY, version);
  return Object.keys(sanitizedData).length + other.length;
}
