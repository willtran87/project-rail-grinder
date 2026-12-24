/**
 * feel.mjs - Measures how SMOOTH the game feels, the way a player gets it.
 *
 *   npm run feel                         build, then play one job (~1 minute)
 *   npm run feel -- --dir dist           use a build that already exists
 *   npm run feel -- --job 3              another contract (order on the job menu)
 *   npm run feel -- --cpu-slowdown 4     act like a slower laptop
 *   npm run feel -- --size 1920x1080     another screen size
 *   npm run feel -- --why                name the functions inside the longest
 *                                        frames (uses a readable build)
 *
 * How it differs from perf.mjs: perf.mjs lets the game run flat out in a small
 * window and times only the game's own code. That says how much WORK a frame
 * is, but not how it feels. This script uses the finished (minified) build,
 * the screen's normal 60 Hz rhythm, a big window, the real menu clicks, and
 * the full browser, then reports:
 *
 *   - frames shown late (the stutters you can see)
 *   - uneven motion: how far the world moves each frame compared with how far
 *     it should have moved for the time that frame is on screen
 *   - where the main thread's time goes, INCLUDING the browser's own work on
 *     the HUD (style, layout, paint), which perf.mjs can't see
 *   - shaders compiled and data sent to the graphics card after play starts
 *     (these should all have happened behind the loading screen)
 *   - what was downloaded before the title screen, and before play
 *
 * Results go to the console and playtest/feel.json (env FEEL_OUT to rename).
 */

import { build, preview } from 'vite';
import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
};
const JOB = Number(arg('--job', '0'));
const SECONDS = Number(arg('--seconds', '14'));
const SLOWDOWN = Number(arg('--cpu-slowdown', '1'));
const QUALITY = arg('--quality', 'high');
const [W, H] = arg('--size', '2560x1440').split('x').map(Number);
const PORT = Number(process.env.FEEL_PORT || 5196);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WHY = process.argv.includes('--why');
/** --trace: keep Chrome's raw recording (playtest/feel-trace.json; opens in chrome://tracing) */
const TRACE = WHY || process.argv.includes('--trace');
let dir = arg('--dir', '');
if (!dir) {
  // --why needs real function names, so it makes its own un-minified build
  dir = path.join(root, WHY ? 'playtest/feel-build' : 'dist');
  await build({ root, logLevel: 'error', build: { outDir: dir, emptyOutDir: true, minify: !WHY } });
}
// Another program using the graphics card (a render, a video export) makes
// every game stutter: note how busy it is before we start
const gpuBusy = (() => {
  try { return execSync('nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return 'unknown'; }
})();

const server = await preview({ root, build: { outDir: path.resolve(root, dir) }, preview: { port: PORT, strictPort: true }, logLevel: 'error' });
// The full browser (not the cut-down "headless shell"): it has the real compositor
const browser = await chromium.launch({
  headless: !process.argv.includes('--window'),
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
    '--enable-precise-memory-info', `--window-size=${W},${H}`],
});
const page = await browser.newPage({ viewport: { width: W, height: H } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
const cdp = await page.context().newCDPSession(page);
if (SLOWDOWN > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOWDOWN });

// Downloads, in order, with when they arrived
const downloads = [];
const t0 = Date.now();
page.on('response', (r) => {
  const u = new URL(r.url());
  if (u.hostname === 'localhost') downloads.push({ file: path.basename(u.pathname) || 'index.html', at: Date.now() - t0 });
});

// Before the page's own code runs: count the graphics calls that cause hitches
await page.addInitScript((quality) => {
  localStorage.setItem('staying-on-track:save-version', localStorage.getItem('staying-on-track:save-version') ?? '99');
  localStorage.setItem('staying-on-track:career-stats-v1', JSON.stringify({ jobs: 6 }));
  localStorage.setItem('staying-on-track:quality', JSON.stringify(quality));
  localStorage.setItem('staying-on-track:quality-manual', 'true');
  const log = (window.__gl = { links: [], tex: [], buf: [] });
  const P = WebGL2RenderingContext.prototype;
  const wrap = (name, list, note) => {
    const f = P[name];
    P[name] = function (...a) { list.push({ t: performance.now(), n: note?.(a, this) }); return f.apply(this, a); };
  };
  wrap('linkProgram', log.links);
  wrap('texImage2D', log.tex); wrap('texStorage2D', log.tex);
  wrap('bufferData', log.buf, (a) => (typeof a[1] === 'number' ? a[1] : a[1]?.byteLength ?? 0));
}, QUALITY);

try {
  await page.goto(`http://localhost:${PORT}/project-rail-grinder/?unlock`);
  await page.waitForFunction(() => document.body.classList.contains('booted'));
  const titleReadyMs = Date.now() - t0;
  await page.waitForTimeout(300);
  const beforeTitle = downloads.slice();
  // (a click near the corner: the middle of the title has the CONTINUE button)
  await page.mouse.click(12, H - 12);
  await page.waitForFunction(() => !!window.game, null, { timeout: 60000 });
  const card = page.locator('.job-card[data-locked="no"]').nth(JOB);
  await card.waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForTimeout(600);
  const clickAt = Date.now();
  await card.click();
  const start = page.locator('#report-start-btn');
  await start.waitFor({ state: 'visible', timeout: 90000 });
  await page.waitForFunction(() => !window.game.loading, null, { timeout: 90000 });
  const jobLoadMs = Date.now() - clickAt;
  // Recording starts before the START click (and settles first), so the very
  // first frames of play are measured too, without the recorder's own hiccup
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'blink.user_timing', 'toplevel', 'cc', 'gpu', 'benchmark',
    ...(TRACE ? ['disabled-by-default-devtools.timeline.stack', 'disabled-by-default-devtools.timeline.invalidationTracking'] : [])] });
  if (WHY) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 }); await cdp.send('Profiler.start'); }
  await page.waitForTimeout(700);
  const played = await page.evaluate(async ({ seconds, why }) => {
    const g = window.game;
    const { left, right } = { left: ['q', 'e'], right: ['o', 'u'] };
    const keys = new Set(['w']);
    g.input.isKeyDown = (k) => keys.has(k);
    const cam = g.engine.camera;
    const r = g.engine.renderer;
    const t0 = performance.now();
    const firstPlay = t0;
    const f = [];
    let calls = 0;
    // What text appeared, and when (new symbols and fonts are slow the first time)
    const text = [];
    const note = (el, what) => text.push([Math.round(performance.now() - t0), String(el.id || el.className || el.tagName), what.trim().slice(0, 70)]);
    if (why) {
      new MutationObserver((list) => {
        for (const m of list) for (const n of m.addedNodes) if (n.textContent?.trim()) note(m.target, n.textContent);
      }).observe(document.body, { childList: true, subtree: true });
    }
    performance.mark('feel-start');
    document.getElementById('report-start-btn').click();
    // Read after the game's own frame callback has run, so positions are this frame's
    await new Promise((done) => {
      const tick = (ts) => {
        f.push({ ts, now: performance.now(), pos: g.grinderPosition, v: g.grinderSpeed, cx: cam.position.x, cy: cam.position.y, cz: cam.position.z,
          ry: cam.rotation.y, grind: g.isGrinding, heap: performance.memory?.usedJSHeapSize ?? 0 });
        calls += r.info.render.calls;
        const t = (performance.now() - t0) / 1000;
        keys.clear();
        // drive for the first part, then stones down, aiming at the worst hump
        if (t < seconds * 0.35) keys.add('w');
        else {
          keys.add(' ');
          const vi = g.track.getSegmentIndex(g.grinderPosition);
          for (const rail of ['left', 'right']) {
            const z = g.worstZonesFor(g.track.getProfile(vi, rail))[0];
            const want = Math.max(-40, Math.min(40, (z ? z.centerX : 0) / 0.7));
            const [down, up] = rail === 'left' ? left : right;
            if (want > g.stoneAngle[rail] + 1.2) keys.add(rail === 'left' ? up : up);
            else if (want < g.stoneAngle[rail] - 1.2) keys.add(down);
          }
        }
        if (t < seconds) requestAnimationFrame(tick); else done();
      };
      requestAnimationFrame(tick);
    });
    performance.mark('feel-end');
    const since = (list) => list.filter((x) => x.t > firstPlay);
    return { text, frames: f, calls: Math.round(calls / f.length), programs: r.info.programs.length,
      links: since(window.__gl.links).map((x) => Math.round(x.t - firstPlay)), linksBefore: window.__gl.links.length - since(window.__gl.links).length,
      tex: since(window.__gl.tex).map((x) => Math.round(x.t - firstPlay)),
      buf: since(window.__gl.buf).map((x) => [Math.round(x.t - firstPlay), x.n]) };
  }, { seconds: SECONDS, why: TRACE });
  const profile = WHY ? (await cdp.send('Profiler.stop')).profile : null;
  const trace = JSON.parse((await browser.stopTracing()).toString());
  await page.screenshot({ path: path.join(root, 'playtest', 'feel.png') });
  if (TRACE) {
    fs.writeFileSync(path.join(root, 'playtest', 'feel-trace.json'), JSON.stringify(trace.traceEvents));
    fs.writeFileSync(path.join(root, 'playtest', 'feel-profile.json'), JSON.stringify({ profile, text: played.text }));
  }

  // ---- Frame rhythm (first 5 frames are the start-up of the measurement) ----
  const f = played.frames;
  const gaps = f.slice(1).map((x, i) => x.ts - f[i].ts);
  const period = 1000 / 60;
  const late = gaps.filter((g) => g > period * 1.5).length;
  const sorted = [...gaps].sort((a, b) => a - b);
  // Uneven motion: distance moved in a frame ÷ speed = the time the game THOUGHT
  // passed. Compare with the time that really passed on screen. 0% = perfect.
  const uneven = [];
  for (let i = 2; i < f.length; i++) {
    const v = (f[i].v + f[i - 1].v) / 2;
    if (Math.abs(v) < 1 || Math.abs(f[i].v - f[i - 1].v) > 0.02) continue;
    const thought = (f[i].pos - f[i - 1].pos) / v * 1000;
    const real = f[i].ts - f[i - 1].ts;
    uneven.push(Math.abs(thought - real) / real * 100);
  }
  // Camera jitter while grinding: how much the view direction / position jumps
  // back and forth from frame to frame (2nd difference), in millimetres
  const jit = [];
  for (let i = 3; i < f.length; i++) {
    if (!f[i].grind || !f[i - 2].grind) continue;
    jit.push(Math.hypot(...['cx', 'cy', 'cz'].map((k) => f[i][k] - 2 * f[i - 1][k] + f[i - 2][k])) * 1000);
  }
  const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1) : null; };

  // ---- Where the time goes (Chrome's own trace) ----
  const summary = summarise(trace.traceEvents);
  const out = {
    build: path.basename(path.resolve(root, dir)), size: `${W}x${H}`, quality: QUALITY, slowdown: SLOWDOWN, job: JOB,
    load: { titleReadyMs, jobLoadMs, beforeTitle: beforeTitle.map((d) => d.file), later: downloads.slice(beforeTitle.length).map((d) => d.file) },
    frames: gaps.length, avgMs: +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(2),
    lateFrames: late, latePct: +(100 * late / gaps.length).toFixed(1), worstMs: +sorted[sorted.length - 1].toFixed(0),
    lateAt: gaps.map((g, i) => [Math.round(f[i + 1].ts - f[0].ts), Math.round(g)]).filter(([, g]) => g > period * 1.5).slice(0, 25),
    unevenMotionPct: { typical: pct(uneven, 0.5), p95: pct(uneven, 0.95) },
    cameraJitterMm: { typical: pct(jit, 0.5), p95: pct(jit, 0.95) },
    drawCalls: played.calls, programs: played.programs,
    duringPlay: { shaderLinks: played.links, textureUploads: played.tex.length, bigBufferUploads: played.buf.filter(([, n]) => n > 20000).length,
      bufferUploadsPerFrame: +(played.buf.length / f.length).toFixed(1) },
    gpuBusyBeforeStart: gpuBusy, ...summary, errors,
  };
  if (profile) out.longFrames = explain(profile, trace.traceEvents);
  console.log(JSON.stringify(out, null, 1).replace(/\n\s+(-?\d+,?)(?=\n)/g, ' $1'));
  fs.mkdirSync(path.join(root, 'playtest'), { recursive: true });
  fs.writeFileSync(path.join(root, 'playtest', process.env.FEEL_OUT || 'feel.json'), JSON.stringify(out, null, 1));
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
process.exit(0);

/**
 * --why: the longest main-thread frames, with the game functions they spent
 * their time in (inclusive: a function plus everything it called), and any
 * layout the browser was forced to do in the middle of the game's code.
 */
function explain(profile, events) {
  const mark = events.find((e) => e.name === 'feel-start' && /user_timing/.test(e.cat));
  const end = events.find((e) => e.name === 'feel-end' && /user_timing/.test(e.cat));
  const tasks = events.filter((e) => e.ph === 'X' && e.pid === mark.pid && e.tid === mark.tid && /RunTask|ThreadControllerImpl::RunTask/.test(e.name)
    && e.ts >= mark.ts && e.ts <= end.ts).sort((a, b) => b.dur - a.dur).slice(0, 14).sort((a, b) => a.ts - b.ts);
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const label = (n) => `${n.callFrame.functionName || '(anon)'}`;
  let t = profile.startTime;
  const at = profile.samples.map((id, i) => ({ id, t: (t += profile.timeDeltas[i]), d: profile.timeDeltas[i + 1] ?? 0 }));
  const layouts = events.filter((e) => (e.name === 'Layout' || e.name === 'UpdateLayoutTree') && e.pid === mark.pid && e.dur > 1000);
  return tasks.map((task) => {
    const incl = new Map();
    for (const s of at) {
      if (s.t < task.ts || s.t > task.ts + task.dur) continue;
      const seen = new Set();
      for (let id = s.id; id !== undefined; id = parent.get(id)) {
        const l = label(byId.get(id));
        if (!seen.has(l)) { seen.add(l); incl.set(l, (incl.get(l) || 0) + s.d); }
      }
    }
    return {
      atMs: Math.round((task.ts - mark.ts) / 1000), ms: +(task.dur / 1000).toFixed(1),
      functions: [...incl].filter(([k]) => !/^\((root|program|idle)\)$/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(', '),
      layout: layouts.filter((l) => l.ts >= task.ts && l.ts <= task.ts + task.dur).map((l) => {
        const st = l.args?.beginData?.stackTrace ?? l.args?.data?.stackTrace;
        return `${l.name} ${(l.dur / 1000).toFixed(1)}ms ${(st || []).slice(0, 4).map((x) => x.functionName).join(' < ')}`;
      }),
    };
  });
}

/** Per-frame milliseconds by kind of work, for the page's main thread and the graphics process */
function summarise(events) {
  const mark = (name) => events.find((e) => e.name === name && /user_timing/.test(e.cat));
  const a = mark('feel-start'), b = mark('feel-end');
  if (!a || !b) return { trace: 'marks missing' };
  const from = a.ts, to = b.ts, mainPid = a.pid, mainTid = a.tid;
  const names = new Map();
  for (const e of events) if (e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name);
  const KIND = {
    FunctionCall: 'script', FireAnimationFrame: 'script', TimerFire: 'script', EventDispatch: 'script', RunMicrotasks: 'script',
    UpdateLayoutTree: 'style', Layout: 'layout', PrePaint: 'prepaint', Paint: 'paint', Layerize: 'layerize', Commit: 'commit',
    MinorGC: 'gc', MajorGC: 'gc', 'V8.GCScavenger': 'gc',
  };
  const inWin = events.filter((e) => e.ph === 'X' && e.ts >= from && e.ts <= to && e.dur !== undefined);
  const frames = inWin.filter((e) => e.name === 'FireAnimationFrame' && e.pid === mainPid && e.tid === mainTid);
  const nFrames = Math.max(1, new Set(frames.map((e) => Math.round(e.ts / 8000))).size);
  // Self time: walk nested events on the main thread
  const main = inWin.filter((e) => e.pid === mainPid && e.tid === mainTid).sort((x, y) => x.ts - y.ts || y.dur - x.dur);
  const total = {}, longest = {};
  const stack = [];
  const close = (e) => { const k = KIND[e.name]; if (!k) return; total[k] = (total[k] || 0) + e.self; longest[k] = Math.max(longest[k] || 0, e.self); };
  for (const e of main) {
    if (!KIND[e.name]) continue;
    while (stack.length && stack[stack.length - 1].ts + stack[stack.length - 1].dur <= e.ts) close(stack.pop());
    e.self = e.dur;
    if (stack.length) stack[stack.length - 1].self -= e.dur;
    stack.push(e);
  }
  while (stack.length) close(stack.pop());
  // Busy time of the other threads that matter for a frame (outermost tasks only)
  const busy = {};
  const byThread = new Map();
  for (const e of inWin) { const k = `${e.pid}:${e.tid}`; if (!byThread.has(k)) byThread.set(k, []); byThread.get(k).push(e); }
  for (const [k, list] of byThread) {
    const name = names.get(k) || k;
    if (!/CrGpuMain|VizCompositor|Compositor$|CrRendererMain/.test(name)) continue;
    list.sort((x, y) => x.ts - y.ts || y.dur - x.dur);
    let end = 0, sum = 0;
    for (const e of list) { if (e.ts >= end) { sum += e.dur; end = e.ts + e.dur; } else if (e.ts + e.dur > end) { sum += e.ts + e.dur - end; end = e.ts + e.dur; } }
    if (k.startsWith(`${mainPid}:`) || /Gpu|Viz/.test(name)) busy[name] = +(sum / 1000 / nFrames).toFixed(2);
  }
  const per = Object.fromEntries(Object.entries(total).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, +(v / 1000 / nFrames).toFixed(2)]));
  const max = Object.fromEntries(Object.entries(longest).map(([k, v]) => [k, +(v / 1000).toFixed(1)]));
  return { msPerFrame: per, longestMs: max, threadBusyMsPerFrame: busy };
}
