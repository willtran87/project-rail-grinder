import { describe, it, expect, beforeEach } from 'vitest';
import { saveJSON, loadJSON, exportSave, importSave, escapeHtml, sanitizeCustomPaint, sanitizeKeymap } from './storage';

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

describe('save backup', () => {
  it('round-trips the whole save', () => {
    saveJSON('career-v1', { money: 1234 });
    saveJSON('museum-v1', ['spike']);
    mem.set('unrelated-site-key', 'x');
    const backup = exportSave();
    expect(backup).not.toContain('unrelated-site-key');
    mem.clear();
    expect(importSave(backup)).toBe(2);
    expect(loadJSON('career-v1', null)).toEqual({ money: 1234 });
    expect(loadJSON('museum-v1', [])).toEqual(['spike']);
  });

  it('import replaces the current save', () => {
    saveJSON('a', 1);
    const backup = exportSave();
    saveJSON('b', 2);
    importSave(backup);
    expect(loadJSON('b', null)).toBeNull();
  });

  it('rejects files that are not a save', () => {
    expect(typeof importSave('not json')).toBe('string');
    expect(typeof importSave('{"hello":1}')).toBe('string');
  });

  it('sanitizes XSS payloads and invalid types during save import', () => {
    const malicious = JSON.stringify({
      game: 'staying-on-track',
      version: 1,
      saveVersion: 2,
      data: {
        'staying-on-track:custom-paint-v1': JSON.stringify({
          body: '#112233" onfocus="alert(1)',
          trim: 'javascript:alert(1)',
          number: '<img src=x>',
          crew: '"><script>alert(1)</script>',
        }),
        'staying-on-track:leaderboards-v1': JSON.stringify({
          kansas: [{
            initials: '<img src=x onerror=alert(1)>',
            score: Number.NaN,
            grade: 'S" onmouseover="alert(1)',
            stars: 99,
            time: -5,
            date: '<svg onload=alert(1)>',
          }],
        }),
        'staying-on-track:settings-v1': JSON.stringify({
          masterVolume: 5,
          uiScale: 1.25,
          keymap: {
            w: '<img src=x onerror=alert(1)>',
            q: 'y',
            '"><svg>': 'z',
          },
        }),
        'last-initials': '<script>x</script>',
      },
    });
    expect(importSave(malicious)).toBe(4);
    expect(loadJSON('custom-paint-v1', null)).toEqual({
      body: '#2a6fb0',
      trim: '#e8c020',
      number: 'imgs',
      crew: 'scriptalert(1)/script',
    });
    expect(loadJSON('leaderboards-v1', null)).toEqual({
      kansas: [{
        initials: 'IMG',
        score: 0,
        grade: 'D',
        stars: 5,
        time: 0,
        date: 'svg onload=alert(1)',
      }],
    });
    expect(loadJSON('settings-v1', null)).toEqual({
      masterVolume: 1,
      uiScale: 1.25,
      keymap: { q: 'y' },
    });
    expect(mem.get('last-initials')).toBe('SCR');
  });

  it('escapes HTML and attribute characters safely', () => {
    expect(escapeHtml(`<img src="x" onerror='alert(1)&'>`)).toBe('&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&amp;&#39;&gt;');
    expect(sanitizeCustomPaint({ body: 'bad', trim: '#aabbcc', number: '9a', crew: `a"b'c<d>` })).toEqual({
      body: '#2a6fb0',
      trim: '#aabbcc',
      number: '9a',
      crew: 'abcd',
    });
    expect(sanitizeKeymap({ w: 'k', s: '"><img src=x>', ' ': 'arrowup' })).toEqual({ w: 'k', ' ': 'arrowup' });
  });
});
