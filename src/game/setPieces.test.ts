import { describe, it, expect } from 'vitest';
import { SET_PIECES, placeSetPieces, type SetPieceWorld } from './setPieces';

const world: SetPieceWorld = {
  trackLength: 1000, sectionOffset: 100, sectionLength: 20, sectionCount: 40,
  tunnel: [300, 364], bridge: [500, 522], platform: [700, 720],
};

describe('set pieces', () => {
  it('every built-in route has 2-3', () => {
    for (const id of ['transcon', 'marias', 'clearing', 'coast', 'mojave', 'cascade', 'pocahontas']) {
      expect(SET_PIECES[id].length).toBeGreaterThanOrEqual(2);
      expect(SET_PIECES[id].length).toBeLessThanOrEqual(3);
    }
  });

  it('places anchors on the right sections', () => {
    const placed = placeSetPieces('cascade', world);
    const tunnel = placed.find((p) => p.title.includes('TUNNEL'))!;
    expect(tunnel.section).toBe(Math.floor((332 - 100) / 20));
    const coast = placeSetPieces('coast', world);
    expect(coast.find((p) => p.title.includes('LIGHTHOUSE'))!.section).toBe(Math.floor((620 - 100) / 20));
  });

  it('skips pieces whose feature is missing, and sorts by section', () => {
    const placed = placeSetPieces('coast', { ...world, tunnel: null });
    expect(placed.some((p) => p.anchor === 'tunnel')).toBe(false);
    for (let i = 1; i < placed.length; i++) expect(placed[i].section).toBeGreaterThan(placed[i - 1].section);
  });

  it('skips pieces outside the scored sections', () => {
    expect(placeSetPieces('clearing', { ...world, platform: [20, 30] }).some((p) => p.anchor === 'platform')).toBe(false);
  });

  it('unknown routes have none', () => {
    expect(placeSetPieces('practice', world)).toEqual([]);
  });
});
