# Performance pass

How the game was measured, what was slow, and what was done about it.
Measure again any time with `npm run perf` (see `scripts/perf.mjs`).

## How it was measured

`scripts/perf.mjs` loads every route in headless Chromium (real GPU through
ANGLE/D3D11, 1280×720), drives and grinds for 8 seconds, and records:

- **Frame time:** the average, plus the slowest 1% of frames (stutters).
- **CPU time:** split into game logic ("update") and Three.js preparing the
  draw calls ("render CPU").
- **GPU time:** from a GPU timer query.
- **Scene size:** draw calls, triangles, and live geometries, textures and
  shader programs.
- **Memory:** heap size, and garbage made per second.
- **Load time:** how long each route takes to build and to finish compiling
  its shaders.
- **Leak check:** the same job is rebuilt four times to look for leaks.

`--profile` adds a CPU profile of the hottest functions.

## What the numbers said (before)

| | Typical |
|---|---|
| Frame | 4–5 ms (200+ fps) on the dev PC; slowest 1% of frames 8–12 ms |
| Game logic (update) | 0.6–0.9 ms |
| Render CPU | 2.5–3.2 ms |
| GPU | ~0.35 ms |
| Draw calls | 150–175 |
| Triangles | 300–420k |
| Garbage | 27–30 MB/s |
| Rebuild leak | none (geometries, textures and heap stay flat) |

**The GPU is not the bottleneck.** The scene is drawn at low resolution for
the pixel-art look, so even shadows and bloom cost the GPU very little.

**The CPU work of sending draw calls is the bottleneck.** On a weaker laptop
or phone that 2.5–3 ms of render CPU becomes 8–12 ms, and that is what drops
frames. The Low preset barely helps today: it still has ~145 draw calls.

**Most of the garbage comes from inside Three.js,** and it grows with the
number of draw calls. That causes the 8–12 ms stutters.

## The list

| # | Item | Why | Status |
|---|---|---|---|
| 1 | Profiling script `npm run perf` (frame, CPU split, GPU timer, draws, garbage, load, leak check, `--profile`) | Make every change below measurable | done |
| 2 | Give instanced shadow casters their own shadow material (`core/shadowDepth.ts`) | Three.js shared one shadow material between instanced and plain meshes (and instanced meshes with and without per-copy colours), so it re-checked the shader setup ~4×/frame | **done:** re-checks 4/frame → 0; garbage per frame −12% (137 → 120 KB). Replaces an earlier partial fix in WorldBuilder |
| 3 | Draw the consist through one `BatchedMesh` per material | The train was 61 of ~165 draw calls (9 articulated cars × ~7 materials) | **tried, reverted:** draw calls 170 → 129, but render CPU was no better in A/B runs (each batch re-uploads its matrix texture every frame) and garbage rose ~25%. Not worth the complexity |
| 4 | Stop recomputing the matrices of scenery that never moves (`freezeStatic` in WorldBuilder: environment, structures, track, track detail, ocean, adjacent track) | Hundreds of scenery objects had their world matrix rebuilt every frame | **done.** Too small to show up in the frame time on the dev PC, but it is free. Landmarks are left alone because the crossing gates and windmill move |
| 5 | No shader compiling when play starts | The bystanders were only built on their first update, after the job's shader warm-up, so their shaders compiled on the first frame of play (a hitch). They are now built once the terrain exists, before the warm-up. Their flash timing also has its own random numbers, so it no longer shifts the seeded scenery | **done:** new shader programs during play 2 → 0 |
| 6 | Automatic quality (`core/autoQuality.ts`) | Weak machines get playable frame rates without the player knowing about the G key | **done:** first-time players on phones, tablets, ≤4-core or ≤4 GB machines start on Medium. During play, 4 s averaging under ~45 fps steps down one preset (High → Medium → Low; never up, 6 s settle between steps) with a message. Pressing G makes the choice the player's own, and auto stops for good. Off in automated test runs. 7 unit tests |
| 7 | Make Low cheaper on the CPU | Low has only ~13% fewer draw calls than High | **looked at, left:** the draws Low still makes are the visible world itself (train, scenery, track). Cutting more means visibly removing things. Low's real savings are on the GPU (no shadow map, no bloom, bigger pixels), which is what phones need |
| 8 | Re-measure, update this file, and keep `npm run perf` as the regression check | | **done** (below) |

### Looked at and left alone

- **Game-logic garbage:** the game's own per-frame allocations are already
  small (under 1 MB/s together). The update loop already reuses temporary
  objects, throttles mesh rebuilds and canvas redraws, and only writes DOM
  text when it changes.
- **GPU work** (triangles, shadows, bloom): ~0.3 ms a frame at the game's low
  render resolution. Cutting triangles would cost looks for no measurable gain.
- **Memory leaks:** none found across job reloads.
- **Download size:** ~340 KB gzipped (Three.js about half). That is reasonable
  for a web game. (Splitting it was left out here as "only a little" gain.
  Round 3 did it after all: the title screen no longer waits for any of it.)

## Results (all 7 routes, High, same machine, profiler off)

| | Before | After |
|---|---|---|
| Garbage per frame | 127 KB | 111 KB (−13%) |
| Shader re-checks per frame | ~4 | 0 |
| Shaders compiled during play | 2 | 0 |
| Frame / render CPU / update | 2.7 / 1.65 / 0.43 ms | 2.8 / 1.75 / 0.43 ms (within run-to-run noise) |
| Rebuild leak | none | none |

The dev PC is fast enough that CPU time per frame doesn't move measurably.
The changes that matter for real players are:

- **Fewer garbage-collection stutters,** because there is less garbage.
- **No hitch when a job starts.**
- **Automatic quality,** which helps exactly the machines that struggle.

The screenshot check (`npm run visual`) still varies a little between runs
on some scenes (rain, the city), and it did before this pass too.

## Remaining garbage

About half of what is left comes from inside Three.js: it sends each value
to the GPU (matrices, colours) through calls that box numbers into new
objects. The cost grows with the number of draw calls and with how many
values each draw sends. The game's own code makes under 1 MB/s.

## Round 2: freezes ("the game still freezes a lot")

**How it was measured:** `npm run playtest -- --hitches` logs every frame over
50 ms (`--hitch-ms` changes the limit) and what ran inside it. Add
`--cpu-slowdown 4` to act like a slower laptop, and `--cpu-profile` to get CPU
samples for each slow frame instead of timing wrappers.

**What we found (4× slower CPU):**
- the first second of play froze for 250–330 ms
- models further down the line were sent to the graphics card the first time
  they came into view, which gave 100+ ms freezes mid-run
- the two rail profile panels redrew every frame with lots of canvas text
- traffic regrowth reshaped the whole track in a single frame (about 100 ms
  every 50 s)

**Fixes:**
1. `Engine.warmDraw` switches off-screen culling off for its one hidden draw,
   so every model is uploaded behind the loading screen.
2. The profile panels and the track map are drawn once during loading.
3. Profile panels redraw at most 30 times a second, and only 15 when just the
   pulse animation moves. The legend is baked into the cached grid image, and
   the bottom line's text layout is reused while its text stays the same.
4. Regrowth works through 6 rail pieces per frame
   (`JobSession.startRegrow` / `stepRegrow`).

**Result (prairie job, 4× slower CPU, with the CPU profiler on):**

| | before | after |
|---|---|---|
| frames over 50 ms | 738 | 526 |
| average frame | 45.6 ms | 40.7 ms |
| profile panel CPU share | 7.9% | 6.6% |

At normal speed on this PC, two jobs ran about 7,300 frames each, with 3 and
0 frames over 50 ms.

**What's still there:**
- About half of the CPU on a slow machine goes to Three.js preparing about 160
  draw calls a frame. The Low preset helps.
- The first 2–3 frames of play are still slow on a slow CPU.
- The hit-stop and slow-motion when a section is finished are on purpose. They
  are switched off by the Reduced motion setting.

## Round 3: smoothness ("feels bad for how little is going on")

**How it was measured:** `npm run feel` plays the finished build in a full
browser at 2560×1440 and 60 Hz, with real clicks, and reads Chrome's own
trace. That shows what `npm run perf` can't: frames shown late, uneven motion,
and the browser's work on the HUD.

**What we found:**
- Average speed was fine (about 6 ms of work in a 16.7 ms frame). What felt bad was *when*
  things happened.
- Each frame's time step was measured when the code ran, not when the screen
  refreshed, so the train moved in uneven steps even at a steady 60 fps.
- Camera shake used a new random offset every frame: a buzz, not a shake.
- 70-100 ms freezes just after START and as grinding began were the *browser*
  building shaders of its own, the first time it drew each kind of HUD panel.
- Turning quality down with G (or automatically) recompiled ~50 shaders
  mid-job, on exactly the machines that were already struggling. Each new job
  recompiled 26 it had only just thrown away.

**Fixes:**
1. `core/framePacing.ts`: time steps come from the screen's refresh times. A frame
   cap draws every Nth refresh, so it stays even on 120/144 Hz screens.
2. `ui/warmHud.ts`: every HUD part is drawn once, unseen, while the job menu
   is up.
3. `Engine.keepShaders`, `gpuFinished`, `setShadows`: shaders are kept between
   jobs, the loading screen waits until the graphics card is really done, and
   shadows can be turned off mid-job without recompiling.
4. HUD readouts are written together ~15 times a second. The rail profiles and
   the track map are drawn off the page, then copied over. Pulsing glows
   animate opacity, not the shadow.
5. The camera shake is a smooth wobble that fades out.
6. The game is split into `title`, `three`, `world`, `ui` and `game` files
   (`chunkFor` in `vite.config.ts`).

**Result (prairie job, High, 10 s of driving and grinding; 3 runs before, 4 after;
Blender was using the same graphics card):**

| | before | after |
|---|---|---|
| worst frame | 100-117 ms | 33-50 ms |
| late frames (of ~600) | 7, 7, 57 | 1, 5, 9, 23 |
| uneven motion, typical / worst 5% | 1.2-1.8% / 13-44% | 0% / 0% |
| camera jitter while grinding | 19-22 mm | 4 mm |
| browser's work on the HUD, per frame | 0.9 ms | 0.5 ms |
| shaders compiled when quality drops to Low | 48-54 | 0 |
| shaders compiled for a second job | 26-27 | 1-2 |
| code downloaded before the title shows (zipped) | ~340 KB | ~24 KB |
| first job's loading screen | 1.6-1.7 s | 1.6-1.7 s |

**What's still there:**
- A 4x slower CPU still runs High at about 13 fps, before and after. Nearly
  all of that is Three.js preparing ~170 draw calls. The Low preset helps.
- One browser stall of ~25 ms is left the first time the heat readout changes.
- `npm run visual` used to fail on the prairie and rain scenes now and then, because the
  scenery landed differently each run. It now restarts the random numbers before each scene.

**The play-test bot** got one fix: at 8x speed it could rock back and forth
for minutes instead of stopping (one frame of braking overshot zero). The old
uneven time steps shook it loose by luck. It now lets go and coasts to a stop. With the
same bot, old and new code play alike. The gate still misses a limit by a little
on some runs, with the old code as well.

## Round 4: the art round (December 2026)

New sky, light, plants, train paint, menus and title picture (see "Art Style" in
`src/README.md`). What it costs, measured against the end of Round 3 (High, 1920x1080):

| | Round 3 | with the new art |
|---|---|---|
| graphics card time per frame, prairie (middle value) | 2.9 ms | 3.2 ms |
| graphics card time per frame, forest (middle value) | 3.7 ms | 4.0 ms |
| page's real processor time per frame, prairie (2 comparisons) | 14.4, 14.9 ms | 14.5, 14.7 ms |
| page's real processor time per frame, forest | 11.2 ms | 10.0 ms |
| draw calls | 168-171 | 163-166 |
| uneven motion | 0% | 0% |
| shaders compiled during play | 0 | 0 |

A frame at 60 fps has 16.7 ms, so about 0.3 ms more is safe. How it stays cheap:
- Shading on plants and rocks is painted into their corners once, not worked out per pixel.
- All grass is one draw call, all bushes another, and so on.
- Outlines are part of the one full-screen pass the game already had. Low turns them off.
- Menu pictures are painted once and kept. The title picture runs at 30 fps and stops
  completely when the title closes.

**Measuring fairly on a busy computer.** With other programs using every core, single
`npm run feel` runs of either build can show a rough patch. On a computer with two
processors, a page can even be 1.5x slower for a whole run because of where Windows put it.
Open both builds, switch between them every 2 seconds, and compare the processor time each
page really used (`SystemInfo.getProcessInfo` in the browser's debugging protocol).
