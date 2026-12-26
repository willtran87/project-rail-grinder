/**
 * census.mjs - Counts everything the game asks of the computer, scene by scene.
 *
 *   npm run census                         build the game, then count every route
 *   npm run census -- --jobs 0,2           only some routes (indexes into the job menu)
 *   npm run census -- --dir some/build     count a build you already have
 *   npm run census -- --quality low        another graphics preset
 *   npm run census -- --out before.json    where to save (default playtest/census.json)
 *   npm run census -- --top 25             also list the most expensive things drawn
 *   npm run census -- --time night         time of day to count at (default day)
 *
 * WHY THIS AND NOT JUST `npm run perf`: a stopwatch gives different answers when
 * the computer is busy with something else. Counts don't. The same build always
 * makes the same number of draw calls, so two builds can be compared exactly,
 * on any machine, at any moment. Where time matters it uses the processor time
 * the page itself spent ("cpu ms"), not the time on the clock.
 *
 * For each route it opens a fresh page, clicks through the title and the job
 * menu like a player, then counts one second of grinding.
 */

import { build, preview } from 'vite';
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
};
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const JOBS = arg('--jobs', '0,1,2,3,4,5,6').split(',').map(Number);
const QUALITY = arg('--quality', 'high');
const TIME = arg('--time', 'day');
const TOP = Number(arg('--top', '0'));
const PORT = Number(arg('--port', '5196'));
const OUT = path.resolve(root, arg('--out', 'playtest/census.json'));
let dir = arg('--dir', '');
if (!dir) {
  dir = path.join(root, 'playtest', 'census-build');
  await build({ root, logLevel: 'error', build: { outDir: dir, emptyOutDir: true } });
}

/** Runs in the page before the game does: count what is sent to the graphics card */
function countEverything({ quality }) {
  // The same "random" numbers every time, so every run builds the same scenery
  let a = 12345;
  Math.random = () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  localStorage.setItem('staying-on-track:career-stats-v1', JSON.stringify({ jobs: 6 }));
  localStorage.setItem('staying-on-track:quality', JSON.stringify(quality));
  localStorage.setItem('staying-on-track:quality-manual', 'true');

  const c = (window.__count = {
    draws: 0, tris: 0, uniforms: 0, programs: 0, textures: 0, attribs: 0, states: 0,
    shadersLinked: 0, bufferKB: 0, textureMP: 0, updateKB: 0, canvases: 0, canvasMP: 0,
    byTarget: {}, longTasks: [],
  });
  let target = 'screen';
  const P = WebGL2RenderingContext.prototype;
  const hook = (n, f) => {
    const o = P[n];
    if (!o) return;
    P[n] = function (...x) { f.apply(this, x); return o.apply(this, x); };
  };
  const drew = (n) => { c.draws++; c.tris += n / 3; const t = (c.byTarget[target] ??= [0, 0]); t[0]++; t[1] += n / 3; };
  hook('drawElements', (m, n) => drew(m === 4 ? n : 0));
  hook('drawArrays', (m, s, n) => drew(m === 4 ? n : 0));
  hook('drawElementsInstanced', (m, n, t, o, i) => drew(m === 4 ? n * i : 0));
  hook('drawArraysInstanced', (m, s, n, i) => drew(m === 4 ? n * i : 0));
  for (const n of Object.getOwnPropertyNames(P)) {
    if (/^uniform(\d|Matrix|Block)/.test(n)) hook(n, () => { c.uniforms++; });
    if (/^(enable|disable|blend|depth|cull|frontFace|polygonOffset|colorMask|stencil)/.test(n)) hook(n, () => { c.states++; });
  }
  hook('useProgram', () => { c.programs++; });
  hook('bindTexture', () => { c.textures++; });
  hook('bindVertexArray', () => { c.attribs++; });
  hook('linkProgram', () => { c.shadersLinked++; });
  hook('bufferData', (t, d) => { c.bufferKB += (typeof d === 'number' ? d : d?.byteLength ?? 0) / 1024; });
  hook('bufferSubData', (t, o, d, from, n) => { c.updateKB += (n ? n * d.BYTES_PER_ELEMENT : d?.byteLength ?? 0) / 1024; });
  hook('texStorage2D', (t, l, f, w, h) => { c.textureMP += (w * h) / 1e6; });
  hook('bindFramebuffer', (t, f) => { target = f ? 'off' : 'screen'; });
  const canvas2d = HTMLCanvasElement.prototype.getContext;
  const seen = new WeakSet();
  HTMLCanvasElement.prototype.getContext = function (kind, ...x) {
    if (kind === '2d' && !seen.has(this)) { seen.add(this); c.canvases++; c.canvasMP += (this.width * this.height) / 1e6; }
    return canvas2d.call(this, kind, ...x);
  };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) c.longTasks.push(Math.round(e.duration)); })
    .observe({ type: 'longtask', buffered: true });
}

/** Runs in the page: what is in the 3D scene right now? */
function describeScene() {
  const g = window.game;
  const scene = g.engine.scene;
  const out = {
    objects: 0, moving: 0, meshes: 0, instanced: 0, casters: 0, vertices: 0, triangles: 0, notIndexed: 0,
    wasteful: [], materials: {}, lights: {}, geometries: g.engine.renderer.info.memory.geometries,
    textures: g.engine.renderer.info.memory.textures, shaders: g.engine.renderer.info.programs.length,
  };
  const mats = new Set();
  const geos = new Set();
  scene.traverse((o) => {
    out.objects++;
    if (o.matrixAutoUpdate) out.moving++;
    if (o.isLight) {
      const k = o.type.replace('Light', '');
      const l = (out.lights[k] ??= { shown: 0, off: 0 });
      let vis = true;
      for (let p = o; p; p = p.parent) vis &&= p.visible;
      if (vis) { l.shown++; if (o.intensity === 0) l.off++; }
    }
    if (!o.isMesh) return;
    out.meshes++;
    if (o.isInstancedMesh) out.instanced++;
    if (o.castShadow) out.casters++;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m);
    const geo = o.geometry;
    const pos = geo.attributes.position;
    if (!pos || geos.has(geo)) return;
    geos.add(geo);
    out.vertices += pos.count;
    out.triangles += (geo.index ? geo.index.count : pos.count) / 3;
    if (!geo.index) {
      out.notIndexed += pos.count;
      if (pos.count > 3000) out.wasteful.push([o.name || o.parent?.name || o.type, pos.count]);
    }
  });
  for (const m of mats) out.materials[m.type] = (out.materials[m.type] ?? 0) + 1;
  out.wasteful.sort((x, y) => y[1] - x[1]);
  return out;
}

/** Runs in the page: list one frame's draw calls, dearest first */
async function listDraws(top) {
  const g = window.game;
  const r = g.engine.renderer;
  const rows = {};
  const real = r.renderBufferDirect;
  const frames = 4;
  const owners = Object.entries(g.world).concat(Object.entries(g));
  r.renderBufferDirect = function (cam, sc, geo, mat, obj, grp) {
    const isScene = sc?.isScene === true && sc === g.engine.scene;
    const pass = isScene ? 'scene ' : obj.castShadow && !sc?.isScene ? 'shadow' : 'post  ';
    let chain = obj;
    while (chain.parent && !chain.parent.isScene) chain = chain.parent;
    const owner = owners.find(([, v]) => v && (v === chain || v.group === chain || v.mesh === chain || v.adjacentTrack === chain || v.sprayObject === chain))?.[0]
      ?? (chain.name || `child ${g.engine.scene.children.indexOf(chain)}`);
    const k = `${pass} | ${owner} | ${obj.name || obj.type} | ${mat.type.replace('Mesh', '').replace('Material', '')}${mat.transparent ? ' see-through' : ''}`;
    const row = (rows[k] ??= { n: 0, tris: 0 });
    row.n++;
    const n = geo.index ? geo.index.count : geo.attributes.position?.count ?? 0;
    row.tris += (Math.min(n, geo.drawRange.count) / 3) * (obj.isInstancedMesh ? obj.count : 1);
    return real.call(this, cam, sc, geo, mat, obj, grp);
  };
  for (let i = 0; i < frames; i++) await new Promise((d) => requestAnimationFrame(d));
  r.renderBufferDirect = real;
  return Object.entries(rows)
    .map(([k, v]) => [k, v.n / frames, Math.round(v.tris / frames)])
    .sort((x, y) => y[1] - x[1] || y[2] - x[2]).slice(0, top);
}

const server = await preview({ root, build: { outDir: dir }, preview: { port: PORT, strictPort: true }, logLevel: 'error' });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--js-flags=--expose-gc'],
});

/** Processor time (ms) the page's main thread has used, all of it and in scripts */
async function cpu(cdp) {
  const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  return { all: m.TaskDuration * 1000, script: m.ScriptDuration * 1000 };
}

const results = [];
for (const job of JOBS) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  await page.addInitScript(countEverything, { quality: QUALITY });
  const count = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__count)));

  // Title
  await page.goto(`http://localhost:${PORT}/project-rail-grinder/?unlock`);
  await page.waitForFunction(() => document.body.classList.contains('booted'));
  const title = { cpuMs: (await cpu(cdp)).all };
  await page.waitForTimeout(600);

  // Job menu
  const menuFrom = await cpu(cdp);
  await page.mouse.click(8, 1070);
  const card = page.locator('.job-card[data-locked="no"]').nth(job);
  await card.waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForFunction(() => window.game?.grinder && !window.game.engine.isCompiling && window.game.hudReady, null, { timeout: 60000 });
  const menuCount = await count();
  const menu = { cpuMs: (await cpu(cdp)).all - menuFrom.all, shaders: menuCount.shadersLinked, longest: Math.max(0, ...menuCount.longTasks) };

  // Load the job
  await page.evaluate(() => { window.__count.longTasks.length = 0; });
  const loadFrom = await cpu(cdp);
  const clock = Date.now();
  await card.click();
  await page.locator('#report-start-btn').waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForFunction(() => !window.game.loading, null, { timeout: 60000 });
  const loadedCount = await count();
  const load = {
    clockMs: Date.now() - clock, cpuMs: (await cpu(cdp)).all - loadFrom.all,
    // (a "freeze" is anything that keeps the page busy for over 50 ms at a stretch)
    longest: Math.max(0, ...loadedCount.longTasks), freezes: loadedCount.longTasks, frozenMs: loadedCount.longTasks.reduce((a, b) => a + b, 0),
    shaders: loadedCount.shadersLinked,
    modelsMB: loadedCount.bufferKB / 1024, texturesMP: loadedCount.textureMP, canvases: loadedCount.canvases, canvasMP: loadedCount.canvasMP,
  };

  // Play: grind for a moment, then count one second
  await page.locator('#report-start-btn').click();
  await page.waitForTimeout(1200);
  await page.evaluate(async (time) => {
    const g = window.game;
    g.dayNight.autoAdvance = false;
    g.dayNight.setTime(time);
    const held = new Set(['w']);
    g.input.isKeyDown = (k) => held.has(k);
    await new Promise((r) => setTimeout(r, 1500));
    held.clear(); held.add(' ');
    await new Promise((r) => setTimeout(r, 2000));
  }, TIME);
  const from = await count();
  const cpuFrom = await cpu(cdp);
  const frames = await page.evaluate(() => new Promise((done) => {
    let n = 0; const until = performance.now() + 2500;
    const tick = () => { n++; if (performance.now() < until) requestAnimationFrame(tick); else done(n); };
    requestAnimationFrame(tick);
  }));
  const to = await count();
  const cpuTo = await cpu(cdp);
  const per = (k) => (to[k] - from[k]) / frames;
  const target = (t, i) => ((to.byTarget[t]?.[i] ?? 0) - (from.byTarget[t]?.[i] ?? 0)) / frames;
  const play = {
    draws: per('draws'), ktris: per('tris') / 1000, uniforms: per('uniforms'), programSwitches: per('programs'),
    textureBinds: per('textures'), vertexBinds: per('attribs'), stateCalls: per('states'), updateKB: per('updateKB'),
    newShaders: to.shadersLinked - loadedCount.shadersLinked, offscreenDraws: target('off', 0),
    cpuMs: (cpuTo.all - cpuFrom.all) / frames, scriptMs: (cpuTo.script - cpuFrom.script) / frames, frames,
  };
  const draws = await page.evaluate(listDraws, 1000);
  const pass = (name) => draws.filter((d) => d[0].startsWith(name)).reduce((s, d) => [s[0] + d[1], s[1] + d[2]], [0, 0]);
  play.shadowDraws = pass('shadow')[0]; play.shadowKtris = pass('shadow')[1] / 1000;
  play.sceneDraws = pass('scene')[0]; play.sceneKtris = pass('scene')[1] / 1000;
  const scene = await page.evaluate(describeScene);
  const name = await page.evaluate(() => window.game.currentJob.name);
  results.push({ job, name, title, menu, load, play, scene, draws, errors });

  const f = (x, d = 0) => (+x).toFixed(d);
  console.log(`\n== ${job} ${name} (${QUALITY}, ${TIME})`);
  console.log(`  frame   draws ${f(play.draws)} (scene ${f(play.sceneDraws)}, shadow ${f(play.shadowDraws)}), triangles ${f(play.ktris)}k (shadow ${f(play.shadowKtris)}k), settings sent ${f(play.uniforms)}, shader switches ${f(play.programSwitches)}, texture binds ${f(play.textureBinds)}, uploads ${f(play.updateKB)} KB, new shaders ${play.newShaders}, cpu ${f(play.cpuMs, 2)} ms (script ${f(play.scriptMs, 2)})`);
  console.log(`  scene   objects ${scene.objects} (${scene.moving} re-placed every frame), meshes ${scene.meshes} (${scene.instanced} instanced, ${scene.casters} cast shadows), vertices ${f(scene.vertices / 1000)}k for ${f(scene.triangles / 1000)}k triangles (${f(scene.notIndexed / 1000)}k not indexed)`);
  console.log(`  looks   ${Object.entries(scene.materials).map(([k, v]) => `${k} ${v}`).join(', ')}; shaders ${scene.shaders}; textures ${scene.textures}; lights ${Object.entries(scene.lights).map(([k, v]) => `${k} ${v.shown} (${v.off} at zero)`).join(', ')}`);
  console.log(`  load    ${f(load.clockMs)} ms, longest freeze ${load.longest} ms, frozen in all ${load.frozenMs} ms (${load.freezes.join('+') || 'never'}), cpu ${f(load.cpuMs)} ms, models ${f(load.modelsMB, 1)} MB, textures ${f(load.texturesMP, 1)} MP, canvases ${load.canvases} (${f(load.canvasMP, 1)} MP), shaders ${load.shaders} (menu ${menu.shaders})`);
  if (scene.wasteful.length) console.log(`  not indexed: ${scene.wasteful.slice(0, 12).map(([n, v]) => `${n} ${v}`).join(', ')}`);
  for (const [k, n, t] of draws.slice(0, TOP)) console.log(`    ${f(n, 1).padStart(5)} draws ${String(t).padStart(7)} tris  ${k}`);
  if (errors.length) console.log('  ERRORS', errors);
  await page.close();
}

// The files a player downloads
const files = fs.readdirSync(path.join(dir, 'assets')).map((f) => [f.replace(/-[\w-]{8}\./, '.'), fs.statSync(path.join(dir, 'assets', f)).size]);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ quality: QUALITY, time: TIME, files, results }, null, 1));
console.log(`\nfiles   ${files.map(([f, n]) => `${f} ${(n / 1024).toFixed(0)} KB`).join(', ')}\nsaved ${OUT}`);
await browser.close();
server.httpServer.close();
process.exit(0);
