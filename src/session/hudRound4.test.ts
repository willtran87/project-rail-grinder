/**
 * Tests for the round-4 interface logic: HUD layers, star reasons, the
 * context prompt bar, the glossary marker and the shared number formats.
 * (All plain logic: no browser needed.)
 */
import { describe, it, expect } from 'vitest';
import { hudLayersFor, EXPERIENCED_JOBS } from './hudLayers';
import { explainStars, rqiForNextStar } from './starReasons';
import { promptsFor, type PromptState } from '../ui/PromptBar';
import { jargonize } from '../ui/glossary';
import { money, feet, mph, bannerText, tidyMoney, clock } from '../ui/format';
import { jobStars } from '../game/rules';

describe('HUD layers (#34)', () => {
  it('the first job shows only the basics', () => {
    const l = hudLayersFor(0);
    expect(Object.values(l).every((v) => v === false)).toBe(true);
  });
  it('heat, combo, money and the map come with the heat & combos lesson', () => {
    const l = hudLayersFor(1);
    expect(l.heat && l.combo && l.money && l.map).toBe(true);
    expect(l.stone || l.deadline).toBe(false);
  });
  it('stone % and the train countdown come with the stones & train lesson', () => {
    const l = hudLayersFor(2);
    expect(l.stone && l.deadline).toBe(true);
  });
  it('experienced players and the practice yard see everything', () => {
    expect(Object.values(hudLayersFor(EXPERIENCED_JOBS)).every(Boolean)).toBe(true);
    expect(Object.values(hudLayersFor(0, true)).every(Boolean)).toBe(true);
  });
});

describe('star reasons (#40)', () => {
  const base = {
    missedAt: [] as number[], sections: [{ index: 0, rqi: 95 }, { index: 5, rqi: 58 }, { index: 2, rqi: 70 }],
    overground: [0, 0, 0, 0, 0, 2], keys: { hold: 'T', pressureDown: 'A / J' }, canHold: true,
  };
  it('a delayed train is named with its time', () => {
    const rqi = 96;
    const stars = jobStars(rqi, 1);
    const r = explainStars({ ...base, stars, rqiAfter: rqi, missedAt: [252] });
    expect(r.lines[0]).toBe('−1★: train delayed at 4:12');
    expect(r.tip).toMatch(/press T/);
  });
  it('RQI losses name the route RQI, then the worst sections', () => {
    const rqi = 72;
    const r = explainStars({ ...base, stars: jobStars(rqi, 0), rqiAfter: rqi });
    expect(r.lines[0]).toMatch(/route RQI 72 \(\d+ needed for \d★\)/);
    expect(r.lines[1]).toBe('−1★: section 6 over-ground (RQI 58)');
    expect(r.tip).toMatch(/Over-grinding/);
  });
  it('five stars: no reasons, an encouraging tip', () => {
    const r = explainStars({ ...base, stars: 5, rqiAfter: 99 });
    expect(r.lines).toEqual([]);
    expect(r.tip).toMatch(/harder contract/);
  });
  it('the next-star RQI comes from the real star rule', () => {
    const need = rqiForNextStar(80)!;
    expect(jobStars(need, 0)).toBeGreaterThan(jobStars(80, 0));
    expect(jobStars(need - 1, 0)).toBe(jobStars(80, 0));
  });
});

describe('prompt bar (#33)', () => {
  const s = (over: Partial<PromptState>): PromptState => ({
    playing: true, grinding: false, speed: 0, onUnfinished: false, nextAhead: Infinity,
    stoneLife: 100, wearOn: true, eventText: '', device: 'keyboard', ...over,
  });
  const keys = (st: PromptState) => promptsFor(st).map((p) => `${p.keys.join('+')} ${p.label}`);
  it('nothing while not playing', () => expect(promptsFor(s({ playing: false }))).toEqual([]));
  it('grinding: aim, pressure, speed', () => {
    expect(keys(s({ grinding: true }))).toEqual(['Q/E+U/O aim', 'A/D+J/L pressure', 'W/S grinding speed']);
  });
  it('approaching a section: SPACE to grind', () => {
    expect(keys(s({ nextAhead: 12, speed: 3 }))[0]).toMatch(/^SPACE /);
  });
  it('a fire in reach: X to spray', () => {
    expect(keys(s({ eventText: '🔥 FIRE — hold X to spray it' }))).toEqual(['X hold to spray the fire']);
  });
  it('worn stones: stop, then hold Z', () => {
    expect(keys(s({ stoneLife: 20, speed: 4 }))).toEqual(['S stop to change stones']);
    expect(keys(s({ stoneLife: 20, speed: 0 }))).toEqual(['Z hold to change stones']);
  });
  it('gamepad: button names instead of keys', () => {
    expect(keys(s({ grinding: true, device: 'gamepad' }))[0]).toBe('L-STICK ◀▶+R-STICK ◀▶ aim');
  });
  it('driving to a section well ahead: drive, cruise (double-tap W), fast travel', () => {
    expect(keys(s({ nextAhead: 90 }))).toEqual(['W drive to the next section', 'W×2 cruise', 'SHIFT hold for fast travel']);
  });
  it('an unfinished section behind: go back (Backspace) for another pass', () => {
    expect(keys(s({ turnUseful: true, nextAhead: 80 }))).toEqual(['⌫ go back for another pass', 'W×2 cruise to the next']);
    expect(keys(s({ turnUseful: true, onUnfinished: true }))[2]).toBe('⌫ line up a full pass');
  });
  it('grinding near the end of a section that needs more: grind back', () => {
    expect(keys(s({ grinding: true, turnUseful: true }))).toEqual(['⌫ grind back', 'Q/E+U/O aim', 'A/D+J/L pressure']);
  });
  it('gamepad: d-pad for cruise and turning around', () => {
    expect(keys(s({ turnUseful: true, nextAhead: 80, device: 'gamepad' }))).toEqual(['D-PAD ▼ go back for another pass', 'D-PAD ▲ cruise to the next']);
  });
  it('touch: on-screen labels, and tappable buttons for actions without their own button', () => {
    expect(keys(s({ grinding: true, device: 'touch' }))[0]).toBe('L-STICK ◀▶+R-STICK ◀▶ aim');
    expect(keys(s({ onUnfinished: true, device: 'touch' }))[0]).toBe('GRIND grind on/off');
    const fire = promptsFor(s({ eventText: '🔥 FIRE — hold X to spray it', device: 'touch' }));
    expect(fire[0]).toMatchObject({ keys: ['SPRAY'], action: 'x' });
  });
  it('touch: near the end of a section only the TURN button shows', () => {
    expect(keys(s({ grinding: true, turnUseful: true, device: 'touch' }))).toEqual(['TURN grind back']);
  });
  it('the retry offer does not hide the usual controls', () => {
    expect(keys(s({ grinding: true, turnUseful: true, eventText: 'Press Y to retry this section' })))
      .toEqual(['Y retry the section', '⌫ grind back', 'Q/E+U/O aim']);
  });
  it('never more than three prompts', () => {
    expect(promptsFor(s({ eventText: 'hold X to spray · hold Z to repair · press T · Press Y · SWITCH AHEAD' })).length).toBeLessThanOrEqual(3);
  });
});

describe('glossary words (#37)', () => {
  it('marks a known word once, outside tags only', () => {
    const html = jargonize('<div title="RQI">RQI went up. RQI again. Corrugation ahead.</div>');
    expect(html).toBe('<div title="RQI"><span data-term="rqi">RQI</span> went up. RQI again. <span data-term="corrugation">Corrugation</span> ahead.</div>');
  });
});

describe('one way to write numbers (#57)', () => {
  it('money', () => {
    expect(money(1234)).toBe('$1,234');
    expect(money(35, true)).toBe('+$35');
    expect(money(-300, true)).toBe('−$300');
    expect(tidyMoney('FINE -$12000')).toBe('FINE −$12,000');
  });
  it('units', () => {
    expect(feet(20)).toBe('66 ft');
    expect(mph(4.47)).toBe('10 mph');
    expect(clock(252)).toBe('4:12');
  });
  it('banner text: capitals, units kept, no emoji', () => {
    expect(bannerText('🔥 Train held 60 s  -$500')).toBe('TRAIN HELD 60 s  −$500');
    expect(bannerText('+66 ft restored')).toBe('+66 ft RESTORED');
  });
});
