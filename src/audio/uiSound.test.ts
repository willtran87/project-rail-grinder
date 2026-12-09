/**
 * uiSound() passes calls to whichever AudioManager registered itself, and is
 * a harmless no-op before one exists. Run with: npm test
 */
import { describe, it, expect, afterEach } from 'vitest';
import { uiSound, setActiveAudio, type UiSoundName } from './uiSound';

afterEach(() => setActiveAudio(null));

describe('uiSound', () => {
  it('does nothing (and does not throw) with no audio registered', () => {
    expect(() => uiSound('click')).not.toThrow();
  });

  it('routes to the registered audio target, with its argument', () => {
    const played: Array<[UiSoundName, number | undefined]> = [];
    setActiveAudio({ playUi: (name, arg) => played.push([name, arg]) });
    uiSound('hover');
    uiSound('star', 2);
    expect(played).toEqual([['hover', undefined], ['star', 2]]);
  });
});
