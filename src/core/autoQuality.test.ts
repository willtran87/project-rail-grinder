import { describe, it, expect } from 'vitest';
import { guessQuality, QualityWatcher, SETTLE_SECONDS, WATCH_SECONDS } from './autoQuality';

/** Feed `seconds` of frames of `ms` each; return the first switch asked for */
function run(w: QualityWatcher, seconds: number, ms: number, current: 'high' | 'medium' | 'low', playing = true) {
  for (let t = 0; t < seconds * 1000; t += ms) {
    const next = w.frame(ms, playing, current);
    if (next) return next;
  }
  return null;
}

describe('guessQuality', () => {
  it('starts desktops with plenty of cores on High', () => {
    expect(guessQuality({ cores: 12, memoryGB: 16, touch: false })).toBe('high');
    expect(guessQuality({ touch: false })).toBe('high'); // browser says nothing
  });
  it('starts phones, tablets and small machines on Medium', () => {
    expect(guessQuality({ cores: 8, touch: true })).toBe('medium');
    expect(guessQuality({ cores: 4, touch: false })).toBe('medium');
    expect(guessQuality({ cores: 8, memoryGB: 4, touch: false })).toBe('medium');
  });
});

describe('QualityWatcher', () => {
  it('leaves a fast game alone', () => {
    expect(run(new QualityWatcher(), 60, 16.7, 'high')).toBeNull();
  });
  it('steps down one level after a few seconds of slow frames', () => {
    const w = new QualityWatcher();
    expect(run(w, SETTLE_SECONDS + WATCH_SECONDS + 1, 33, 'high')).toBe('medium');
  });
  it('waits to settle before stepping down again, and stops at Low', () => {
    const w = new QualityWatcher();
    expect(run(w, 20, 33, 'high')).toBe('medium');
    // straight after a step, a short slow stretch does nothing
    expect(run(w, SETTLE_SECONDS - 1, 33, 'medium')).toBeNull();
    expect(run(w, 20, 33, 'medium')).toBe('low');
    expect(run(w, 60, 33, 'low')).toBeNull();
  });
  it('ignores menus, loading and pauses', () => {
    expect(run(new QualityWatcher(), 60, 50, 'high', false)).toBeNull();
  });
  it('does not count one long hitch as a slow game', () => {
    const w = new QualityWatcher();
    run(w, SETTLE_SECONDS + 0.5, 16.7, 'high');
    // one 2-second freeze among fast frames
    expect(w.frame(2000, true, 'high')).toBeNull();
    expect(run(w, WATCH_SECONDS + 1, 16.7, 'high')).toBeNull();
  });
});
