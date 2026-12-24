/**
 * sceneArt - Little pixel-art pictures of each route, painted by code.
 *
 * Used for the moving title screen (titleArt.ts) and for the pictures on the
 * job menu's cards (JobSelect.ts). There are no image files to download: a
 * picture is painted onto a small canvas in a few milliseconds, and CSS blows
 * it up with hard pixels ("image-rendering: pixelated"), which matches the
 * look of the game itself.
 *
 * A picture is made of LAYERS, back to front, like paper cut-outs in a toy
 * theatre: sky, far hills, the route's landmark, the ground, the track. Each
 * layer wraps around (its left edge continues its right edge), so the title
 * can slide them sideways at different speeds: far things slowly, near things
 * fast. That's what makes it look like the train is moving.
 *
 *   paintCard(canvas, 'desert', 2);     // one flat picture: the desert at dusk
 *   const layers = paintLayers(...);    // the separate layers, to animate
 */

import type { Region } from '../types/rail';

/** One paper cut-out. It repeats every `canvas.width` pixels. */
export interface Layer {
  canvas: HTMLCanvasElement;
  /** How fast it slides past, compared with the track (1 = the track itself, 0 = the sky) */
  speed: number;
}

type RGB = [number, number, number];
type Pen = CanvasRenderingContext2D;

/** Read a colour like 0xffaa00 */
const rgb = (hex: number): RGB => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
/** Blend two colours (t = 0: a, t = 1: b) */
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c: RGB): string => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;

/** The light at each time of day (0 = dawn, 1 = day, 2 = dusk, 3 = night) */
interface Light {
  top: RGB; mid: RGB; low: RGB;     // the sky, from the top down to the horizon
  sun: RGB; sunAt: [number, number]; // sun or moon: colour, and where (as a fraction of the picture)
  cloud: RGB; cloudShade: RGB;
  /** What the light does to every colour on the ground: multiplied in */
  tint: RGB;
  stars: boolean;
}
const LIGHTS: Light[] = [
  { top: rgb(0x5a7cc0), mid: rgb(0xd7a3b4), low: rgb(0xffdc9e), sun: rgb(0xfff4d0), sunAt: [0.24, 0.52], cloud: rgb(0xffe4c4), cloudShade: rgb(0xc99bb4), tint: rgb(0xffdcc4), stars: false },
  { top: rgb(0x2a7ad4), mid: rgb(0x62b0ee), low: rgb(0xcfecfa), sun: rgb(0xfffbe6), sunAt: [0.78, 0.16], cloud: rgb(0xffffff), cloudShade: rgb(0xc2d6ea), tint: rgb(0xffffff), stars: false },
  { top: rgb(0x2c2458), mid: rgb(0xb0568a), low: rgb(0xffb268), sun: rgb(0xffeeb0), sunAt: [0.7, 0.56], cloud: rgb(0xffa888), cloudShade: rgb(0x8a4c84), tint: rgb(0xeab6b4), stars: true },
  { top: rgb(0x101a48), mid: rgb(0x28407c), low: rgb(0x5a78b8), sun: rgb(0xf0f4ff), sunAt: [0.8, 0.2], cloud: rgb(0x3a4a7c), cloudShade: rgb(0x222e5a), tint: rgb(0x7888cc), stars: true },
];

/** What each route is made of */
interface Land { hills: RGB; near: RGB; ground: RGB; groundDark: RGB; peaks: number }
const LANDS: Record<Region, Land> = {
  prairie: { hills: rgb(0x9caa68), near: rgb(0x7c9450), ground: rgb(0xd8b458), groundDark: rgb(0xb08c3c), peaks: 0.05 },
  mountain: { hills: rgb(0x7d8fae), near: rgb(0x3a6a58), ground: rgb(0xe6eef6), groundDark: rgb(0xb8cade), peaks: 0.5 },
  city: { hills: rgb(0x8a9ab4), near: rgb(0x6c7488), ground: rgb(0x8c9468), groundDark: rgb(0x6c7450), peaks: 0.02 },
  coast: { hills: rgb(0x88a888), near: rgb(0x5a9860), ground: rgb(0xecd8a0), groundDark: rgb(0xc8ac70), peaks: 0.1 },
  desert: { hills: rgb(0xc07c5c), near: rgb(0xa85c40), ground: rgb(0xe89c58), groundDark: rgb(0xc07840), peaks: 0.08 },
  forest: { hills: rgb(0x5c8a7c), near: rgb(0x2f6a4c), ground: rgb(0x6a9a48), groundDark: rgb(0x4a7a38), peaks: 0.28 },
  appalachia: { hills: rgb(0x7c98a0), near: rgb(0x8a8a48), ground: rgb(0x8aa850), groundDark: rgb(0x688838), peaks: 0.2 },
};

/** Repeatable random numbers (0..1), so a route's picture is always the same */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** 4x4 dither pattern: blends two colours with a neat grid of dots, as old games did */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

function newCanvas(w: number, h: number): [HTMLCanvasElement, Pen] {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return [canvas, canvas.getContext('2d')!];
}

/** A filled circle in whole pixels (no soft edge) */
function disc(g: Pen, cx: number, cy: number, r: number): void {
  for (let y = -r; y <= r; y++) {
    const half = Math.round(Math.sqrt(Math.max(0, r * r - y * y)));
    if (half > 0) g.fillRect(Math.round(cx) - half, Math.round(cy) + y, half * 2, 1);
  }
}

/** Sky: bands of colour from top to horizon, the sun or moon, stars and clouds */
function paintSky(w: number, h: number, horizon: number, light: Light, rand: () => number): HTMLCanvasElement {
  const [canvas, g] = newCanvas(w, h);
  const img = g.createImageData(canvas.width, canvas.height);
  const bands = 18;
  const table: RGB[] = [];
  for (let i = 0; i <= bands; i++) {
    const t = i / bands;
    table.push(t < 0.55 ? mix(light.top, light.mid, t / 0.55) : mix(light.mid, light.low, (t - 0.55) / 0.45));
  }
  for (let y = 0; y < canvas.height; y++) {
    const at = Math.min(1, y / horizon) * bands;
    for (let x = 0; x < canvas.width; x++) {
      const c = table[Math.min(bands, Math.floor(at + BAYER[(y & 3) * 4 + (x & 3)]))];
      const i = (y * canvas.width + x) * 4;
      img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);

  if (light.stars) {
    for (let i = 0; i < w * h * 0.0022; i++) {
      const y = rand() * rand() * horizon * 0.75;
      g.fillStyle = `rgba(255,255,255,${(0.25 + rand() * 0.6) * (1 - y / horizon)})`;
      g.fillRect(Math.floor(rand() * w), Math.floor(y), 1, 1);
    }
  }
  const sx = light.sunAt[0] * w, sy = light.sunAt[1] * horizon * 1.2, r = Math.max(4, Math.round(h * 0.065));
  for (const [scale, alpha] of [[3.6, 0.1], [2.4, 0.13], [1.6, 0.2]]) {
    g.fillStyle = css(light.sun).replace('rgb', 'rgba').replace(')', `,${alpha})`);
    disc(g, sx, sy, Math.round(r * scale));
  }
  g.fillStyle = css(light.sun);
  disc(g, sx, sy, r);

  // Clouds: flat underneath, puffs on top. A shaded copy one step lower makes them round
  const count = Math.max(3, Math.round(w / 90));
  for (let i = 0; i < count; i++) {
    const cx = ((i + 0.2 + rand() * 0.6) / count) * w;
    const cy = horizon * (0.16 + rand() * 0.5);
    const size = h * (0.035 + rand() * 0.045) * (1.25 - cy / horizon * 0.6);
    const puffs = 4 + Math.floor(rand() * 4);
    const list: [number, number][] = [];
    for (let p = 0; p < puffs; p++) {
      const k = (p + 0.5) / puffs - 0.5;
      list.push([cx + k * size * puffs * 1.15, size * (0.55 + (0.5 - Math.abs(k)) * 1.1 + rand() * 0.25)]);
    }
    for (const [colour, drop] of [[light.cloudShade, 0], [light.cloud, -Math.max(1, size * 0.22)]] as [RGB, number][]) {
      g.fillStyle = css(colour);
      for (const [px, pr] of list) {
        const R = Math.round(pr);
        for (let y = -R; y <= 0; y++) {
          const half = Math.round(Math.sqrt(R * R - y * y));
          if (y + drop < 0) g.fillRect(Math.round(px) - half, Math.round(cy + y + drop), half * 2, 1);
        }
      }
    }
  }
  return canvas;
}

/** Height of a ridge at x: a few waves that all fit the width exactly, so it wraps around */
function ridge(w: number, waves: number, rand: () => number, sharp: number): (x: number) => number {
  const parts = [1, 2, 3, 5, 8].map((k) => ({ n: Math.max(1, Math.round(waves * k)), a: 1 / (k + 0.4), p: rand() * Math.PI * 2 }));
  const total = parts.reduce((s, p) => s + p.a, 0);
  return (x) => {
    let v = 0;
    for (const { n, a, p } of parts) {
      const s = Math.sin((x / w) * Math.PI * 2 * n + p);
      v += a * (sharp > 0 ? (1 - Math.abs(s)) * sharp + (s * 0.5 + 0.5) * (1 - sharp) : s * 0.5 + 0.5);
    }
    return v / total;
  };
}

/** A pine: a stack of shrinking skirts, lit from the left */
function pine(g: Pen, x: number, base: number, h: number, colour: RGB, dark: RGB): void {
  for (let y = 0; y < h; y++) {
    const half = Math.max(0, Math.round((y / h) * h * 0.26 - ((y % 5) * 0.32)));
    g.fillStyle = css(colour); g.fillRect(x - half, base - h + y, half + 1, 1);
    g.fillStyle = css(dark); g.fillRect(x + 1, base - h + y, half, 1);
  }
}
/** A round, leafy tree */
function roundTree(g: Pen, x: number, base: number, r: number, colour: RGB, dark: RGB): void {
  g.fillStyle = css(mix(dark, [40, 26, 20], 0.6)); g.fillRect(x, base - r, Math.max(1, Math.round(r / 4)), r);
  g.fillStyle = css(dark); disc(g, x, base - r * 1.7, r);
  g.fillStyle = css(colour); disc(g, x - r * 0.25, base - r * 1.95, Math.round(r * 0.72));
}

/**
 * Paint a route's layers, back to front.
 * @param w, h - size in (big) pixels
 * @param time - 0 dawn, 1 day, 2 dusk, 3 night
 * @param trackY - height of the rails
 */
export function paintLayers(region: Region, time: number, w: number, h: number, trackY: number, seed = 1): Layer[] {
  const light = LIGHTS[time] ?? LIGHTS[1];
  const land = LANDS[region];
  const rand = seeded(seed * 7919 + region.length * 131 + 17);
  const horizon = Math.round(trackY - h * 0.17);
  /** A colour under this light, `far` (0..1) of the way into the haze */
  const lit = (c: RGB, far = 0): RGB => {
    const t: RGB = [c[0] * light.tint[0] / 255, c[1] * light.tint[1] / 255, c[2] * light.tint[2] / 255];
    return mix(t, light.low, far);
  };
  const layers: Layer[] = [{ canvas: paintSky(w, h, horizon + h * 0.03, light, rand), speed: 0 }];
  /** Draw something at x, and again one width to the left/right, so the layer wraps */
  const wrap = (x: number, draw: (x: number) => void) => { for (const o of [-w, 0, w]) draw(Math.round(x + o)); };

  // --- Far hills (mountains get snow caps, the coast gets the sea) ---
  {
    const [canvas, g] = newCanvas(w, h);
    const sharp = region === 'mountain' ? 0.9 : region === 'forest' ? 0.35 : 0;
    for (const [far, scale, waves] of [[region === 'mountain' ? 0.4 : 0.62, 1, 1], [0.3, 0.62, 2]]) {
      const height = ridge(w, waves, rand, sharp);
      const top = h * (0.04 + land.peaks * scale);
      for (let x = 0; x < w; x++) {
        const y = Math.round(height(x) * top + h * 0.015);
        const slope = height(x + 2) - height(x - 2);
        g.fillStyle = css(lit(mix(land.hills, rgb(0x101830), slope < 0 ? 0 : 0.14), far));
        g.fillRect(x, horizon - y, 1, y + 2);
        const snow = Math.round((y - h * 0.15) * 0.75);
        if (region === 'mountain' && snow > 0) {
          g.fillStyle = css(lit(slope < 0 ? rgb(0xffffff) : rgb(0xb4c8e8), far * 0.35));
          g.fillRect(x, horizon - y, 1, snow + ((x * 7) % 5) - 2);
        }
      }
    }
    if (region === 'coast') {
      for (let y = 0; y < trackY - horizon + 4; y++) {
        const t = y / (trackY - horizon);
        g.fillStyle = css(lit(mix(rgb(0x2f8fb4), rgb(0x58ccc0), t), 0.4 * (1 - t)));
        g.fillRect(0, horizon - Math.round(h * 0.012) + y, w, 1);
        for (let i = 0; i < w / 26; i++) {
          g.fillStyle = css(mix(light.low, light.sun, 0.6));
          if (rand() < 0.5) g.fillRect(Math.floor(rand() * w), horizon + y, 1 + Math.floor(rand() * 4 * (0.4 + t)), 1);
        }
      }
    }
    layers.push({ canvas, speed: 0.04 });
  }

  // --- The route's landmark, and the trees around it ---
  {
    const [canvas, g] = newCanvas(w, h);
    const base = horizon + Math.round(h * 0.02);
    const dusky = time >= 2;
    const window = css(time === 3 ? rgb(0xffd98a) : time === 2 ? rgb(0xffcf86) : lit(rgb(0x5f86a8), 0.2));
    const box = (x: number, y: number, bw: number, bh: number, c: RGB, far = 0.22) => {
      g.fillStyle = css(lit(c, far)); g.fillRect(x, y, bw, bh);
      g.fillStyle = css(lit(mix(c, rgb(0x141830), 0.35), far)); g.fillRect(x + Math.ceil(bw * 0.66), y, Math.floor(bw * 0.34), bh);
    };
    const u = h / 100; // sizes below are in hundredths of the picture's height
    if (region === 'city') {
      for (let i = 0; i < w / (u * 13); i++) {
        const bw = Math.round(u * (8 + rand() * 9)), bh = Math.round(u * (14 + rand() * rand() * 48));
        const c = [rgb(0xb8b0a8), rgb(0x90a0b8), rgb(0xb48c78), rgb(0x9cb0b0)][Math.floor(rand() * 4)];
        const lights = Array.from({ length: 400 }, () => rand() < (dusky ? 0.42 : 0.75));
        wrap(rand() * w, (x) => {
          box(x, base - bh, bw, bh, c, 0.3);
          if (bh > u * 40) { box(x + Math.round(bw * 0.2), base - Math.round(bh * 1.16), Math.round(bw * 0.6), Math.round(bh * 0.17), c, 0.3); }
          g.fillStyle = window;
          let k = 0;
          for (let wy = base - bh + 2; wy < base - 2; wy += 3) for (let wx = x + 1; wx < x + bw - 1; wx += 2) if (lights[k++ % 400]) g.fillRect(wx, wy, 1, 1);
        });
      }
    } else if (region === 'desert') {
      for (let i = 0; i < Math.max(2, w / (u * 90)); i++) {
        const mw = Math.round(u * (26 + rand() * 34)), mh = Math.round(u * (12 + rand() * 18));
        wrap(((i + rand() * 0.6) / Math.max(2, w / (u * 90))) * w, (x) => {
          for (let y = 0; y < mh; y++) {
            const spread = Math.round(y > mh * 0.45 ? (y - mh * 0.45) * 0.8 : 0);
            const c = y % 6 < 2 ? rgb(0xd88858) : rgb(0xb8643f);
            g.fillStyle = css(lit(c, 0.25)); g.fillRect(x - spread, base - mh + y, mw + spread * 2, 1);
            g.fillStyle = css(lit(mix(c, rgb(0x301838), 0.3), 0.25)); g.fillRect(x + Math.round(mw * 0.7), base - mh + y, Math.round(mw * 0.3) + spread, 1);
          }
        });
      }
    } else if (region === 'prairie') {
      const x0 = w * 0.76;
      wrap(x0, (x) => {
        box(x, base - Math.round(u * 25), Math.round(u * 7), Math.round(u * 25), rgb(0xd8d2c4), 0.18);
        box(x + Math.round(u), base - Math.round(u * 28), Math.round(u * 5), Math.round(u * 3), rgb(0xb0a898), 0.18);
        for (let s = 0; s < 4; s++) box(x + Math.round(u * (7.6 + s * 4.4)), base - Math.round(u * 15), Math.round(u * 4), Math.round(u * 15), rgb(0xe4dccc), 0.18);
      });
      for (let i = 0; i < w / 24; i++) { const r = Math.round(u * (1.6 + rand() * 2.2)); wrap(rand() * w, (x) => roundTree(g, x, base + 1, r, lit(land.near, 0.2), lit(mix(land.near, rgb(0x142018), 0.4), 0.2))); }
    } else if (region === 'coast') {
      wrap(w * 0.3, (x) => { // a lighthouse on its rock
        g.fillStyle = css(lit(rgb(0x6a7a6c), 0.3)); disc(g, x, base + Math.round(u * 5), Math.round(u * 11));
        box(x - Math.round(u * 1.6), base - Math.round(u * 24), Math.max(2, Math.round(u * 3.4)), Math.round(u * 19), rgb(0xf4f0e8), 0.12);
        g.fillStyle = css(lit(rgb(0xd04838), 0.12)); g.fillRect(x - Math.round(u * 1.6), base - Math.round(u * 18), Math.max(2, Math.round(u * 3.4)), Math.round(u * 4));
        g.fillStyle = css(light.sun); g.fillRect(x - Math.round(u), base - Math.round(u * 26), Math.max(1, Math.round(u * 2)), Math.max(1, Math.round(u * 2)));
      });
    }
    if (region === 'mountain' || region === 'forest' || region === 'appalachia') {
      for (const [far, size, gap] of [[0.42, 0.7, 5], [0.16, 1, 7]]) {
        for (let i = 0; i < w / (u * gap); i++) {
          const th = Math.round(u * size * (9 + rand() * 11));
          const leafy = region === 'appalachia' && rand() < 0.72;
          const autumn = [rgb(0xd88a3c), rgb(0xc05c38), rgb(0xe0b048), rgb(0x8a9a48)][Math.floor(rand() * 4)];
          wrap(rand() * w, (x) => {
            if (leafy) roundTree(g, x, base + 2, Math.round(th * 0.36), lit(autumn, far), lit(mix(autumn, rgb(0x281828), 0.35), far));
            else pine(g, x, base + 3, th, lit(land.near, far), lit(mix(land.near, rgb(0x0c1c2c), 0.4), far));
          });
        }
      }
    }
    layers.push({ canvas, speed: 0.12 });
  }

  // --- The ground behind the track: lighter far away, tufts and rocks close up ---
  {
    const [canvas, g] = newCanvas(w, h);
    const from = region === 'coast' ? Math.round(horizon + (trackY - horizon) * 0.5) : horizon;
    for (let y = from; y < h; y++) {
      const t = (y - horizon) / (trackY - horizon);
      const c = lit(mix(land.ground, land.groundDark, y > trackY ? 0.5 : (y % 7 < 2 ? 0.3 : 0)), Math.max(0, 0.34 * (1 - t)));
      g.fillStyle = css(c); g.fillRect(0, y, w, 1);
    }
    for (let i = 0; i < w * 0.9; i++) {
      const t = rand();
      const y = Math.round(from + 2 + t * (h - from));
      const size = 1 + Math.round(t * h * 0.012);
      g.fillStyle = css(lit(mix(land.ground, rand() < 0.6 ? land.groundDark : rgb(0xfff2c0), 0.45 - t * 0.2), 0.2 * (1 - t)));
      g.fillRect(Math.floor(rand() * w), y - size, 1, size);
      g.fillRect(Math.floor(rand() * w), y, size + 1, 1);
    }
    if (region === 'desert') {
      for (let i = 0; i < w / 60; i++) {
        const ch = Math.round(h * (0.05 + rand() * 0.05)), t = Math.max(1, Math.round(ch / 6));
        const y = Math.round(horizon + (trackY - horizon) * (0.35 + rand() * 0.4));
        wrap(rand() * w, (x) => { // a saguaro
          g.fillStyle = css(lit(rgb(0x5c9050)));
          g.fillRect(x, y - ch, t, ch); g.fillRect(x - t * 2, y - Math.round(ch * 0.6), t * 2, t); g.fillRect(x - t * 2, y - Math.round(ch * 0.85), t, Math.round(ch * 0.25));
          g.fillRect(x + t, y - Math.round(ch * 0.5), t * 2, t); g.fillRect(x + t * 2, y - Math.round(ch * 0.75), t, Math.round(ch * 0.25));
        });
      }
    }
    if (region === 'coast') {
      for (let i = 0; i < w / 90; i++) {
        const ph = Math.round(h * (0.2 + rand() * 0.1));
        const y = Math.round(trackY - h * 0.05);
        wrap(rand() * w, (x) => { // a palm
          g.fillStyle = css(lit(rgb(0x9a7850)));
          for (let k = 0; k < ph; k++) g.fillRect(x + Math.round((k / ph) ** 2 * ph * 0.18), y - k, Math.max(1, Math.round(h / 130)), 1);
          const px = x + Math.round(ph * 0.18), py = y - ph;
          for (let f = -3; f <= 3; f++) {
            g.fillStyle = css(lit(f % 2 ? rgb(0x4c9c50) : rgb(0x6cb858)));
            for (let k = 0; k < ph * 0.36; k++) g.fillRect(px + Math.round(f * k * 0.34), py + Math.round((k * k) / (ph * 0.42) - k * (0.75 - Math.abs(f) * 0.18)), 2, Math.max(1, Math.round(h / 110)));
          }
        });
      }
    }
    layers.push({ canvas, speed: 0.55 });
  }

  // --- The track: gravel, ties, rail, and the ground in front of it ---
  {
    const u = Math.max(1, Math.round(h / 135));
    const tie = u * 6; // the ties must fit the width exactly for the layer to wrap
    const [canvas, g] = newCanvas(Math.max(tie, Math.round(w / tie) * tie), h);
    const cw = canvas.width;
    const stone = [rgb(0xa49a8e), rgb(0x857c74), rgb(0xc4baac)];
    for (let y = -2 * u; y < 7 * u; y++) {
      g.fillStyle = css(lit(stone[1])); g.fillRect(0, trackY + y, cw, 1);
      for (let i = 0; i < cw / 2; i++) { g.fillStyle = css(lit(stone[Math.floor(rand() * 3)])); g.fillRect(Math.floor(rand() * cw), trackY + y, 1 + Math.floor(rand() * 2), 1); }
    }
    for (let x = 0; x < cw; x += tie) {
      g.fillStyle = css(lit(rgb(0x6a4a3a))); g.fillRect(x, trackY + u, u * 3, u * 2);
      g.fillStyle = css(lit(rgb(0x402a28))); g.fillRect(x, trackY + u * 3 - 1, u * 3, 1);
    }
    g.fillStyle = css(lit(rgb(0x5a3830))); g.fillRect(0, trackY, cw, u);
    g.fillStyle = css(mix(lit(rgb(0xe8eef6)), light.low, 0.3)); g.fillRect(0, trackY, cw, 1);
    for (let i = 0; i < cw * 0.6; i++) { // tall grass right in front
      const gh = Math.round(u * (1 + rand() * 4));
      g.fillStyle = css(lit(mix(land.ground, land.groundDark, rand())));
      g.fillRect(Math.floor(rand() * cw), trackY + 7 * u - gh + Math.floor(rand() * u * 3), 1, gh);
    }
    layers.push({ canvas, speed: 1 });
  }
  return layers;
}

/** Length of one grinding car (in `u` units) and the gap between two */
export const CAR_LENGTH = 46;

/**
 * Paint a string of grinding cars standing on the rail, nose to the right.
 * @param x - the front of the train
 * @param railY - the top of the rail
 * @param u - how many pixels one unit is (a car is 46 long and 17 high)
 */
export function paintTrain(g: Pen, x: number, railY: number, u: number, cars: number, time: number): void {
  const tint = LIGHTS[time]?.tint ?? LIGHTS[1].tint;
  // (the paint keeps most of its colour in any light, as it does in the game)
  const c = (hex: number): string => { const k = rgb(hex); return css(mix(k, [k[0] * tint[0] / 255, k[1] * tint[1] / 255, k[2] * tint[2] / 255], 0.6)); };
  const at = (left: number) => (dx: number, up: number, w: number, h: number, colour: string) => {
    g.fillStyle = colour;
    g.fillRect(Math.round(left + dx * u), Math.round(railY - up * u), Math.round(w * u), Math.round(h * u));
  };
  const night = time === 3 || time === 2;
  for (let n = 0; n < cars; n++) {
    const r = at(x - (n + 1) * CAR_LENGTH * u);
    const L = CAR_LENGTH - 2;
    const front = n === 0;
    r(2, 5, L - 3, 1.5, c(0x2a2c36));                       // frame
    if (n < cars - 1) r(-2, 4.6, 4, 1, c(0x202028));        // coupler
    r(0, 16, L, 11, c(0xffcc10));                           // body
    r(1, 17, L - 2, 1, c(0xffdf58));                        // sunlit roof edge
    r(0, 8.5, L, 3.5, c(0x2c2e3a));                         // dark band along the bottom
    r(0, 9, L, 0.6, c(0xf6f2e6));                           // white pinstripe
    r(0, 5.4, L, 0.6, c(0xffcc10));
    r(0, 14, L, 0.7, c(0xd83a2c));                          // red stripe
    if (front) {                                            // the cab
      r(L - 9, 20, 9, 5, c(0xffcc10)); r(L - 9, 20.6, 9, 0.8, c(0xffe880));
      r(L - 7.5, 18.6, 6.5, 2.8, night ? 'rgb(255,226,150)' : c(0x6fa8c8));
      r(L - 0.6, 12, 1.4, 1.6, 'rgb(255,250,220)');         // headlight
    } else {
      r(6, 18.4, 9, 1.6, c(0x3a3c48)); r(24, 18.8, 3, 2, c(0x3a3c48)); r(33, 18, 6, 1.2, c(0x4a4c58));
    }
    for (const d of [5, 17, 29]) { r(d, 12.6, 8, 3, c(0xe0a800)); r(d, 12.6, 8, 0.4, c(0xffe46a)); }
    for (const d of [14.5, 27, 38.5]) r(d, 15.6, 0.4, 6.4, c(0xb88400));
    for (const t of [4, 31]) {                              // wheels
      r(t, 4, 11, 1.6, c(0x24262e));
      for (const k of [0.4, 6.8]) {
        g.fillStyle = c(0x16181e); disc(g, x - (n + 1) * CAR_LENGTH * u + (t + k + 1.9) * u, railY - 2 * u, Math.round(2 * u));
        g.fillStyle = c(0x5a5e6a); disc(g, x - (n + 1) * CAR_LENGTH * u + (t + k + 1.9) * u, railY - 2 * u, Math.max(1, Math.round(0.7 * u)));
      }
    }
    if (!front) for (let k = 0; k < 4; k++) r(16.5 + k * 3.6, 3.6, 2.2, 3, c(0xf0602c)); // grinding motors
  }
}

/** Where the stones touch the rail, counted back from the front of the train (in units) */
export const STONES_AT = [CAR_LENGTH * 2 - 22, CAR_LENGTH * 3 - 22, CAR_LENGTH * 4 - 22];

/** Pictures already painted: the menu redraws often (every tab change), and they never change */
const cache = new Map<string, HTMLCanvasElement>();

/**
 * Paint one still picture onto a small canvas, e.g. for a job card. The
 * canvas's own width and height decide how big its pixels look.
 */
export function paintCard(canvas: HTMLCanvasElement, region: Region, time: number, seed = 1): void {
  const { width: w, height: h } = canvas;
  const key = `${region}|${time}|${seed}|${w}|${h}`;
  let picture = cache.get(key);
  if (!picture) {
    const [c, g] = newCanvas(w, h);
    const trackY = Math.round(h * 0.86);
    const layers = paintLayers(region, time, w, h, trackY, seed);
    for (const layer of layers) g.drawImage(layer.canvas, 0, 0);
    const u = Math.max(0.5, h / 90);
    paintTrain(g, w * 0.72, trackY, u, 5, time);
    // A few sparks under it
    const rand = seeded(seed + 5);
    for (const s of STONES_AT.slice(0, 2)) {
      for (let i = 0; i < 16; i++) {
        g.fillStyle = ['#fff6d0', '#ffc850', '#ff8030'][i % 3];
        g.fillRect(Math.round(w * 0.72 - (s + rand() * rand() * 16) * u), Math.round(trackY - rand() * rand() * 7 * u), 1, 1);
      }
    }
    picture = c;
    cache.set(key, c);
  }
  canvas.getContext('2d')!.drawImage(picture, 0, 0);
}
