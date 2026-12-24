/**
 * perf.mjs - Measures how hard the game works, so speed-ups can be checked
 * with numbers instead of guesses.
 *
 *   npm run perf                    every region, 1280x720, High quality
 *   npm run perf -- --jobs 0,3      only some jobs (indexes into JOBS)
 *   npm run perf -- --profile       also record a CPU profile and list the
 *                                   functions that use the most time
 *   npm run perf -- --quality low   test another graphics preset
 *
 * For each job it loads the world (timed), then drives and grinds for a few
 * seconds while recording:
 *   - frame time: the average and the slowest 1% of frames (the stutters)
 *   - CPU time per frame split into "update" (game logic) and "render"
 *     (Three.js preparing and sending the draw calls)
 *   - draw calls, triangles, live geometries / textures / shader programs
 *   - JavaScript heap size, and how much it grew (garbage made per second)
 * After all jobs it reloads the first job a few times and checks that
 * geometries and textures don't keep piling up (a memory leak).
 *
 * Headless Chromium draws with the real GPU here (ANGLE/D3D11), but the
 * numbers are still only good for comparing before/after on the same machine.
 * Results go to the console and to playtest/perf.json (env PERF_OUT to rename).
 */

import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
};
const JOB_IDS = arg('--jobs', '0,1,2,3,4,5,6').split(',').map(Number);
const PROFILE = process.argv.includes('--profile');
const QUALITY = arg('--quality', 'high');
/** Seconds of real time measured per job */
const SECONDS = Number(arg('--seconds', '8'));
const PORT = Number(process.env.PERF_PORT || 5197);

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const outDir = path.join(root, 'playtest');
fs.mkdirSync(outDir, { recursive: true });

const server = await createServer({ root, server: { port: PORT, strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const url = `http://localhost:${PORT}/project-rail-grinder/?unlock`;

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-precise-memory-info',
    '--disable-frame-rate-limit', '--disable-gpu-vsync', '--js-flags=--expose-gc'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
const cdp = await page.context().newCDPSession(page);

/** Runs in the page: load a job, then drive + grind and measure */
async function measureJob({ jobIndex, seconds, quality }) {
  const g = window.game;
  const { JOBS } = await import('/project-rail-grinder/src/ui/JobSelect.ts');
  const meta = await import('/project-rail-grinder/src/game/meta.ts');
  const s = meta.loadStats(); s.jobs = Math.max(s.jobs, 6); meta.saveStats(s);
  // the graphics preset (normally chosen with G); set for this run only
  g.quality = quality; g.applyQuality();
  // measure every frame the screen allows (the 60 fps cap would leave idle frames)
  g.engine.fpsCap = 0;
  const job = JOBS[jobIndex];
  const keys = new Set(['w']);
  g.input.isKeyDown = (k) => keys.has(k);
  g.input.wasKeyPressed = () => false;

  g.jobSelect.hide();
  g.isFirstJob = false;
  g.guidedTutorial.setReplay();
  g.currentJob = job;
  const t0 = performance.now();
  g.rebuildForJob(job);
  const buildMs = performance.now() - t0;
  // wait for shaders to finish compiling
  while (g.engine.isCompiling) await new Promise((r) => requestAnimationFrame(r));
  const readyMs = performance.now() - t0;
  document.getElementById('report-start-btn')?.click();
  if (g.guidedTutorial.active) g.guidedTutorial.active = false;
  await new Promise((r) => setTimeout(r, 500));

  // ---- instrument: update callbacks and render calls ----
  const eng = g.engine;
  const r = eng.renderer;
  // GPU time per frame, where the browser offers a GPU timer (not everywhere)
  const gl = r.getContext();
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending = [], gpuMs = [];
  let query = null;
  const pollQueries = () => {
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = pending.shift();
      if (!gl.getParameter(timerExt.GPU_DISJOINT_EXT)) gpuMs.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
  };
  let updMs = 0, rndMs = 0;
  const origCbs = eng.updateCallbacks.slice();
  eng.updateCallbacks.length = 0;
  for (const cb of origCbs) eng.updateCallbacks.push((dt) => { const a = performance.now(); cb(dt); updMs += performance.now() - a; });
  const origRender = r.render.bind(r);
  // GPU timer: starts at the frame's first draw, stops after the last one (the
  // full-screen picture), so waiting between frames isn't counted
  let timing = false;
  r.render = (sc, cam) => {
    if (timerExt && !timing) { query = gl.createQuery(); gl.beginQuery(timerExt.TIME_ELAPSED_EXT, query); timing = true; }
    const a = performance.now(); origRender(sc, cam); rndMs += performance.now() - a;
    if (timing && sc === eng.pixelQuadScene) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pending.push(query); query = null; timing = false; }
  };

  const frames = [];
  let calls = 0, tris = 0, nInfo = 0, last = performance.now();
  const heap0 = performance.memory?.usedJSHeapSize ?? 0;
  let heapPeak = heap0, heapDrops = 0, heapPrev = heap0, heapMade = 0;
  const end = performance.now() + seconds * 1000;
  let frame = 0;
  await new Promise((res) => {
    const tick = () => {
      const now = performance.now();
      frames.push({ dt: now - last, upd: updMs, rnd: rndMs });
      updMs = 0; rndMs = 0; last = now; frame++;
      // one GPU timer per frame: ends here, the next starts for the next frame's drawing
      if (timerExt) pollQueries();
      // stones down for the whole run; keep driving (the job caps speed while grinding)
      if (frame === 20) keys.add(' ');
      calls += r.info.render.calls; tris += r.info.render.triangles; nInfo++;
      const h = performance.memory?.usedJSHeapSize ?? 0;
      if (h < heapPrev) heapDrops++; else heapMade += h - heapPrev;
      heapPrev = h; heapPeak = Math.max(heapPeak, h);
      if (now < end) requestAnimationFrame(tick); else res();
    };
    requestAnimationFrame(tick);
  });
  eng.updateCallbacks.length = 0;
  for (const cb of origCbs) eng.updateCallbacks.push(cb);
  r.render = origRender;
  if (timing) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pending.push(query); timing = false; }
  for (let i = 0; i < 30 && pending.length; i++) { await new Promise((res) => requestAnimationFrame(res)); pollQueries(); }

  const f = frames.slice(10);
  const dts = f.map((x) => x.dt).sort((a, b) => a - b);
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const p99 = dts[Math.floor(dts.length * 0.99)] ?? 0;
  return {
    job: job.name.split(' — ')[1] ?? job.name,
    buildMs: Math.round(buildMs),
    readyMs: Math.round(readyMs),
    fps: +(1000 / avg(dts)).toFixed(0),
    frameMs: +avg(dts).toFixed(2),
    p99Ms: +p99.toFixed(1),
    updateMs: +avg(f.map((x) => x.upd)).toFixed(2),
    renderCpuMs: +avg(f.map((x) => x.rnd)).toFixed(2),
    gpuMs: gpuMs.length > 10 ? +avg(gpuMs.slice(10)).toFixed(2) : null,
    drawCalls: Math.round(calls / nInfo),
    triangles: Math.round(tris / nInfo),
    geometries: r.info.memory.geometries,
    textures: r.info.memory.textures,
    programs: r.info.programs?.length ?? 0,
    sceneObjects: (() => { let n = 0; g.engine.scene.traverse(() => n++); return n; })(),
    heapMB: +(heapPeak / 1048576).toFixed(1),
    garbageMBps: +(heapMade / 1048576 / seconds).toFixed(2),
    speed: +g.grinderSpeed.toFixed(1),
  };
}

const results = [];
let leak = null;
try {
  await page.goto(url);
  await page.click('#title-screen', { position: { x: 6, y: 200 } });
  await page.waitForFunction(() => !!window.game);
  await page.waitForSelector('#job-tabs', { state: 'visible' });

  for (const j of JOB_IDS) {
    let profile = null;
    if (PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
    const res = await page.evaluate(measureJob, { jobIndex: j, seconds: SECONDS, quality: QUALITY });
    if (PROFILE) profile = (await cdp.send('Profiler.stop')).profile;
    if (profile) res.hot = topFunctions(profile, 14);
    console.log(JSON.stringify(res));
    results.push(res);
  }

  // ---- leak check: rebuild the first job several times ----
  leak = await page.evaluate(async ({ jobIndex }) => {
    const g = window.game;
    const { JOBS } = await import('/project-rail-grinder/src/ui/JobSelect.ts');
    const info = g.engine.renderer.info.memory;
    const snap = () => {
      globalThis.gc?.();
      return { geometries: info.geometries, textures: info.textures, heapMB: +((performance.memory?.usedJSHeapSize ?? 0) / 1048576).toFixed(1) };
    };
    const out = [];
    for (let i = 0; i < 4; i++) {
      g.rebuildForJob(JOBS[jobIndex]);
      while (g.engine.isCompiling) await new Promise((r) => requestAnimationFrame(r));
      for (let k = 0; k < 10; k++) await new Promise((r) => requestAnimationFrame(r));
      out.push(snap());
    }
    return out;
  }, { jobIndex: JOB_IDS[0] });
  console.log('Rebuild leak check (same job 4x):', JSON.stringify(leak));
} finally {
  fs.writeFileSync(path.join(outDir, process.env.PERF_OUT || 'perf.json'), JSON.stringify({ quality: QUALITY, results, leak, errors }, null, 1));
  console.log(`Errors: ${errors.length ? errors.join('\n') : 'none'}`);
  await browser.close();
  await server.close();
}

/** Sum each function's own (self) sample time and return the biggest */
function topFunctions(profile, n) {
  const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]));
  const self = new Map();
  const deltas = profile.timeDeltas;
  profile.samples.forEach((id, i) => {
    const nd = byId.get(id);
    const cf = nd.callFrame;
    const file = cf.url.split('/').pop()?.split('?')[0] || '';
    const key = `${cf.functionName || '(anon)'} ${file}:${cf.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + (deltas[i] || 0));
  });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  return [...self.entries()]
    .filter(([k]) => !k.startsWith('(idle)') && !k.startsWith('(program)'))
    .sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([k, v]) => `${(100 * v / total).toFixed(1)}% ${k}`);
}
