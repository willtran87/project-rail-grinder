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
  for a web game, and splitting it would only save a little on first load.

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
