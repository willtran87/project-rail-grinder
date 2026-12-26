import { describe, it, expect } from 'vitest';
import { seededRandom } from '../game/defects';
import { BANK_CLEAR, planCity, STREET_HALF, TRACK_CLEAR, type CityOptions } from './cityPlan';
import { cityBuildings, Paint, paveCity } from './CityStreets';
import { runNow } from '../core/slices';

/** A line that winds like the city routes do, two crossing roads that ease onto the grid, and a river */
function route(over: Partial<CityOptions> = {}): CityOptions {
  const centre = (z: number) => 14 + 14 * Math.sin(z / 90);
  return {
    centre, side: 1, zFrom: -170, zTo: 760,
    roads: [116, 362].map((at) => (x: number) => at + 5 * Math.exp(-Math.abs(x - centre(at)) / 60)),
    river: (x, z) => Math.abs(z - (190 + 6 * Math.sin(x / 70))) - 14,
    random: seededRandom(7), ...over,
  };
}

describe('city street plan', () => {
  it('is a real street grid: plenty of blocks, none overlapping', () => {
    const { blocks, pieces } = planCity(route());
    expect(blocks.length).toBeGreaterThan(25);
    expect(pieces.length).toBeGreaterThan(blocks.length);
    let overlaps = 0;
    blocks.forEach((a, i) => blocks.slice(i + 1).forEach((b) => {
      if (a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1) overlaps++;
    }));
    expect(overlaps).toBe(0);
  });

  it('keeps clear of the railway and the river, on either side of the line', () => {
    for (const side of [1, -1] as const) {
      const o = route({ side });
      let track = Infinity, water = Infinity;
      for (const b of planCity(o).blocks) {
        for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
          const x = b.x0 + ((b.x1 - b.x0) * i) / 8, z = b.z0 + ((b.z1 - b.z0) * j) / 8;
          track = Math.min(track, (x - o.centre(z)) * side);
          water = Math.min(water, o.river(x, z));
        }
      }
      expect(track).toBeGreaterThan(TRACK_CLEAR - 3);
      expect(water).toBeGreaterThan(BANK_CLEAR - 1);
    }
  });

  it("the crossings' roads run along streets, never through a block", () => {
    const o = route();
    const { blocks, pieces } = planCity(o);
    let through = 0;
    for (const road of o.roads) {
      for (let x = 20; x < 330; x += 2) if (blocks.some((b) => x > b.x0 && x < b.x1 && road(x) + STREET_HALF > b.z0 + 0.5 && road(x) - STREET_HALF < b.z1 - 0.5)) through++;
    }
    expect(through).toBe(0);
    expect(pieces.filter((p) => p.road).length).toBeGreaterThan(5);
  });

  it('avenues bridge the river; no street runs along in the water', () => {
    const o = route();
    const { pieces } = planCity(o);
    const wet = (line: { x: number; z: number }[]) => {
      const a = line[0], b = line[line.length - 1];
      return Array.from({ length: 21 }, (_, i) => o.river(a.x + ((b.x - a.x) * i) / 20, a.z + ((b.z - a.z) * i) / 20)).some((d) => d < 0);
    };
    expect(pieces.filter((p) => p.way === 'avenue' && wet(p.line)).length).toBeGreaterThan(2);
    expect(pieces.filter((p) => p.way === 'street' && wet(p.line)).length).toBe(0);
  });

  it('buildings stand on their blocks, the tallest ones downtown', () => {
    const plan = planCity(route());
    const all = cityBuildings(plan, seededRandom(3));
    const outside = all.filter((h) => !plan.blocks.some((b) => h.x - h.w / 2 >= b.x0 && h.x + h.w / 2 <= b.x1 && h.z - h.d / 2 >= b.z0 && h.z + h.d / 2 <= b.z1));
    expect(all.length).toBeGreaterThan(80);
    expect(outside).toEqual([]);
    expect(Math.min(...all.map((h) => Math.min(h.w, h.d)))).toBeGreaterThan(4);
    const tallest = all.reduce((a, b) => (a.h > b.h ? a : b));
    expect(tallest.h).toBeGreaterThan(45);
    expect(Math.abs(tallest.z - 314)).toBeLessThan(300);
  });

  it('the same route always gets the same city', () => {
    expect(planCity(route())).toEqual(planCity(route()));
  });

  it('paves it all as one sound mesh', () => {
    const o = route(), p = new Paint();
    runNow(paveCity(p, planCity(o), -0.6, o.river, seededRandom(5)));
    const corners = p.pos.length / 3;
    expect(p.col.length).toBe(p.pos.length);
    expect(p.pos.every(Number.isFinite)).toBe(true);
    expect(p.idx.reduce((a, b) => Math.max(a, b), 0)).toBe(corners - 1);
    expect(p.idx.length / 3).toBeLessThan(70000); // (triangles: this must stay cheap)
  });
});
