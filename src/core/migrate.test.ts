/** Tests for save versioning and migration. Run with: npm test */
import { describe, it, expect, beforeEach } from 'vitest';
import { migrateData, SAVE_VERSION } from './migrate';
import { saveJSON, loadJSON, exportSave, importSave, migrateStoredSave, storedSaveVersion } from './storage';

// A tiny in-memory localStorage for node
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
} as Storage;

beforeEach(() => mem.clear());

describe('migrateData (pure)', () => {
  it('upgrades a version-1 save and repairs what an old build could break', () => {
    const v1 = {
      'career-v1': JSON.stringify({ money: -5, upgrades: { a: 1 } }),
      'records-v1': JSON.stringify({ transcon: { bestStars: 3 } }),
      'longhaul-v1': JSON.stringify({ seed: 1, shift: 3, stars: [3, 3, 3] }),
      'broken': '{not json',
    };
    const r = migrateData(v1, 1);
    expect(r.version).toBe(SAVE_VERSION);
    expect(r.applied).toEqual([1]);
    expect(JSON.parse(r.data['career-v1'])).toEqual({ money: 0, upgrades: { a: 1 } });
    expect(r.data['records-v1']).toBe(v1['records-v1']); // untouched
    expect('longhaul-v1' in r.data).toBe(false);
    expect('broken' in r.data).toBe(false);
  });

  it('leaves good data alone and does not change its input', () => {
    const v1 = { 'career-v1': JSON.stringify({ money: 900 }), 'longhaul-v1': JSON.stringify({ seed: 1, shift: 1, stars: [4] }) };
    const copy = { ...v1 };
    expect(migrateData(v1, 1).data).toEqual(v1);
    expect(v1).toEqual(copy);
  });

  it('does nothing to a current or newer save', () => {
    const d = { x: '1' };
    expect(migrateData(d, SAVE_VERSION)).toEqual({ data: d, version: SAVE_VERSION, applied: [] });
    expect(migrateData(d, SAVE_VERSION + 5).version).toBe(SAVE_VERSION + 5);
  });
});

describe('stored save version', () => {
  it('a new player is stamped with the current version', () => {
    expect(migrateStoredSave()).toEqual({ from: SAVE_VERSION, to: SAVE_VERSION });
    expect(loadJSON('save-version', 0)).toBe(SAVE_VERSION);
  });

  it('an old save without a version is upgraded in place and keeps its progress', () => {
    saveJSON('career-v1', { money: Number.NaN }); // JSON turns NaN into null
    saveJSON('records-v1', { transcon: { bestStars: 4 } });
    expect(storedSaveVersion()).toBe(1);
    expect(migrateStoredSave()).toEqual({ from: 1, to: SAVE_VERSION });
    expect(loadJSON<{ money: number }>('career-v1', { money: -1 }).money).toBe(0);
    expect(loadJSON('records-v1', {})).toEqual({ transcon: { bestStars: 4 } });
    expect(storedSaveVersion()).toBe(SAVE_VERSION);
    // A second start does nothing
    expect(migrateStoredSave()).toEqual({ from: SAVE_VERSION, to: SAVE_VERSION });
  });

  it('export includes the save version; import upgrades an old backup', () => {
    migrateStoredSave();
    saveJSON('career-v1', { money: 50 });
    const backup = JSON.parse(exportSave());
    expect(backup.saveVersion).toBe(SAVE_VERSION);
    expect(Object.keys(backup.data)).not.toContain('staying-on-track:save-version');

    // A backup from before versions: no saveVersion, and a broken long haul
    const old = JSON.stringify({ game: 'staying-on-track', version: 1, data: {
      'staying-on-track:career-v1': JSON.stringify({ money: 75 }),
      'staying-on-track:longhaul-v1': JSON.stringify({ seed: 2, shift: 9, stars: [] }),
    } });
    expect(importSave(old)).toBe(1);
    expect(loadJSON('career-v1', null)).toEqual({ money: 75 });
    expect(loadJSON('longhaul-v1', null)).toBeNull();
    expect(storedSaveVersion()).toBe(SAVE_VERSION);
  });
});
