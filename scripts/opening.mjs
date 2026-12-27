/**
 * opening.mjs - The opening film as a sheet of pictures.
 *
 *   npm run opening                    a picture every 1.25 s (half a bar)
 *   npm run opening -- 20 20.5 21      pictures at these moments (seconds)
 *
 * Handy after changing game/openingPlan.ts: see every shot at once, without
 * watching the film. The film is stepped frame by frame, so the pictures are
 * the same on a slow computer. Writes visual/current/opening.png.
 *
 * Needs Chromium: see scripts/visual-check.mjs (CHROME_PATH works here too).
 * SIZE=390x844 tries another screen; OUT=name.png another file name;
 * COLS=2 fewer, bigger pictures.
 */

import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, 'visual', 'current', process.env.OUT || 'opening.png');
const port = Number(process.env.VISUAL_PORT || 5198);
const [width, height] = (process.env.SIZE || '1280x720').split('x').map(Number);
let times = process.argv.slice(2).map(Number).filter((n) => !Number.isNaN(n));
if (!times.length) times = Array.from({ length: 33 }, (_, i) => 0.6 + i * 1.25);

const server = await createServer({ root, server: { port, strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${port}/project-rail-grinder/?opening`);
  await page.waitForFunction(() => document.body.classList.contains('booted'));
  await page.click('#title-screen', { position: { x: 6, y: 200 } });
  await page.waitForFunction(() => window.game?.opening.rolling, null, { timeout: 90000, polling: 50 });
  // From here on we turn the handle ourselves, and nothing follows the sound
  await page.evaluate(() => {
    const g = window.game;
    g.engine.renderer.setAnimationLoop(null);
    Object.defineProperty(g.audio, 'openingTime', { get: () => null });
    g.audio.wait(true);
    const draw = g.engine.renderHold;
    window.filmTo = (t) => {
      window.clock ??= performance.now();
      while (g.opening.active && g.opening.t < t) {
        // (only the last frame has to be drawn)
        g.engine.renderHold = () => g.opening.t < t && true;
        g.engine.animate(window.clock += 1000 / 60);
      }
      g.engine.renderHold = draw;
      return g.opening.t;
    };
  });
  await page.evaluate(() => window.filmTo(0.05));
  await page.waitForTimeout(1200); // (the first words fade out in real time)
  const shots = [];
  for (const t of times) {
    const at = await page.evaluate((t) => window.filmTo(t), t);
    shots.push({ at, png: (await page.screenshot()).toString('base64') });
  }
  // Lay them out, four to a row
  const cols = Number(process.env.COLS) || Math.min(times.length, width > height ? 4 : 8);
  const w = Math.min(width, Math.floor(1920 / cols));
  const sheet = await browser.newPage({ viewport: { width: cols * w, height: 100 } });
  await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${w}px);font:14px sans-serif;color:#fff">${
    shots.map((s) => `<div style="position:relative"><img style="width:100%;display:block" src="data:image/png;base64,${s.png}"><span style="position:absolute;left:4px;top:2px">${s.at.toFixed(2)}</span></div>`).join('')}</body>`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sheet.screenshot({ path: out, fullPage: true });
  console.log(`${shots.length} pictures → ${path.relative(root, out)}`);
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) { console.error('Errors on the page:\n' + errors.join('\n')); process.exit(1); }
