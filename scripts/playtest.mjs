/**
 * playtest.mjs - A bot plays whole jobs headlessly and logs how they went.
 *
 *   npm run playtest                 play the four built-in contracts
 *   npm run playtest -- --jobs 0,2   only some of them (indexes into JOBS)
 *   npm run playtest -- --first      play the very first job (guided tutorial rules)
 *   npm run playtest -- --skill 0.6  a sloppier player (0..1, default 0.8)
 *
 * The bot aims each stone at the worst hump, keeps the heat out of the red,
 * reverses for another pass when a section isn't done, changes worn stones,
 * stops for broken rails, slows past work crews and sprays fires — roughly
 * what a decent player does. While it plays, every pop-up, card, toast and
 * radio call is logged, so the report shows:
 *
 *   - time per job and per section, passes, stars, grade and pay
 *   - "noise": the most messages on screen in any 2-second window
 *   - dead time: stretches of driving with nothing to do
 *
 * Results go to the console and to playtest/report.json. Uses the same
 * headless Chromium as `npm run visual`.
 *
 * BALANCE GATE (--gate, or `npm run playtest:gate`):
 *   Each job is checked against the target bands for its difficulty (see
 *   BANDS below): how long it took, average passes per section, job stars,
 *   whether the route got better (RQI after > before) and missed trains.
 *   Every band a job misses is printed, and the script exits with code 1,
 *   so a tuning change in src/game/rules.ts that breaks the balance fails.
 *
 *   npm run playtest:gate                           all 7 jobs, 8x speed
 *   npm run playtest -- --jobs 1 --speed 8 --gate   just one job
 *
 * Other options: --limit <s> (give up after this much game time, default 1200),
 * --speed <n> (game runs n times faster), env PT_PORT / PT_OUT (port and
 * report file name, so several runs can go side by side).
 */

import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
};
const FIRST = process.argv.includes('--first');
const SKILL = Number(arg('--skill', '0.8'));
/** The bot uses the driving assists (cruise to next, back up for another pass); --no-assists to drive by hand */
const ASSISTS_ON = !process.argv.includes('--no-assists');
/** Play in "linked stones" mode (one set of keys for both rails); default is the independent 8-key mode */
const LINKED = process.argv.includes('--linked');
const JOB_IDS = arg('--jobs', FIRST ? '0' : '0,1,2,3').split(',').map(Number);
/** Game runs this many times faster than real time (dt is scaled) */
const SPEED = Number(arg('--speed', '2'));
/** Fail (exit code 1) when a job lands outside its target bands */
const GATE = process.argv.includes('--gate');
/**
 * --hitches: also record every frame slower than 50 ms (a visible freeze)
 * and what took the time: game functions, rendering, shader compiles,
 * garbage collection, browser layout. Best with a low --speed (1 or 2), so
 * frames are like a real player's. Report: playtest/hitches.json.
 */
const HITCHES = process.argv.includes('--hitches');
/**
 * Normally every game step is the same length (--speed / 60 seconds) however
 * busy the computer is, and nothing is drawn: the results don't depend on the
 * machine, and a whole job takes seconds. (The bot steers once per step, so
 * on a busy computer it used to play much worse.) --draw goes back to real
 * frames, to watch or to measure; --hitches needs them.
 */
const DRAW = HITCHES || process.argv.includes('--draw') || process.argv.includes('--cpu-profile');
/** --seed <n>: the same luck every run (train times, the bot's aim), to compare two versions fairly */
const SEED = Number(arg('--seed', '0'));

/**
 * Target bands per difficulty, for a decent player (skill 0.8). All times are
 * seconds of game time. Harder jobs are longer (more sections) and need a
 * few more passes, but every job should be finishable well inside the limit,
 * improve the route, and not drown the player in missed trains.
 *
 *   minutes   [min, max] job time
 *   passes    [min, max] average grinding passes per section
 *   minStars  lowest acceptable job stars (1-5)
 *   maxMissed most revenue trains that may be delayed
 *   (and always: RQI after the job must be higher than before)
 */
const BANDS = {
  // The very first job (--first): guided, forgiving, shorter is fine (the
  // bot skips the lesson cards, so a real first-timer takes a few minutes more)
  Tutorial: { minutes: [2, 10], passes: [1.0, 2.5], minStars: 2, maxMissed: 1 },
  // (First drafts were Easy 6–10 min, Medium 8–14, Hard ≤3.5 passes and
  // Expert ≤22 min; widened after round-4 tuning: a 14-section Easy job in
  // 5 minutes is fine, Marias Pass is an 18-section Medium job, Clearing
  // Yard's tight curves add gauge-face work (harder rail, as intended), and
  // the 21–22-section Expert routes run about a minute a section; the Coast
  // Sub, the hardest route, needs ~4–4.6 passes a section. Then the stones
  // learned to cut both ways: jobs run ~15% shorter, and passes are counted
  // properly, where stopping just short of a section's end used to be free.)
  Easy:     { minutes: [3.5, 9], passes: [1.4, 2.5], minStars: 2, maxMissed: 1 },
  Medium:   { minutes: [7, 15], passes: [1.5, 3.8], minStars: 2, maxMissed: 1 },
  Hard:     { minutes: [7, 15], passes: [1.7, 4.4], minStars: 2, maxMissed: 2 },
  Expert:   { minutes: [11, 22], passes: [1.8, 4.7], minStars: 2, maxMissed: 2 },
};

/** Which bands a summarised job misses (empty list = it passes the gate) */
function checkBands(sum) {
  const band = BANDS[sum.difficulty] ?? BANDS.Medium;
  const r = sum.result || {};
  const fails = [];
  if (r.timedOut) {
    fails.push(`timed out: ${r.done}/${r.of} sections in ${r.time} s`);
    return fails;
  }
  const mins = r.time / 60;
  if (mins < band.minutes[0] || mins > band.minutes[1])
    fails.push(`time ${mins.toFixed(1)} min outside ${band.minutes[0]}–${band.minutes[1]} min`);
  if (sum.avgPasses < band.passes[0] || sum.avgPasses > band.passes[1])
    fails.push(`passes ${sum.avgPasses} outside ${band.passes[0]}–${band.passes[1]}`);
  if (r.stars < band.minStars) fails.push(`stars ${r.stars} below ${band.minStars}`);
  if (!(r.rqiAfter > r.rqiBefore)) fails.push(`RQI did not improve (${r.rqiBefore} → ${r.rqiAfter})`);
  if (r.missedTrains > band.maxMissed) fails.push(`missed trains ${r.missedTrains} above ${band.maxMissed}`);
  return fails;
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const outDir = path.join(root, 'playtest');
fs.mkdirSync(outDir, { recursive: true });

const server = await createServer({ root, server: { port: Number(process.env.PT_PORT || 5198), strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const url = `http://localhost:${Number(process.env.PT_PORT || 5198)}/project-rail-grinder/?unlock`;

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
if (SEED) await page.addInitScript((seed) => {
  let a = seed * 7919;
  Math.random = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  window.__reseed = () => { a = seed * 7919; };
}, SEED);
/** --cpu-slowdown <n>: run the page's CPU n times slower (a weaker laptop) */
const SLOWDOWN = Number(arg('--cpu-slowdown', '1'));
const cdp = await page.context().newCDPSession(page);
if (SLOWDOWN > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOWDOWN });
/** --cpu-profile: sample where the CPU time goes during each job (top functions, self time) */
const CPU_PROFILE = process.argv.includes('--cpu-profile');
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));

/** Runs inside the page: install the bot and the loggers, play one job, return the log */
async function playJob({ jobIndex, first, skill, speed, limit, assists, linked, draw, hitches, profiling, hitchMs }) {
  const ASSISTS = assists;
  const g = window.game;
  const hitchLog = hitches ? installHitchWatch(g, !profiling, hitchMs) : null;

  /**
   * Freeze detector (--hitches). Times every method of the game's own
   * objects (Game, its sessions, world parts, HUD, effects…), Three.js
   * rendering, and watches for new shaders, memory drops (garbage
   * collection) and long browser tasks. Every frame over 50 ms is kept with
   * the biggest contributors.
   */
  function installHitchWatch(g, wrapMethods, threshold) {
    // With --cpu-profile the timing wrappers are left off (they slow the game
    // down themselves); instead every slow frame calls this marker, so the
    // profile can be cut at the right moment (see hitchStacks)
    window.__hitchMark = function __hitchMark() { const end = performance.now() + 3; while (performance.now() < end) { /* visible in the profile */ } };
    const THRESH = threshold;
    const now = () => performance.now();
    const cost = new Map(); // method name -> ms this frame (inclusive)
    const wrapped = new WeakSet();
    const isThree = (o) => o.isObject3D || o.isMaterial || o.isBufferGeometry || o.isTexture || o.isWebGLRenderer || o.isColor || o.isVector3 || o.isMatrix4 || o.isQuaternion || o.isCamera;
    const wrapProto = (obj, label) => {
      const proto = Object.getPrototypeOf(obj);
      if (!proto || proto === Object.prototype || wrapped.has(proto)) return;
      wrapped.add(proto);
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const d = Object.getOwnPropertyDescriptor(proto, name);
        if (!d || typeof d.value !== 'function') continue;
        const orig = d.value; const key = `${label}.${name}`;
        proto[name] = function (...a) { const t = now(); try { return orig.apply(this, a); } finally { cost.set(key, (cost.get(key) || 0) + now() - t); } };
      }
    };
    // walk the game's objects two levels deep
    const seen = new Set();
    const walk = (obj, label, depth) => {
      if (!obj || typeof obj !== 'object' || seen.has(obj) || isThree(obj) || obj instanceof Node || ArrayBuffer.isView(obj) || Array.isArray(obj) || obj instanceof Map || obj instanceof Set) return;
      seen.add(obj);
      const cname = obj.constructor?.name;
      if (cname && cname !== 'Object' && !/^(WeakMap|WeakSet|Promise|Date|RegExp|Error)$/.test(cname)) wrapProto(obj, cname);
      if (depth >= 3) return;
      for (const k of Object.keys(obj)) { let v; try { v = obj[k]; } catch { continue; } if (v && typeof v === 'object') walk(v, k, depth + 1); }
    };
    if (wrapMethods) walk(g, 'game', 0);
    // Three.js render calls
    const r = g.engine.renderer;
    const origRender = r.render.bind(r);
    // GPU time of each frame's drawing (timer query; results arrive a few frames later)
    const gl = r.getContext();
    const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const gpuPending = []; const gpuByFrame = new Map(); let frameNo = 0, q = null;
    const pollGpu = () => { while (gpuPending.length && gl.getQueryParameter(gpuPending[0][1], gl.QUERY_RESULT_AVAILABLE)) { const [f, qq] = gpuPending.shift(); gpuByFrame.set(f, gl.getQueryParameter(qq, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(qq); } };
    r.render = (sc, cam) => {
      if (tq && !q) { q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); }
      const t = now();
      try { origRender(sc, cam); } finally {
        const k = sc === g.engine.scene ? 'three.render(scene)' : 'three.render(post)'; cost.set(k, (cost.get(k) || 0) + now() - t);
        if (q && sc === g.engine.pixelQuadScene) { gl.endQuery(tq.TIME_ELAPSED_EXT); gpuPending.push([frameNo, q]); q = null; }
      }
    };
    // First-time draws: which object / material / pass combinations are drawn
    // for the first time each frame (a GPU-side first use can stall)
    const drawnBefore = new WeakMap(); let firstDraws = [];
    const origRBD = r.renderBufferDirect;
    r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      const pass = r.getRenderTarget() === null ? 'screen' : (camera.isOrthographicCamera ? 'shadow/post' : 'scene');
      let m = drawnBefore.get(object); if (!m) { m = new Set(); drawnBefore.set(object, m); }
      const key = material.uuid + pass;
      if (!m.has(key)) {
        m.add(key);
        let p = object, path = []; while (p && path.length < 4) { path.unshift(p.name || p.type); p = p.parent; }
        firstDraws.push(`${pass}:${material.type}${material.transparent ? '(t)' : ''}:${path.join('/')}:v${geometry.attributes.position?.count}`);
      }
      return origRBD.call(this, camera, scene, geometry, material, object, group);
    };
    // long browser tasks with script attribution (Long Animation Frames API)
    const loafs = [];
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) loafs.push({ start: e.startTime, dur: e.duration, block: e.blockingDuration, style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, scripts: (e.scripts || []).map((sc) => `${sc.invoker || sc.sourceFunctionName} ${Math.round(sc.duration)}ms`).slice(0, 4) }); })
        .observe({ type: 'long-animation-frame', buffered: false });
    } catch { /* not supported */ }
    const frames = [];
    let last = now(), heapPrev = performance.memory?.usedJSHeapSize ?? 0, progs = r.info.programs.length, tex = r.info.memory.textures, geos = r.info.memory.geometries;
    let total = 0, count = 0, over33 = 0, over50 = 0, over100 = 0;
    let running = true;
    const tick = () => {
      if (!running) return;
      const t = now(); const dt = t - last; last = t;
      const heap = performance.memory?.usedJSHeapSize ?? 0;
      const gcMB = heap < heapPrev ? (heapPrev - heap) / 1048576 : 0; heapPrev = heap;
      const np = r.info.programs.length, nt = r.info.memory.textures, ng = r.info.memory.geometries;
      if (tq) pollGpu();
      frameNo++;
      if (g.gameStarted && !g.jobComplete) {
        total += dt; count++;
        if (dt > 33) over33++; if (dt > 50) over50++; if (dt > 100) over100++;
        if (dt > THRESH) {
          const top = [...cost].filter(([, v]) => v > 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${v.toFixed(1)}`);
          if (!wrapMethods) window.__hitchMark();
          frames.push({ firstDraws: firstDraws.slice(0, 12), nFirst: firstDraws.length, frame: frameNo - 1, t: +g.playTime.toFixed(1), at: Math.round(t), ms: Math.round(dt), gcMB: +gcMB.toFixed(1), newShaders: np - progs, texDelta: nt - tex, geoDelta: ng - geos, grinding: g.isGrinding, top });
        }
      }
      progs = np; tex = nt; geos = ng;
      cost.clear();
      firstDraws = [];
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return {
      finish(log) {
        running = false;
        // what the game was doing around each freeze (messages within 0.5 s)
        const gpuAll = [...gpuByFrame.values()];
        for (const f of frames) {
          // GPU time of the frame drawn just before the gap, and the one after
          f.gpu = [gpuByFrame.get(f.frame - 1), gpuByFrame.get(f.frame)].map((v) => v === undefined ? null : +v.toFixed(1));
          f.near = log.popups.filter((p) => Math.abs(p.t - f.t) < 0.6).map((p) => `${p.kind}:${String(p.text).slice(0, 30)}`).slice(0, 4);
          const lf = loafs.find((l) => f.at >= l.start && f.at <= l.start + l.dur + 20);
          if (lf) f.browser = { block: Math.round(lf.block), styleLayout: Math.round(lf.style), scripts: lf.scripts };
        }
        gpuAll.sort((a, b) => a - b);
        const gpuStats = gpuAll.length ? { avg: +(gpuAll.reduce((a, b) => a + b, 0) / gpuAll.length).toFixed(2), p99: +gpuAll[Math.floor(gpuAll.length * 0.99)].toFixed(1), max: +gpuAll[gpuAll.length - 1].toFixed(1) } : null;
        return { gpu: gpuStats, frames: count, avgMs: +(total / Math.max(1, count)).toFixed(1), over33, over50, over100, all: frames.slice(), worst: [...frames].sort((a, b) => b.ms - a.ms).slice(0, 40) };
      },
    };
  }

  const { JOBS } = await import('/project-rail-grinder/src/ui/JobSelect.ts');
  const meta = await import('/project-rail-grinder/src/game/meta.ts');
  const { stoneGrindX } = await import('/project-rail-grinder/src/game/rules.ts');
  const { CHATTER_PRESSURE } = await import('/project-rail-grinder/src/game/defects.ts');
  const { updateSettings } = await import('/project-rail-grinder/src/core/settings.ts');
  // Independent controls (an experienced player) unless --linked
  updateSettings({ linkedStones: !!linked });
  const job = JOBS[jobIndex];
  // A player who has done a few jobs: every job event is switched on
  if (!first) { const s = meta.loadStats(); s.jobs = Math.max(s.jobs, 4); meta.saveStats(s); }

  const log = { job: job.name, difficulty: first ? 'Tutorial' : job.difficulty, popups: [], sections: [], events: [], trace: [], stuck: 0 };
  const now = () => +g.playTime.toFixed(1);
  const wrap = (obj, name, kind, text) => {
    const orig = obj[name].bind(obj);
    obj[name] = (...a) => { log.popups.push({ t: now(), kind, text: text(...a) }); return orig(...a); };
  };
  wrap(g.floatingScore, 'show', 'float', (t) => t);
  wrap(g.toast, 'show', 'toast', (_i, t) => t);
  wrap(g, 'showCard', 'card', (_k, t) => t);
  wrap(g.radioDispatch, 'say', 'radio', (_f, t) => t.slice(0, 40));
  const origEvent = g.setEvent.bind(g);
  g.setEvent = (t) => { if (t && t !== g.eventText) log.events.push({ t: now(), text: t.slice(0, 50) }); origEvent(t); };

  // ---- Virtual keyboard ----
  const keys = new Set();
  const taps = new Set();
  g.input.isKeyDown = (k) => keys.has(k);
  g.input.wasKeyPressed = (k) => { if (taps.has(k)) { taps.delete(k); return true; } return false; };

  g.engine.timeScale = speed;
  g.jobSelect.hide();
  g.isFirstJob = first;
  if (!first) g.guidedTutorial.setReplay();
  g.currentJob = job;
  g.rebuildForJob(job);
  // Like the real loading screen: wait for the shader warm-up to finish
  await new Promise((r) => setTimeout(r, 300));
  for (let i = 0; i < 600 && g.engine.isCompiling; i++) await new Promise((r) => requestAnimationFrame(r));
  for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
  let stopSteps = null;
  if (!draw) {
    // Same-length steps, as many as fit, no drawing (see DRAW above)
    const e = g.engine;
    e.pacer.next = () => 1 / 60;
    e.renderHold = () => true;
    e.renderer.setAnimationLoop(null);
    let on = true;
    const chan = new MessageChannel(); // (a timer would wait 4 ms between turns)
    chan.port1.onmessage = () => {
      const until = performance.now() + 12;
      while (on && performance.now() < until) e.animate(performance.now());
      if (on) setTimeout(() => chan.port2.postMessage(0), 0); // let the page breathe
    };
    chan.port2.postMessage(0);
    stopSteps = () => { on = false; e.renderer.setAnimationLoop(e.animate.bind(e)); };
  }
  window.__reseed?.();
  document.getElementById('report-start-btn')?.click();
  if (g.guidedTutorial.active) g.guidedTutorial.active = false;

  // Aim error for this player (degrees), fixed per section so it's consistent
  const aimNoise = () => (Math.random() - 0.5) * 2 * (1 - skill) * 8;
  let noise = { left: 0, right: 0 }, noiseSec = -1;
  let cooling = false;
  let locked = -1;
  /** 'approach' = driving to a section's start, 'pass' = grinding through it */
  let mode = 'approach';
  let lastTrace = -9; let lastPos = 0, stillFor = 0, idleSince = -1, idle = 0;
  const secStart = [];
  /** The section the last pass was in (to use "turn around for another pass" on it) */
  let lastPassSec = -1;
  /** Don't ask for an assist again before this playTime (it may have said no) */
  let assistAfter = 0;
  /** Second half of a W double-tap, sent on the next frame */
  let secondTap = false;

  let frames = 0;
  const brain = () => {
    frames++;
    if (!g.gameStarted || g.jobComplete || g.inspectionPass || g.isPaused) return;
    keys.clear();
    if (secondTap) { taps.add('w'); secondTap = false; return; }
    const t = g.track, pos = g.grinderPosition, v = g.grinderSpeed;
    const SEC = 20;
    const secAt = (d) => t.getSectionIndex(d);
    const cur = secAt(pos);
    const startOf = (s) => t.sectionOffset + s * SEC;
    // Slow to a stop. Let go of the keys for the last bit and let the train
    // coast: at 8x speed one frame of W or S changes the speed by 0.7 m/s, so
    // the bot used to rock back and forth across zero, sometimes for minutes
    const brake = () => { if (Math.abs(v) > 0.1 + (5 / 60) * speed) keys.add(v > 0 ? 's' : 'w'); };
    const drive = (target, cap = 10) => {
      const gap = target - pos;
      if (Math.abs(gap) < 0.8) { if (Math.abs(v) > 0.2) brake(); return true; }
      const want = Math.sign(gap) * Math.min(cap, Math.sqrt(Math.abs(gap)) * 2.2);
      if (want > v + 0.3) keys.add('w'); else if (want < v - 0.3) keys.add('s');
      if (Math.abs(gap) > 60 && Math.abs(v) > 6 && cap > 10) keys.add('shift');
      return false;
    };

    // Stuck detection (for the report)
    if (Math.abs(pos - lastPos) < 0.01) stillFor += 1 / 60; else stillFor = 0;
    lastPos = pos;

    const ev = g.eventText || '';
    if (g.playTime - lastTrace > 3) {
      lastTrace = g.playTime;
      const vi0 = t.getSegmentIndex(pos);
      const z = ['left', 'right'].map((r) => (g.worstZonesFor(t.getProfile(vi0, r))[0] || {}));
      log.trace.push(`${now()} wall ${(performance.now() / 1000).toFixed(0)} fr ${frames} pos ${pos.toFixed(0)} sec ${cur} v ${v.toFixed(1)} grind ${g.isGrinding} heat ${g.stoneHeat.toFixed(0)} life ${g.stoneLife.toFixed(0)} ang ${g.stoneAngle.left.toFixed(0)}/${g.stoneAngle.right.toFixed(0)} zones ${z.map((q) => q.centerX?.toFixed(0) + ':' + q.severity?.toFixed(3)).join(' ')} acc ${cur >= 0 ? g.sectionAccuracy?.(cur) ?? '' : ''} ev ${ev.slice(0, 20)}`);
    }
    // Broken rail: stop and wait
    if (ev.includes('WELDING')) return;
    if (ev.includes('BROKEN RAIL AHEAD')) { if (v > 0.1) keys.add('s'); return; }
    // Fire: get a water car beside it and spray
    if (g.fire.active) {
      const want = g.fire.dist + 26; // rear water car at pos − 26
      if (drive(want, 6) && Math.abs(v) < 0.5) keys.add('x');
      return;
    }
    // The autopilot (cruise / back up) is driving: leave it to it
    if (g.grinding.autopilot) return;
    // Machine fault (stuck arm, hot motor): stop and hold Z to repair it
    if (g.session.fault?.active && !g.isGrinding) {
      if (Math.abs(v) > 0.1) { brake(); return; }
      keys.add('z');
      return;
    }
    // Worn stones: stop and change
    if (g.features.wearAndHold && g.stoneLife < 22 && !g.isGrinding) {
      if (Math.abs(v) > 0.1) { brake(); return; }
      keys.add('z');
      return;
    }
    // Revenue train close and lots left: ask for one hold
    const left = g.deadline.secondsLeft;
    if (left !== null && left < 20 && g.holdsUsed < 1 && g.features.wearAndHold
        && g.completedCount < g.sectionCount - 2) taps.add('t');

    // Which section to work on: an emergency first, else the nearest unfinished ahead
    let target = -1;
    if (g.emergency && !g.segmentCompleted[g.emergency.sec] && Math.abs(g.emergency.sec - cur) <= 3) target = g.emergency.sec;
    // Finish the section you started before moving on
    if (target < 0 && locked >= 0 && !g.segmentCompleted[locked]) target = locked;
    if (target < 0) {
      for (let s = Math.max(0, cur); s < g.sectionCount; s++) if (!g.segmentCompleted[s]) { target = s; break; }
      if (target < 0) for (let s = g.sectionCount - 1; s >= 0; s--) if (!g.segmentCompleted[s]) { target = s; break; }
    }
    if (target < 0) return;
    locked = target;
    if (secStart[target] === undefined) secStart[target] = g.playTime;
    // Work crews: under the crew limit (with a margin) while the consist is
    // in or about to reach a work zone, full speed elsewhere (like a decent driver)
    let cap = 30;
    for (const c of g.world.crews?.crews ?? []) {
      const dir = Math.sign(startOf(target) - pos) || 1;
      const front = dir > 0 ? pos + 76 : pos - 50, rear = dir > 0 ? pos - 50 : pos + 76;
      const from = c.dist - 12, to = c.dist + 12;
      if (dir > 0 ? rear > to : rear < from) continue; // already past it
      const until = dir > 0 ? from - front : front - to;
      cap = Math.min(cap, until <= 0 ? 3.0 : Math.sqrt(9 + 2 * 4 * until));
    }

    // Passes: drive to the section start, grind through it (lifting only to
    // cool), turn around at the end and grind back, until it's finished.
    const start = startOf(target), end = start + SEC;
    const dir = g.grinding.direction; // which way the stones cut: 1 or -1
    // (a switch takes up the last 5 m of some sections)
    const sw = g.world.hazards?.onSwitch(end - 2.5);
    const far = sw ? sw.from - 0.5 : end;
    // Turning around: the game lifts and drops the stones by itself
    if (g.grinding.turning) { keys.add(' '); mode = 'pass'; return; }
    if (mode === 'pass' && cur !== target) { mode = 'approach'; lastPassSec = target; }
    if (mode === 'pass' && (dir > 0 ? pos >= far - 0.5 : pos <= start + 0.5)) {
      // End of the pass: grind straight back. Hot stones cool down first
      if (g.stoneHeat > 60) cooling = true;
      if (g.stoneHeat < 45) cooling = false;
      if (cooling) { if (Math.abs(v) > 0.1) brake(); return; }
      if (g.playTime < assistAfter) return;
      if (g.isGrinding) keys.add(' ');
      taps.add('backspace'); assistAfter = g.playTime + 1;
      return;
    }
    if (mode === 'approach') {
      if (g.isGrinding) { // already grinding the right section: carry on. Otherwise let go of SPACE
        if (cur === target) { mode = 'pass'; keys.add(' '); }
        return;
      }
      if (idleSince < 0) idleSince = g.playTime;
      // "There" means the game agrees the stones are in the target section
      // (the old bot could stop 0.1 m short: drive() said "arrived" but the
      // game still said "previous section", and it flipped between approach
      // and pass forever with no keys held)
      const there = cur === target && (pos < start + 3 || (dir < 0 && pos > far - 3 && lastPassSec === target));
      if (there && Math.abs(v) < 0.3) { mode = 'pass'; return; }
      // Use the game's driving assists, like a player would
      if (ASSISTS && !there && Math.abs(v) < 0.5 && g.playTime >= assistAfter) {
        assistAfter = g.playTime + 3;
        if (target === lastPassSec && g.grinding.planTurn(false)?.section === target) { taps.add('backspace'); return; }
        let next = -1;
        for (let s = 0; s < g.sectionCount; s++) if (!g.segmentCompleted[s] && startOf(s) + 0.6 > pos + 0.3) { next = s; break; }
        if (next === target && start > pos + 10) { taps.add('w'); secondTap = true; return; }
      }
      const arrived = drive(start + 1.0, cap);
      // Arrived by drive()'s measure but not in the section yet: creep in
      if (arrived && !there && Math.abs(v) < 0.6) keys.add(pos < start + 0.3 ? 'w' : 's');
      return;
    }
    if (idleSince >= 0) { idle += g.playTime - idleSince; idleSince = -1; }
    if (noiseSec !== target) { noiseSec = target; noise = { left: aimNoise(), right: aimNoise() }; }

    // Aim each stone at its rail's worst hump on this stretch
    const vi = t.getSegmentIndex(pos);
    const tol = g.targetProfile.tolerance;
    let allDone = true, deepest = 0;
    for (const rail of ['left', 'right']) {
      // Only humps (metal to take off): over-ground dips can't be fixed by grinding
      const zones = g.worstZonesFor(t.getProfile(vi, rail)).filter((z) => z.severity > tol);
      const zone = zones[0];
      if (zone) { allDone = false; deepest = Math.max(deepest, zone.severity); }
      const wantAngle = Math.max(-40, Math.min(40, (zone ? zone.centerX : 0) / 0.7 + noise[rail]));
      const ang = g.stoneAngle[rail];
      const up = rail === 'left' ? 'e' : 'u', down = rail === 'left' ? 'q' : 'o';
      if (wantAngle > ang + 1.2) keys.add(up); else if (wantAngle < ang - 1.2) keys.add(down);
      // Pressure: lighter on corrugation, near zero on a finished rail
      const kind = g.sectionKinds[target];
      const wantP = !zone ? 0 : { corrugation: CHATTER_PRESSURE - 8, headCheck: 85, gaugeFace: 80, flatCrown: 30, wear: 50 }[kind] ?? 50;
      const p = g.stonePressure[rail];
      const pu = rail === 'left' ? 'd' : 'l', pd = rail === 'left' ? 'a' : 'j';
      if (wantP > p + 3) keys.add(pu); else if (wantP < p - 3) keys.add(pd);
    }
    void stoneGrindX;
    // Heat: lift at 74%, back down at 45%
    if (g.stoneHeat > 74) cooling = true;
    if (g.stoneHeat < 45) cooling = false;
    // Lift the stones over a switch (they'd strike the points and frog)
    const hz = g.world.hazards;
    const overSwitch = !!hz && (hz.onSwitch(pos) || hz.switchAhead(pos, 0.4, dir));
    // Nothing measurable left here but the section hasn't passed yet (it only
    // checks while the stones are down): lower them, at no pressure, to let it
    const settle = allDone && !cooling && !overSwitch && !g.segmentCompleted[target];
    if (settle) { keys.add(' '); if (v < 1.8) keys.add('w'); }
    else if (allDone || cooling || overSwitch) {
      // Stones up, creep on through this stretch
      if (v * dir < 1.8) keys.add(dir > 0 ? 'w' : 's');
    } else {
      keys.add(' ');
      // Deep humps: slow the grinding speed (more metal per pass); light: speed up
      const wantSpeed = deepest > 0.14 ? 1.1 : deepest > 0.09 ? 1.6 : 2.4;
      if (g.grindSpeedSetting > wantSpeed + 0.1) keys.add('s');
      else if (g.grindSpeedSetting < wantSpeed - 0.1) keys.add('w');
    }
  };
  g.engine.onUpdate(brain);

  // Collect section results as they finish
  const origComplete = g.completeSegment.bind(g);
  g.completeSegment = (i, acc) => {
    origComplete(i, acc);
    log.sections.push({ i, t: now(), took: +(g.playTime - (secStart[i] ?? 0)).toFixed(1),
      // (a section that passes partway through a pass counts that pass too:
      // the game only counts a pass when the stones leave the section)
      passes: g.segmentPasses[i] + (g.isGrinding ? 1 : 0), stars: g.segmentStars[i] });
  };

  // Wait for the results screen
  const report = await new Promise((resolve) => {
    const orig = g.inspectionReport.showCompletionReport.bind(g.inspectionReport);
    g.inspectionReport.showCompletionReport = (r) => { resolve(r); g.inspectionReport.showCompletionReport = orig; return orig(r); };
    const timer = setInterval(() => {
      if (g.playTime > limit) { clearInterval(timer); resolve(null); }
    }, 1000);
  });
  stopSteps?.();
  g.engine.timeScale = 1;
  log.stuck = +stillFor.toFixed(1);
  log.result = report ? {
    time: +report.elapsedTime.toFixed(0), stars: report.stars, grade: report.grade, pay: report.pay,
    contract: report.contractPay, bonus: report.bonusPay, perfects: report.perfects, bestCombo: report.bestCombo,
    rqiBefore: +report.rqiBefore.toFixed(0), rqiAfter: +report.rqiAfter.toFixed(0), missedTrains: report.missedWindows,
  } : { timedOut: true, done: g.completedCount, of: g.sectionCount, time: +g.playTime.toFixed(0) };
  log.driving = +idle.toFixed(0);
  if (hitchLog) log.hitches = hitchLog.finish(log);
  document.getElementById('report-done-btn')?.click();
  return log;
}

/** Summaries the report needs */
function summarise(log) {
  // Noise: most messages started in any 2 s window
  let worst = 0, worstAt = 0;
  for (const p of log.popups) {
    const n = log.popups.filter((q) => q.t >= p.t && q.t < p.t + 2).length;
    if (n > worst) { worst = n; worstAt = p.t; }
  }
  const burst = log.popups.filter((q) => q.t >= worstAt && q.t < worstAt + 2).map((q) => `${q.kind}:${q.text}`);
  const secTimes = log.sections.map((s) => s.took);
  const avg = secTimes.reduce((a, b) => a + b, 0) / Math.max(1, secTimes.length);
  const passes = log.sections.map((s) => s.passes);
  const stars = log.sections.map((s) => s.stars);
  return {
    job: log.job,
    difficulty: log.difficulty,
    result: log.result,
    sections: log.sections.length,
    avgSectionSeconds: +avg.toFixed(1),
    slowestSection: Math.max(0, ...secTimes),
    avgPasses: +(passes.reduce((a, b) => a + b, 0) / Math.max(1, passes.length)).toFixed(2),
    starSpread: [1, 2, 3].map((n) => stars.filter((s) => s === n).length),
    drivingSeconds: log.driving,
    messages: log.popups.length,
    messagesPerMinute: log.result?.time ? +(log.popups.length / (log.result.time / 60)).toFixed(1) : null,
    noisiest2s: { count: worst, at: worstAt, burst },
    events: log.events.length,
  };
}

const results = [];
try {
  await page.goto(url);
  await page.click('#title-screen', { position: { x: 6, y: 200 } });
  await page.waitForFunction(() => !!window.game);
  await page.waitForSelector('#job-tabs', { state: 'visible' });
  for (const j of JOB_IDS) {
    console.log(`Playing job ${j}…`);
    if (CPU_PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
    const log = await page.evaluate(playJob, { jobIndex: j, first: FIRST, skill: SKILL, speed: SPEED, limit: Number(arg("--limit", "1200")), assists: ASSISTS_ON, linked: LINKED, draw: DRAW, hitches: HITCHES, profiling: CPU_PROFILE, hitchMs: Number(arg('--hitch-ms', '50')) });
    if (CPU_PROFILE) {
      const { profile } = await cdp.send('Profiler.stop');
      log.cpu = topFunctions(profile);
      if (log.hitches) {
        const stacks = hitchStacks(profile, log.hitches.all);
        console.log('Inside the slowest frames (CPU samples just before each one):');
        for (const h of stacks.slice(0, 15)) console.log(`  ${h.ms} ms at t=${h.t}s: ${h.top.join(' | ')}`);
        log.hitchStacks = stacks;
      }
      console.log('CPU (self time, excluding idle):\n  ' + log.cpu.self.join('\n  '));
      console.log('CPU (by file):\n  ' + log.cpu.files.join('\n  '));
    }
    const sum = summarise(log);
    sum.gateFails = checkBands(sum);
    console.log(JSON.stringify(sum, null, 1));
    if (log.hitches) {
      const h = log.hitches;
      console.log(`Freezes: ${h.over50} frames over 50 ms, ${h.over100} over 100 ms, ${h.over33} over 33 ms (of ${h.frames}, average ${h.avgMs} ms; GPU ${JSON.stringify(h.gpu)})`);
      for (const f of h.worst.slice(0, 15)) console.log('  ' + JSON.stringify(f));
    }
    results.push({ summary: sum, log });
    // back to a clean menu for the next job
    await page.reload();
    await page.click('#title-screen', { position: { x: 6, y: 200 } });
    await page.waitForFunction(() => !!window.game);
    await page.waitForSelector('#job-tabs', { state: 'visible' });
  }
} finally {
  fs.writeFileSync(path.join(outDir, process.env.PT_OUT || 'report.json'), JSON.stringify({ skill: SKILL, first: FIRST, results, errors }, null, 1));
  console.log(`Errors: ${errors.length ? errors.join('\n') : 'none'}`);
  console.log(`Full log: ${path.join(outDir, process.env.PT_OUT || 'report.json')}`);
  await browser.close();
  await server.close();
}

// ---- Balance gate: one line per job, then fail the run if any band missed ----
if (GATE) {
  console.log('\nBALANCE GATE (skill ' + SKILL + ')');
  let failed = results.length < JOB_IDS.length;
  for (const { summary: s } of results) {
    const r = s.result || {};
    const line = r.timedOut ? 'TIMED OUT'
      : `${(r.time / 60).toFixed(1)} min, ${r.stars}★ ${r.grade}, ${s.avgPasses} passes, RQI ${r.rqiBefore}→${r.rqiAfter}, missed ${r.missedTrains}`;
    console.log(`  ${s.gateFails.length ? 'FAIL' : 'pass'}  [${s.difficulty}] ${s.job}: ${line}`);
    for (const f of s.gateFails) console.log(`          - ${f}`);
    if (s.gateFails.length) failed = true;
  }
  if (results.length < JOB_IDS.length) console.log('  FAIL  not every job finished playing (see errors above)');
  console.log(failed ? 'GATE FAILED' : 'GATE PASSED');
  process.exitCode = failed ? 1 : 0;
}

/** Self time per function and per source file from a CPU profile */
function topFunctions(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map(), files = new Map();
  let total = 0;
  profile.samples.forEach((id, i) => {
    const cf = byId.get(id).callFrame;
    if (cf.functionName === '(idle)' || cf.functionName === '(program)') return;
    const dt = profile.timeDeltas[i] || 0; total += dt;
    const file = cf.url.split('/').pop()?.split('?')[0] || `(${cf.functionName})`;
    const key = `${cf.functionName || '(anon)'} ${file}:${cf.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + dt);
    files.set(file, (files.get(file) || 0) + dt);
  });
  const fmt = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${(100 * v / total).toFixed(1)}% ${k}`);
  return { self: fmt(self, 30), files: fmt(files, 20) };
}

/**
 * For each slow frame: the CPU samples in the frame's time window (it ends
 * where the page called __hitchMark), credited to the nearest game function
 * (from src/) on each sample's stack, plus garbage collection and others.
 */
function hitchStacks(profile, worst) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  // sample times (µs)
  const times = []; let t = profile.startTime;
  for (const d of profile.timeDeltas) { t += d; times.push(t); }
  const name = (cf) => `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()?.split('?')[0]}:${cf.lineNumber + 1}`;
  // marker sample clusters → their start time
  const marks = [];
  profile.samples.forEach((id, i) => {
    if (byId.get(id).callFrame.functionName !== '__hitchMark') return;
    if (!marks.length || times[i] - marks[marks.length - 1].last > 2000) marks.push({ start: times[i], last: times[i] });
    else marks[marks.length - 1].last = times[i];
  });
  // frames were logged in time order before sorting by size: re-sort by time to pair with marks
  const byTime = worst; // already in time order
  const out = [];
  marks.forEach((m, k) => {
    const f = byTime[k]; if (!f) return;
    const from = m.start - f.ms * 1000;
    const credit = new Map(); let total = 0;
    profile.samples.forEach((id, i) => {
      if (times[i] < from || times[i] >= m.start) return;
      const dt = profile.timeDeltas[i] || 0;
      let node = byId.get(id); const leaf = node.callFrame.functionName;
      if (leaf === '(idle)') { credit.set('(idle / waiting)', (credit.get('(idle / waiting)') || 0) + dt); total += dt; return; }
      if (leaf === '(garbage collector)') { credit.set('(garbage collector)', (credit.get('(garbage collector)') || 0) + dt); total += dt; return; }
      // nearest game-source ancestor
      let label = null;
      for (let n = node; n; n = byId.get(parent.get(n.id))) {
        if (/\/src\//.test(n.callFrame.url) && !/Engine\.ts/.test(n.callFrame.url)) { label = name(n.callFrame); break; }
      }
      label ??= leaf ? `(${leaf})` : '(other)';
      credit.set(label, (credit.get(label) || 0) + dt); total += dt;
    });
    out.push({ ms: f.ms, t: f.t, top: [...credit].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${(v / 1000).toFixed(0)}ms`) });
  });
  return out.sort((a, b) => b.ms - a.ms);
}
