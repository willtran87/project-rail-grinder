# Source Architecture

## Directory Structure

```
src/
├── main.ts                  # Entry point — save upgrade, title screen (+ TitleMenu) → Game
├── version.ts               # Version number (from package.json via vite.config.ts) + "What's new" text
├── Game.ts                  # Main game class — builds the systems, runs the frame loop (orchestrator)
├── session/                 # The work of a job, split out of Game.ts (each gets the Game)
│   ├── WorldBuilder.ts      # Builds/disposes the per-job world; sky, weather looks, tunnels each frame
│   ├── JobSession.ts        # Per-job state: sections, passes, stars, slow orders, combo, bonuses, job setup
│   ├── EventDirector.ts     # Job events: crews, broken rail, fires, faults, stones, emergencies, photos
│   ├── GrindingController.ts # Driving, stone controls, removing metal, passes, profile displays
│   ├── HudController.ts     # HUD readouts, event pill, cards, coach, captions, hints, loading tip, prompt bar, HUD layers
│   ├── hudLayers.ts         # Which HUD readouts a player sees, staged with the lessons (first job: speed, profile, NEXT)
│   ├── NextMarker.ts        # The floating NEXT flag in the world (one sprite) at the next section's start
│   ├── starReasons.ts       # Why the results lost stars ("−1★: train delayed at 4:12") + one tip
│   ├── JobResults.ts        # Inspection pass, vista, results screen, pay and career bookkeeping
│   ├── Moments.ts           # The "more fun" layer (game.moments): runs the four below + map planning
│   ├── BlockChimes.ts       # A bell + spark flare for each 5 m block that reaches target (climbs the scale)
│   ├── Groove.ts            # "In the groove" after ~5 s on target: gold sparks, music layer, closer camera
│   ├── SetPieceDirector.ts  # Plays each route's hand-made set pieces (radio line, time of day, 3★ bonus)
│   ├── Celebrations.ts      # Section done: slow-order sign pulled, crews wave, freight toots past
│   ├── GhostReplay.ts       # "Watch best run": the saved ghost replayed with the director camera
│   └── OpeningCinematic.ts  # The opening film: builds its world, then moves camera, trains and sky (game.opening)
├── core/
│   ├── Engine.ts            # Three.js renderer, scene, camera, pixel-art pipeline
│   ├── InputManager.ts      # Keyboard and mouse state tracking
│   ├── EventBus.ts          # Simple pub/sub for decoupled communication
│   ├── CameraController.ts  # Camera views (1-6, 6 = director cuts), shake, punch, inspection + vista
│   ├── settings.ts          # Player settings (volumes, accessibility, grind mode, keymap…) + change events
│   ├── keymap.ts            # Rebindable keys: physical key → action lookup, presets
│   ├── storage.ts           # Safe localStorage wrapper (never throws) + save export/import + save version
│   ├── migrate.ts           # SAVE_VERSION and the steps that upgrade old saves (pure, tested)
│   ├── startup.ts           # Imported first by main.ts: upgrades the save before anything reads it
│   ├── viewDistance.ts      # How far the camera draws (further in the closing shot)
│   ├── quality.ts           # Graphics quality presets (key G)
│   ├── bakeStatic.ts        # Merges a model's fixed parts into one mesh per material
│   ├── movingParts.ts       # Merges a model WITH its moving parts: one mesh per material, parts moved in the shader
│   ├── inView.ts            # Only sends the scenery in view (grass, trees, ties, rails, ground) to the graphics card
│   ├── weld.ts              # Stores corners that triangles share only once
│   ├── shadowDepth.ts       # A shadow material per kind of mesh, and the shadow-only layer
│   ├── slices.ts            # Long jobs a little at a time (function* + yield), so loading never freezes the page
│   ├── shaderWarmUp.ts      # Gets every shader and model onto the graphics card while loading
│   ├── framePacing.ts       # Even time steps: matches game time to the screen's refresh rhythm
│   ├── performance.test.ts  # Tests for the merging, batched rails and track lookup
│   └── dispose.ts           # Frees GPU memory of discarded scene objects
├── game/                    # Pure game logic — no Three.js/DOM, fully unit-tested
│   ├── rules.ts             # ALL tuning numbers + scoring formulas (rebalance here)
│   ├── sectionMetrics.ts    # Accuracy/deviation of a whole 20m section
│   ├── progress.ts          # Personal bests per job (saved in localStorage)
│   ├── career.ts            # Money, upgrades, unlocks (career mode)
│   ├── defects.ts           # The five damage kinds, seeded per job and region
│   ├── scoring.ts           # Perfect pass, combo multiplier, section bonus, job grade
│   ├── routes.ts            # Generated routes: random contracts + the daily contract
│   ├── meta.ts              # Grades/medals, route condition, ghost, leaderboard, stats, liveries
│   ├── achievements.ts      # 18 achievements and their checks
│   ├── story.ts             # Dispatcher story beats by career progress
│   ├── openingPlan.ts       # The opening film's script: shots, words, light and trains, timed in bars of music
│   ├── openingSeen.ts       # Whether the opening should play (first start, or asked for)
│   ├── lessons.ts           # Staged tutorial: one new mechanic per early job
│   ├── depth.ts             # Track classes, curves, stone grades, grind plan, weather, regrowth, emergencies, long haul
│   ├── engage.ts            # Modifiers, weekly challenge, ranks, depot, museum, photo challenges, login, savers, next goal
│   ├── ops.ts               # Customers, mid-job stone grades, mirror finish, machine faults, hazard numbers
│   ├── coach.ts             # Live coaching tips that retire once learned
│   ├── loop.ts              # Seasonal events, route mastery, route codes, bounties, badges, weekly ladder, custom paint
│   ├── goals.ts             # Three optional goals per contract (pre-job report → results bonus)
│   ├── grand.ts             # The ending: the Grand Contract (3 hand-made shifts) + Marge's sign-off
│   ├── flow.ts              # "In the groove" timing: 5 s on target to enter, short grace to leave
│   ├── blockStreak.ts       # Block chime chain: strength 0.5..1.5, one bell per frame, gap between bells
│   ├── turning.ts           # Grinding both ways: which way the stones cut, what the turn-around key does, what counts as a pass
│   ├── planning.ts          # Map planning: chosen NEXT target, section ETA vs the train, celebration freight rate
│   ├── setPieces.ts         # DATA: 2-3 hand-made set pieces per built-in route, and where they go
│   └── *.test.ts            # Tests for the above (npm test)
├── rail/
│   ├── RailProfile.ts       # 2D cross-section curve — the core data model
│   ├── RailSegment.ts       # One 5 m stretch of rail: visual state (rust → steel, hot, flash)
│   ├── RailBatch.ts         # Draws every rail segment as ONE mesh (+ one for running bands)
│   ├── RailTrack.ts         # Curved spline track with segments, ties, ballast (and the line running on past the job: RUN_ON)
│   ├── *.test.ts            # Unit tests for profile math and section layout (npm test)
│   └── ProfileRenderer.ts   # 2D canvas overlay drawing the profile curves
├── world/
│   ├── RailGrinder.ts       # 9-car grinding consist with detailed geometry
│   ├── PassingTrain.ts      # Freight trains on the adjacent track, both ways + InstancedMesh track
│   ├── RevenueTrainDeadline.ts # Revenue-train countdown + missed-window penalty
│   ├── Environment.ts       # Trees, rocks, grass, terrain, mountains, stars
│   ├── DayNightCycle.ts     # Time-of-day presets: sky, fog, light, colour grade, bloom
│   ├── SkyDome.ts           # Painted sky shader: three-colour gradient, cartoon clouds, sun/moon, stars
│   ├── plants.ts            # Shapes and colours of trees, bushes, rocks, grass and flowers, per route
│   ├── GroundMist.ts        # Drifting low haze, clear near the grinder
│   ├── Ocean.ts             # Coast job: wave shader sea + beach following the track
│   ├── SlowOrderSigns.ts    # Yellow speed boards that flip green when cleared
│   ├── Landmarks.ts         # Per-route landmarks + level crossings (gates, bell, cars)
│   ├── cityPlan.ts          # Chicago's street plan: avenues, streets, blocks, corners (pure maths)
│   ├── CityStreets.ts       # Paves that plan (streets, pavements, bridges, parks, parked cars) and picks each block's buildings
│   ├── carPark.ts           # The beach car park's measurements and how a car drives in, parks and leaves (pure maths)
│   ├── acrossLine.ts        # The course of a road or river: square to the track, then off to the horizon
│   ├── Signals.ts           # Signal lamps: red while a train is on the stretch ahead, else green (1 draw)
│   ├── WorkLimits.ts        # The boards at the two ends of the job (2 draws)
│   ├── reality.test.ts      # Tests for roads / rivers, signals and trains that come from out of sight
│   ├── cityPlan / carPark / hills .test.ts # Tests for the street plan, the parking car, and the snowy hills and valleys
│   ├── ConsistLights.ts     # Headlight spot + visible beam, fades in with darkness
│   ├── trackBed.ts          # Gravel texture + sloped ballast geometry (shared)
│   ├── Weather.ts           # Rain streaks / snow + per-route climate "director"
│   ├── Seasons.ts           # Season looks + cloud-shadow shader patch for the ground
│   ├── Wildlife.ts          # Birds and deer that scatter from the consist (2 instanced draws)
│   ├── LinesideFire.ts      # Grass fire + water-car spray
│   ├── TrackCrews.ts        # Work crews (speed limit) and broken rail (stop + weld)
│   ├── Atmos.ts             # Puddles, drips, town lights, aircraft, tumbleweeds, frost, wind sway
│   ├── Structures.ts        # Truss / girder bridges over rivers, tunnels (a hill in the ground's own material, stone arch portals, trees; dim light, echo, no rain)
│   ├── TrackDetail.ts       # Tie plates, clips, weld collars around the consist (2 instanced draws)
│   ├── Bystanders.ts        # Railfans, a station platform, waving kids (3 draws)
│   ├── figures.ts           # The low-poly people themselves (railfans and work crews)
│   ├── Hazards.ts           # Switches (lift the stones) and the quiet zone
│   ├── DamageOverlay.ts     # Key B: scanned damage painted on the track
│   └── ProceduralTextures.ts # Canvas-based textures for train bodies and ground
├── effects/
│   ├── GrindEffects.ts      # Sparks from all 64 stones (4 cars × 16), contact patches, glow pools, work lights, dust/spray; celebrateBlock (bloom pulse), setFlow (gold sparks)
│   ├── SparkSystem.ts       # Spark streaks + glowing heads from ONE buffer (1600 max; first 64 slots = stone contact patches)
│   ├── GlowPool.ts          # Warm spark-light pool on the ballast under each grinding car (1 InstancedMesh, no real lights)
│   ├── DustSystem.ts        # Billowing grinding-dust puffs (custom point shader)
│   ├── GrindSpray.ts        # Ballast chips + water mist under the stones (2 point clouds)
│   └── GrindContact.ts      # How brightly the grinding lights its surroundings
├── audio/
│   ├── AudioManager.ts      # Web Audio API — grinding, diesel, clicks, alarms; the mix bus (compressor + limiter), tunnel echo
│   ├── glide.ts             # Smooth, rate-limited sound parameter changes (no audio-engine flooding)
│   ├── Music.ts             # Procedural adaptive score (pad, pulse, ticks, arpeggio, flow layer, sting)
│   ├── Ambience.ts          # Per-route background sounds + crossing bell
│   ├── UiSounds.ts          # The UI sound family (hover, click, tab, purchase, star, rank-up, error) + the block chime
│   ├── uiSound.ts           # uiSound('click') from anywhere: forwards to the AudioManager (silent until it exists)
│   ├── EndingTheme.ts       # ~14 s closing cue for the credits (all notes scheduled once)
│   ├── OpeningTheme.ts      # The opening film's score (96 bpm) + the freight that thunders past
│   └── mixMath.ts           # Pure, tested helpers: chime pitch, compressor make-up trim, tunnel impulse
├── ui/
│   ├── TrackMap.ts           # Top-of-screen track progress strip
│   ├── backCanvas.ts        # Draws a 2D canvas off the page, then copies it over (much cheaper)
│   ├── titleArt.ts          # The moving title picture (sunset, train, sparks), painted by code
│   ├── sceneArt.ts          # Pixel-art route pictures on the job cards, painted by code
│   ├── warmHud.ts           # Draws every HUD part once behind the loading screen (no first-time hitches)
│   ├── ProfileRenderer.ts   # (in rail/) Dual rail profile displays
│   ├── FloatingScore.ts     # The one big-message spot: queues, merges bursts into one banner, tips → TipLine
│   ├── TipLine.ts           # Small side line for tips and the coach
│   ├── PromptBar.ts         # The 2-3 keys that matter right now (keymap / gamepad / touch; tappable on touch)
│   ├── keyGlyphs.ts         # Key / gamepad-button / touch-button labels for an action (after rebinding)
│   ├── glossary.ts          # Railroad words with hover / tap definitions (data-term)
│   ├── format.ts            # One way to write mph, ft, money ($1,234 / +$35 / −$300) and banner text
│   ├── icons.ts             # One line-icon set (replaces emoji in toasts and the event pill)
│   ├── routeAccent.ts       # One accent colour per route (--route-accent on <body>)
│   ├── palette.ts           # Status colours + colour-blind palette (key C)
│   ├── PerfOverlay.ts       # FPS / frame-time counter (backtick key)
│   ├── PhotoMode.ts         # Free orbit camera, hidden HUD, save PNG (key F)
│   ├── RadioDispatch.ts     # Periodic dispatch messages (each line has a `when`, so it's never untrue)
│   ├── eventTone.ts         # How urgent the event pill looks (red / amber / blue)
│   ├── InspectionReport.ts  # Pre/post job reports with RQI
│   ├── JobSelect.ts         # Job menu: Money / Stars / Career, contracts, Quick Shift, Grand Contract, shop
│   ├── TitleMenu.ts         # Title extras: version, What's new, Settings, Opening, Credits, Fullscreen
│   ├── OpeningTitles.ts     # What lies over the opening film: words, black bars, logo, SKIP
│   ├── Credits.ts           # Credits roll (the ending, with Marge's sign-off; also from the title)
│   ├── ScreenFade.ts        # Fade curtain + loading bar between menu and job
│   ├── Fullscreen.ts        # Fullscreen toggle (works alongside F11)
│   ├── GuidedTutorial.ts    # Interactive onboarding (teaches by doing)
│   ├── SettingsMenu.ts      # Settings / controls / how-to-play (key H)
│   ├── Hints.ts             # Contextual control hints that retire once learned
│   ├── Toast.ts             # Achievement / new-paint notices
│   ├── TouchControls.ts     # On-screen sticks and buttons, body.touch-ui (touch screens only; phone layout in index.html)
│   ├── CabView.ts           # Camera 3: window frame, wipers, dashboard gauges, grind monitor
│   └── ShareCard.ts         # Results image for sharing (clipboard or PNG)
└── types/
    └── rail.ts              # Shared type definitions
```

## Game.ts and the session modules

`Game.ts` is kept small on purpose: it creates the long-lived systems
(engine, input, camera, audio, sky, weather, menus), holds the grinder's own
state (position, speed, stone angle / pressure / heat / life) and decides what
runs each frame. The work is done by six modules in `session/`, each made once
by the Game and given a reference to it (`this.game`):

| Module | Owns | Main methods |
|---|---|---|
| `WorldBuilder` (`game.world`) | track, scenery, crossings, bridges/tunnels, crews, wildlife, ground, weather looks | `buildWorld`, `updateAtmosphere` |
| `JobSession` (`game.session`) | section progress, passes, stars, damage, slow orders, combo, bonus pay, bounty, emergency, job setup (mods, machine, crew, customer, fault) | `applyInitialDefects`, `completeSegment`, `loseCombo`, `regrowUntouched`, `retrySection`, `checkJobComplete` |
| `EventDirector` (`game.events`) | event timers (fire, welding, repair, stone change, emergencies, collectible) | `buildJobEvents`, `updateJobEvents`, `checkPhotoChallenges` |
| `GrindingController` (`game.grinding`) | grinding cooldowns and timers | `handleGrinderMovement`, `handleGrinding`, `checkSignOff`, `drawProfiles` |
| `HudController` (`game.hud`) | HUD elements, event pill, card queue, coach | `updateHUD`, `updateStonePanel`, `setEvent`, `showCard`, `updateHints`, `updateFeel` |
| `JobResults` (`game.results`) | last-section celebration, inspection pass (with skip), vista, result frame | `startInspectionPass`, `handleInspectionPass`, `showCompletionReport` |

Building a job's world happens in one fixed order inside
`WorldBuilder.buildWorld` (track → session reset and damage → slow orders →
scenery → job events → track map), because later steps use earlier ones.

The play-test scripts drive the game through `window.game`. Things they read
that moved into a module (`track`, `segmentCompleted`, `completedCount`,
`segmentPasses`, `segmentStars`, `sectionKinds`, `emergency`, `features`,
`holdsUsed`, `eventText`) are getters on the Game. The bot also *replaces*
`game.completeSegment`, `game.setEvent` and `game.showCard` to log them, so
the modules always call those through the Game (`this.game.showCard(...)`),
never the module's own copy.

## Data Flow

```
Game.ts (orchestrator)
  │
  ├── Engine.ts ─── renders scene via pixel-art pipeline
  │                  (render to low-res target → upscale with NearestFilter)
  │
  ├── RailTrack ─── CatmullRomCurve3 spline → positions everything along the curve
  │   ├── RailSegment[] (left + right) ─── look of each 5 m stretch
  │   ├── RailBatch ─── all segments in one mesh, built from the RailProfiles
  │   ├── Ties (InstancedMesh via Environment)
  │   └── Ballast chunks
  │
  ├── RailGrinder ─── 9 car groups, each positioned independently via bogie method
  │   └── GrindModules[] ─── depress when grinding active
  │
  ├── GrindingController.handleGrinding() ─── each frame while SPACE held (numbers from game/rules.ts):
  │   ├── RailProfile.removeMetalAt() ─── modifies the 2D cross-section
  │   ├── RailSegment.setProfile() ─── rewrites that segment's vertices in place
  │   ├── RailSegment.setGrindProgress() ─── rust → steel, driven by section accuracy
  │   ├── GrindEffects.setState() ─── 32 spark sources across 4 cars + work lights
  │   ├── AudioManager.startGrinding() ─── pitch varies with contact deviation
  │   └── ProfileRenderer.draw() ─── updates the 2D profile display
  │
  ├── ProfileRenderer ─── draws on canvas:
  │   ├── Target profile (green dashed)
  │   ├── Current profile (color-coded: red/yellow/green/pink)
  │   ├── Stone contact zone (aim indicator or active grinding)
  │   ├── Worst defect zone highlights (pulsing orange markers)
  │   └── Ghost profile (before/after flash)
  │
  └── UI overlays ─── TrackMap, FloatingScore, RadioDispatch, etc.
```

## Key Design Decisions

### Pixel Art Pipeline
The scene renders to a HalfFloat WebGLRenderTarget at 1/2 screen resolution, then displays on a fullscreen quad with `NearestFilter`. This creates a stylized pixel look without changing any geometry.

Between those steps, `Engine` adds two post-processing passes, both at the low resolution so they stay pixel-chunky:
- **Bloom** (`UnrealBloomPass`): anything brighter than white glows — sparks, the sun, work lights, the completion glint. HalfFloat is what lets values go above 1.0 instead of clipping. `engine.bloomEnabled` turns it off.
- **Colour grade** (in the output shader): tone mapping, then lift/gain/saturation/contrast. `DayNightCycle` sets these (plus bloom strength) per time of day.

### Sky, Fog and Shadows
`SkyDome` is a shader-drawn gradient sphere with a sun/moon disc and twinkling stars (night only). Fog uses the sky’s horizon colour so distant scenery melts into the sky. `GroundMist` adds drifting haze layers that are clear around the grinder and thicken with distance. The sun’s 70 m shadow box sits just ahead of the camera, so shadows work along the whole track and are only drawn where you can see them. It snaps to whole shadow-map texels, so shadow edges don’t shimmer as the camera moves.

### Art Style
Bright, clean, chunky pixel art: big readable shapes, few colours, and light doing the work. Where to change what:
- **Light and sky colours**: the four presets in `world/DayNightCycle.ts` (dawn, day, dusk, night). Clouds are drawn in `world/SkyDome.ts`.
- **Outlines, darker corners, colours of hot metal**: `OUTPUT_FRAGMENT` in `core/Engine.ts`. It finds edges by comparing each game pixel's distance with its neighbours', then darkens outer edges and lights up ridges. Keep colours from going below zero there: a negative number comes out as pure black.
- **Plants and rocks**: `plantLook()` in `world/plants.ts` has one colour set per route. Shading is painted into the corners of each shape (light on top, dark underneath), so it costs nothing to draw.
- **Menu pictures**: `ui/sceneArt.ts` paints each route's picture from its region and time of day, so a new job gets its own card without any image files.
- **Buttons, cards, colours of the menus**: the classes in `index.html` (`.btn`, `.job-card`, `.report`…) and the `--ui-…` colours at the top of its `<style>`.

**Keep the cameras' paths clear.** The chase camera flies 13-20 m to the left of the track and the side camera 13 m to the right. Nothing tall should stand there. Plants shrink away when a camera gets close (`applyMakeRoom` in `world/Atmos.ts`), but buildings don't: `Landmarks.ts` keeps them further out.

### Curved Track via CatmullRom Spline
The track is a `CatmullRomCurve3` with 1000 arc-length subdivisions. Everything — rail segments, ties, ballast, grinder cars, passing trains, scenery — positions itself by querying `getTrackPoint(distance)` which returns position + forward + right + up + banking angle. The spline is sampled once into a lookup table (every 25 cm) and `getTrackPoint` interpolates it, which is much cheaper than asking the spline ~130 times a frame. The result comes from a pool of 16 reused objects: copy anything you want to keep.

### Bogie-Based Car Positioning
Each car computes its orientation from the line between its front and rear bogie positions on the spline. This naturally produces smooth articulation through curves — a long car on a wide curve barely rotates, a short car on a tight curve rotates more.

### Dual Rail Independence
Left and right rails have independent profiles, defects, and controls. Left rail uses Q/E for angle and A/D for pressure; right rail uses U/O for angle and J/L for pressure (mirrored direction so controls match the visual). The right rail's profile display is mirrored so gauge sides face inward.

### InstancedMesh for Scenery and Adjacent Track
Trees, bushes, rocks, grass use `InstancedMesh` to reduce draw calls from ~2000 to ~15. The adjacent passing-train track (rails, ties, ballast, shoulders) also uses `InstancedMesh` — 4 draw calls instead of ~800.

### Track Section Offset
The track has a 50m lead-in zone before game sections begin (`sectionOffset`). This lets the 9-car grinder consist spread out along the track without trailing cars clamping to position 0. `getSectionIndex()` and `getSegmentsForSection()` account for this offset; `getSegmentIndex()` (visual only) does not.

### Merged Meshes ("baking")
Every separate mesh is a draw call, and another one for the shadow map. The grinder consist was built from ~4,000 small boxes, cylinders and spheres, which alone cost ~38 ms a frame. `core/bakeStatic.ts` merges all of a model's fixed parts into one mesh per material after it's built:
- `RailGrinder`, `PassingTrain`, `TrackCrews` and the moving things in `Landmarks` go one step further: see "Models with moving parts" below.
- `Environment`: poles, signals, hills and mountains are baked; trees, bushes, rocks and grass are already instanced.
- `Landmarks` uses its own version of the same idea, with the same shared per-vertex material for its plain colours. Crossing lamps that flash together share one material per crossing.
- `SlowOrderSigns`: all posts, yellow faces and green faces are three `InstancedMesh`es; a spinning board just rewrites its two instance matrices.

Two options squeeze the grinder and freight cars further:
- **`vertexMaterial`**: every "plain" material (a colour, metalness, roughness and fixed glow — no texture, not see-through) is merged into one shared material. Each vertex carries its old material's values instead (`createVertexPbrMaterial`), so a car painted in 15 colours is one draw call. Materials whose brightness changes while playing (headlights, beacons) are passed as `animated` and kept separate.
- **`shadowProxy`**: everything that casts a shadow is also merged into one shadow-only mesh on `SHADOW_LAYER`. The sun's shadow camera sees that layer and the main camera doesn't, so each car's shadow costs one draw call.

### Models with moving parts
`core/movingParts.ts` draws a whole model (all nine cars of the grinder, a complete freight train) as one mesh per material, although its parts move on their own. Every corner knows which part it belongs to (`aPart`), and each frame the places of all parts (up to `MAX_PARTS`, 24) go to the graphics card in one go. The code that moves the parts doesn't notice: it still turns and lifts ordinary groups. To hide pieces and show them later (upgrades), give them `userData.optional = 'name'` and call `show('name', true)`. If a paint colour changes, call `repaint(material)`.

### Only what's in view
Grass, trees, ties, rails and ground each used to be one mesh for the whole route, so all 2 km were sent to the graphics card every frame. `core/inView.ts` sorts the copies into squares of the map (`fitCopies`) and the triangles along the track (`fitStrip`), and before each frame picks out the ones the camera or the sun's shadow box can see. Something new with hundreds of copies? Call `fitCopies(mesh)` once they're all placed.

### Loading without freezing
Building a route is about a second of solid work. `Game.rebuildSteps` and everything under it (`WorldBuilder.buildWorld`, `Environment.build`, `RailTrack.build`...) are generators: `function*`, with a `yield` wherever they can pause. `loadJob` runs them ~30 ms per frame (`runInSlices`), so the loading bar moves and shows how far it really is. The play-test scripts run the same steps in one go (`rebuildForJob`, with `runNow`). **Adding something slow to a route? Put a `yield` before and after it.** Until the world is whole, `engine.holdPicture` keeps it off the screen.

### What casts a shadow
Parts smaller than ~35 cm, or thinner than ~6 cm (bolts, rivets, handrails), stop casting shadows while being merged; at the game's pixel resolution their shadows were under a pixel anyway.

### Batched Rails
`RailBatch` draws all rail segments of a track as one mesh, plus one mesh for the polished running bands. Segments butt up against each other, so only the first and last segment of each rail have end faces (that halves the rail's triangles). Each vertex stores which segment it belongs to, and a small float texture holds each segment's colour, glow, metalness, roughness and band opacity, which the shader reads. `RailSegment` keeps the colour logic and writes its numbers into the batch. Grinding rewrites only that segment's vertices in the existing buffer, and only that slice is uploaded. Only segments that are cooling down or flashing are updated each frame (`RailTrack.updateSegments`).

### Shader Warm-up
three.js compiles a material's shader the first time it's drawn. It also recompiles everything when the number of lights changes, or when shadows are switched on or off. That used to freeze the game for ~4 seconds on the first freight train and on the G key. Now:
- `Engine.prewarm()` compiles everything in the background after a job loads (`core/shaderWarmUp.ts`), then waits until the graphics card has really finished. The loading curtain stays up until then. It asks for each shader once, about 8 ms of work per frame, and includes the shaders for shadows, which Three.js's own `compile` leaves out.
- The released game doesn't check shaders for mistakes (`checkShaderErrors`): asking makes the page wait for each one. `npm run dev` still does.
- Compiled shaders are kept for the whole session (`Engine.keepShaders`), so a second job only compiles what's new in it.
- Turning quality down with G during a job doesn't recompile anything: the shadows are faded to nothing and the shadow map stops updating (`Engine.setShadows`). The next job loads without them.
- The browser needs shaders of its own to draw the HUD. `ui/warmHud.ts` draws a copy of every HUD part once, unseen, while the job menu is up (the loading curtain waits for it if a job is picked first). **New HUD part, or a new kind of glow or shadow? Add it to `PARTS` or `EXTRAS` there.**
- It then draws everything in the scene once off screen, a few objects per frame, also what's hidden (`Engine.warmDraw`: sparks, dust, trail, freight, rain, snow). On Windows the browser finishes preparing a shader the first time it is actually drawn, so this avoids small stalls the first time each effect appears.
- Anything added to the scene *during* play misses the warm-up, so effects are created up front and shown/hidden (or use instance counts) rather than created on demand.
- The freight's headlight always exists and is turned to 0 when the train isn't passing, so the light count never changes during play.

### Pre-allocated Temp Objects
Hot-path methods (`handleGrinderMovement`, `handleInspectionPass`, `getTrackPoint`, `handleCamera`) reuse pre-allocated `Vector3`/`Quaternion`/`Matrix4` objects to avoid per-frame garbage collection pressure.

### Occupancy Grid for Scenery Placement
`Environment` pre-computes a hash-based occupancy grid at construction time so `isOnTrack()` is O(1) instead of sampling 101 spline points per call.

### Procedural Everything
No external files are loaded. Textures are drawn on `<canvas>` elements, audio is synthesized with Web Audio API oscillators and noise buffers, the US map is drawn from coordinate arrays, and all 3D models are built from primitive geometries.

## Adding a New Job

Edit `src/ui/JobSelect.ts` and add an entry to the `JOBS` array:

```typescript
{
  id: 'myroute',
  name: 'My Railroad — Subdivision Name',
  location: 'State',
  description: 'Description of the route and its defects.',
  difficulty: 'Medium',
  difficultyColor: '#ccaa22',
  trackLength: '300m',
  sections: 15,
  defectSeverity: 0.7,       // 0-1, scales defect depth (Easy 0.55 … Expert 1.0)
  timeOfDay: 1,              // 0=dawn, 1=day, 2=dusk, 3=night
  region: 'mountain',        // 'prairie' | 'mountain' | 'city' | 'coast' — landmarks, weather, sounds
  basePay: 9000,             // career pay; 5★ pays ≈115% of this (career.jobPay)
  starsToUnlock: 3,          // total best stars across all jobs needed to play it
  scenery: 'coast',          // optional: ocean + beach on the west side
  trackPoints: [
    new THREE.Vector3(x, 0, z),  // control points for CatmullRom spline
    // ... more points define the route's curves
  ],
}
```

Add the location to `JOB_LOCATIONS` with real longitude/latitude for the US map marker.

### Living World: Time, Weather, Regions
- **Time of day** (`DayNightCycle`): a `clock` runs 0→4 (dawn, day, dusk, night). Each phase lasts `PHASE_SECONDS` — it holds for the first half, then blends into the next. Every frame the two neighbouring presets are blended, then weather is layered on top (`overcast` greys the sky and dims the sun; `snowCover` whitens the ground). `darkness` (0..1) is what headlights, beacons, lamps and windows read.
- **Weather** (`Weather`): each `Region` has a climate (`CLIMATES`) — rain or snow, how often, how heavy. A small director picks a new state every 50–120 s and everything eases toward it. P forces showers on/off.
- **Region** (`types/rail.ts`, set per job in `JobSelect`): picks the landmarks, the climate, the background sounds and the countryside (`REGION_SCENERY` in `session/WorldBuilder.ts`: tree density and distant mountains — none on the prairie or in Chicago).
- **Slow orders** (`GrindingController.slowOrderSpeedLimit`): 2 m/s inside one; ahead of one, the speed that can still brake (10 m/s²) down to the limit in time. SHIFT fast travel never raises it.
- **Past the ends of the job**: `track.totalLength` is the job's own track, and everything that is scored stays inside it. `getTrackPoint(d)` also works below 0 and above `totalLength`, up to `RUN_ON` (700 m) out, so cars, cameras and trains just use it: don't clamp distances to the track any more. Full-detail rail runs 100 m on, then two simple strips. Plants, poles and fences past the ends use their own random numbers (`Environment.farRandom`), so the job's own scenery doesn't change with them.
- **Roads and rivers** (`acrossLine.ts`): `Landmarks.roadNear` and `Structures.riverEdge` tell `Terrain.carve` where to level the ground or dig a bed. Order in `buildWorld`: landmarks → structures (a river finds a course that misses the landmarks) → `Landmarks.planCity` (streets around the river) → environment (ground, and trees that keep off the streets) → `Landmarks.finish` (city buildings, streets, far roads, merging).
- **The city** (`cityPlan.ts`, `CityStreets.ts`): the plan is a grid square to the map, spaced so that both level crossings' roads fall on streets. It uses its own random numbers, seeded from the route, so a route always gets the same city. Streets, pavements and parked cars are flat colours in the same mesh as the far roads (`Paint`), and all buildings share the one `windows` material: the whole city adds no draw calls. The ground on that side is dead level (`flatSide` in `Terrain`).
- **Distant hills** (`Ridgelines`): `passes(x, z)` says how far the nearest road or river is, and the three nearer ranges sink away around it (`valleyShare`). Over 0.3 snow, colours are per corner instead of per triangle (`snowCover`).
- **The beach car park** (`carPark.ts`): `stepCrossingCar` moves the car along one number, its distance along the road; `parkPose` turns that into a place and a direction. `Ocean` digs the beach away underneath.
- **Trains** (`PassingTrain`): `dir` is 1 or -1 and `span()` reports it. They start and finish `OUT_OF_SIGHT` metres away. `RevenueTrainDeadline` sends one timed to arrive as its countdown ends; if you cleared nothing for it, it is held and comes late.
- **Landmarks**: static parts are merged into one mesh per material ("baked"), so a whole route of landmarks costs only a handful of draw calls. `blocks(x, z)` is passed to `Environment` so trees stay off roads and landmarks.
- **Level crossings**: `WorldBuilder.crossingOccupancy()` reports the stretches of track the grinder and any passing freight are on, plus ~6 s of travel ahead. A crossing closes when its spot is inside one of them. Cars stop at the stop line (x = +12 / −8). Only a car already between the lines when the lights start may carry on and clear the tracks.
- **Clearances**: nothing may stand within ~2.2 m of the main track centre, or 3.3–6.7 m on the right where the adjacent track's freight passes. Lineside poles, mileposts and signals are placed by distance along the track (`Environment.placeLineside`) so they stay clear on curves too.
- **Freight work-zone speed** (`freightAllowedSpeed` in `PassingTrain.ts`): the freight brakes to 11 m/s (~25 mph) before the zone around the grinder, then speeds back up once past it.
- **Rain/snow shelter** (`Weather.setShelter`): `Game` passes a chain of points along the consist each frame; drops that land within 1.7 m of one and below roof height are removed.
- **Tests for the performance work** (`core/*.test.ts`): moving parts land exactly where separate meshes had them, nothing in view is ever left out, every material gets its shader, loading in slices does the same work as in one go; and in `performance.test.ts` merged meshes keep their place and shadow rules, the lookup table matches the spline to under 1 mm, and grinding rewrites only one segment's slice of the rail buffer.
- **Tests for the world logic**: `world/Landmarks.test.ts` covers the crossing car. `world/livingWorld.test.ts` covers time-of-day blending, the weather director, freight speed and slow-order braking. These are pure functions, so they need no browser.
- **Grinding both ways** (`game/turning.ts`, `GrindingController`): the stones cut whichever way the train rolls. Backspace with SPACE held starts a `turn`: stones up, brake, pull away, stones down again (they never cut one spot while the train is standing). A little overshoot into the next section is forgiven: the turn comes back to `home`, the section being worked on. A pass counts when the stones leave a section *or* turn around in it, after at least 5 m of cutting (`JobSession.passMetres`). A section that passes while grinding backward lifts the stones, so finished track isn't ground again (`leaveFinished`).
- **Hot rail** (`RailSegment.heatUp`): `GrindingController.handleGrinding` heats the segments under each grinding car; they cool in `update()` over ~3.5 s.

### Game Feel, Progression and Job Events
- **Scoring** (`game/scoring.ts`, `game/defects.ts`): every section gets a damage kind (seeded by job, weighted by region) with its own ideal aim/pressure; `JobSession.completeSegment` decides perfect passes and feeds the `Combo`. Hit-stop (`Engine.hitStop`), camera punch, fanfares and spark fountains scale with how well the section went.
- **Meta** (`game/meta.ts`, `achievements.ts`, `story.ts`): everything after a job happens in `JobResults.afterJobProgress` — stats, daily streak, route condition, grade + medal, ghost, achievements, new liveries. All saved with `core/storage`.
- **Job events** (`EventDirector.buildJobEvents` / `updateJobEvents`): crews, broken rail, fire, stone wear, the train hold, new-damage cards. Which are on comes from `featuresFor(jobsDone)` in `game/lessons.ts`.
- **Screen effects** (`Engine.fx`, set in `WorldBuilder.updateScreenFx`): heat haze (UV wobble around the projected stones, smaller with distance), lightning flash, and sun shafts (a 20-sample radial smear of HDR-bright sky toward the sun) all run in the existing output pass — no extra render passes.
- **World looks** (`WorldBuilder.updateWorldFx`): wetness (ground + ballast darker, ballast glossier), cloud shadows (noise in the ground's fragment shader), season (Environment recolours deciduous canopies per instance and tints greens; pines are `userData.evergreen`).

### Depth and Engagement (round 2)
- **Target profile per route** (`depth.applyTemplate`): `Game.targetProfile.points` is rebuilt from the AREMA base each job. Removing metal raises y, so relief adds to the target's y.
- **Curves** (`depth.curvePeaks`): `applyInitialDefects` measures each section's heading change (`sectionTurn`, + = left) and adds gauge-face wear to the outer rail and crown wear to the inner.
- **Pre-job choices** (`InspectionReport.showPreJobReport` resolves `{ stone, plan }`): stone grade multiplies removal, heat and the section bonus; the plan pays `depth.planBonus` at the end.
- **Engagement state** lives in `game/engage.ts` (all saved via `core/storage`). `EventDirector.buildJobEvents` reads modifiers, rank perks, depot crew and machine at job start; `afterJobProgress` updates the session tally.
- **Retry a section**: every rail profile is copied at job start (`startProfiles`); `retrySection` copies a section back and marks it practice (`practiced`), which skips the bonus and the combo.
- **Keys**: `InputManager` translates every physical key through `buildLookup(settings.keymap)` before the game sees it, so game code always checks the default key names. Touch controls and the gamepad feed the same "virtual keys".
- **Money for job events** (fines, close calls, holds) is in `EVENT_PAY` in `game/rules.ts`.
- **Visual check**: `scripts/visual-check.mjs` seeds `Math.random`, freezes game time (`engine.timeScale = 0`) before each shot, and compares against `visual/baseline/` with a per-pixel tolerance.

### Round 3: play-test, feel, depth, loop
- **Smoothness check**: `scripts/feel.mjs` (`npm run feel`) plays the finished build in a full browser at 60 Hz and reports late frames, uneven motion, shaders compiled during play and what was downloaded. `--why` names the functions behind the longest frames.
- **Play-test bot** (`scripts/playtest.mjs`, `npm run playtest`): installs a "brain" with `engine.onUpdate` that drives the virtual keys (`input.isKeyDown` / `wasKeyPressed` are replaced), and wraps `floatingScore.show`, `toast.show`, `showCard`, `radioDispatch.say` and `setEvent` to log every message. Vite runs with `hmr: false` (a dependency-optimisation reload used to swap the page mid-run).
- **Fixes it found**: over-ground points within 3× tolerance now count for completion (`OVERGRIND_ALLOWANCE` in `RailProfile`), a section with nothing left above the target is signed off at 1★ (`checkSignOff`, `sectionHasExcess`), the end-of-track brake no longer traps the consist, the stones lift at the end of the track, `findWorstZones` compares signed peaks (humps next to over-ground dips used to be hidden), welding starts when you stop anywhere within 70 m, slow orders are really 10 mph, regrowth is capped (`REGROWTH_MAX`), pass estimates use the deepest hump, stone wear and removal were rebalanced, and work-crew zones shrank.
- **Messages** (round 4: one channel): `FloatingScore` has ONE big-message spot. Messages arriving within ~0.45 s are merged into one banner, later ones queue (several waiting come out as one banner), `'low'` priority tips go to the small `TipLine`. Toasts show at most two at once; the radio waits while a card uses its corner. `show` / `banner` / `toast.show` / `radioDispatch.say` / `showCard` stay the entry points, so the play-test still logs every call. A finished section is one `banner()` with a "what's next" footer (`JobSession.nextNudge`: combo step, bounty, or route RQI toward the next job star).
- **Rail surface**: `RailBatch` has a 4th data row per segment (damage kind, strength, running-band centre and half-width). The rail shader draws damage marks from local coordinates (`aLoc` attribute); the shine strip discards outside the band, which `RailSegment.measureBand` takes from the profile's highest points.
- **Per-job world objects** (`Structures`, `TrackDetail`, `Bystanders`, `Hazards`, `DamageOverlay`) are built in `buildWorld` before the environment, so trees keep off them, and are disposed on the next build. Each is one or two draw calls.
- **Feel**: `Music` runs on the audio clock (scheduled 0.25 s ahead); `HudController.updateFeel` sets its level, the spark/sound combo boost, the warm edge glow and the heat rumble. `CameraController.startReplay` is the close-call shot; the camera leans with track curvature and pulls back with speed.
- **New regions** (`desert`, `forest`, `appalachia`): every `Record<Region, …>` has an entry (climate, ambience, defect weights, route names, structures, colour look, landmarks), so adding another region is a type-checked checklist.

### Round 4: sound and effects
- **Sound family** (`audio/UiSounds.ts`): every menu / feedback sound is a few soft notes from the music's C-major-pentatonic palette through one shared low-pass filter, capped in how many can ring at once. Call `uiSound('click')` (`audio/uiSound.ts`) from any UI file: the AudioManager registers itself there, and before it exists (or before the first click unlocks sound) the call does nothing.
- **Block chime**: each 5 m block that reaches its target plays `blockChime(step)`; the pitch climbs the pentatonic scale along a chain of good blocks (`chimeFrequency` in `mixMath.ts`, tested), so it always fits the music.
- **Mix**: everything goes through a gentle "glue" compressor and a limiter; `compressorTrim` undoes their built-in make-up gain so the mix doesn't get louder. In tunnels a ConvolverNode adds an echo made by `makeTunnelImpulse`.
- **Ending theme** (`audio/EndingTheme.ts`): a ~14 s C-major closing cue for the credits; all ~120 notes are scheduled once when it starts, `stop()` fades it and cancels the rest.
- **Opening film** (`game/openingPlan.ts`, `session/OpeningCinematic.ts`): 41.5 s, played live in the game's own world, no video file. To change it, edit the numbers in `openingPlan.ts` (each shot is a list of camera positions; times are in bars of 2.5 s so cuts land on the beat), then run `npm run opening` to get every shot as one picture (`visual/current/opening.png`). The film follows the music's clock, so they can't drift apart. Before it starts, every shot is drawn once behind the black loading screen (`rehearse()`): the graphics card does its last work on a thing the first time it's drawn, which froze the first shot for half a second. It plays the first time someone starts the game and from OPENING on the title screen, never with CONTINUE; add `?opening` to the address to see it in an automated browser.
- **Flow ("in the groove", `session/Groove.ts`)**: after ~5 s on target, `audio.flowOn()` (Music's FLOW layer), `grindEffects.setFlow(true)` (on-target sparks ease to gold over ~1 s) and `camera.setFlow(true)` (leans in). The gold `#groove-pill` is the only text for it.
- **Sparks** (`effects/GrindEffects.ts`, `SparkSystem.ts`): sparks come from all 64 stones (4 grinding cars × 8 stones × 2 rails). One buffer (1600 sparks) is drawn twice: streaks, and glowing heads for the bloom; its first 64 slots are the white-hot contact patches. `celebrateBlock(strength)` flares the sparks, pops a small fountain from every car and pulses the bloom pass (gentler with Reduced flashing).
- **Glow pools** (`effects/GlowPool.ts`): the light the sparks throw on the ballast is faked with one additive, flat InstancedMesh (one pool per grinding car, one draw call, hidden when not grinding) instead of real lights, which would cost on every lit pixel.
- **Angle tick**: each whole-degree click of a stone's angle plays a soft tick (a firmer click on the target angle), and `HudController.angleTick` blinks a matching mark beside that rail's ANGLE readout.

### Touch screens and phones
`ui/TouchControls.ts` is only built when the main pointer is a finger. It adds `body.touch-ui`, sets `input.lastDevice = 'touch'` (so prompts and hints show the on-screen labels), and draws two thumb sticks, ▲ ▼ ≫, GRIND (a toggle) and camera / pause. Rarer actions (spray, change stones, cruise, back up, hold the train, retry) appear as tappable buttons in the prompt bar when they're useful. The "TOUCH SCREENS" styles at the end of `index.html` fit the HUD around the controls on landscape (`max-height: 500px`) and portrait (`max-width: 500px`) phones. Nothing on a phone may be wider than the screen: the mobile browser would widen the page and push the edge-pinned controls off screen.

### Career Mode
`game/career.ts` is pure logic (no DOM): pay per contract from stars, upgrade prices and effects, and unlock checks from total career stars. `JobSelect` shows the balance, locks contracts and runs the upgrade shop; `Game` applies upgrade multipliers (heat, removal rate, stone width) when a job starts and pays out on completion. Balance numbers live in `career.ts` and `rules.ts`. Add `?unlock` to the URL to open every contract while testing.

### Graphics Quality
`core/quality.ts` holds three presets; `Game.applyQuality()` applies them. G cycles them and the choice is saved.

| Preset | Bloom | Shadows | Ground mist | Dust | Frame rate |
|--------|-------|---------|-------------|------|------------|
| High   | on    | 1024²   | on          | 100% | screen's refresh rate |
| Medium | on    | 512²    | off         | 50%  | max 60 fps |
| Low    | off   | off     | off         | 25%  | max 60 fps, chunkier pixels, no outlines |

The 60 fps cap matters on high-refresh laptops: at 144 Hz the game would otherwise draw 2.4 times as many frames, for battery and fan noise.

## Performance Notes

Measured in headless Chrome (RTX 3090) on Marias Pass. "Pass 1" fixed the frame rate; "pass 2" cut the GPU load (for weaker machines) and the garbage that causes stutters.

| | Original | Pass 1 | Pass 2 | Pass 3 | Pass 4 |
|---|---|---|---|---|---|
| Frame time (driving) | 46 ms (~20 fps) | 16.7 ms (60 fps cap) | 16.7 ms | 16.7 ms | 16.7 ms |
| Renderer CPU per frame | 42.6 ms | ~5 ms | ~2.6 ms | ~2.1 ms | ~2 ms |
| GPU: scene / shadows (1080p) | — | 4.3 / 1.7 ms | 3.4 / 0.7 ms | 1.75 / 0.55 ms | 1.4 / 0.55 ms |
| Draw calls per frame (Marias / prairie) | ~6,700 | ~380 | ~145 / ~230 | ~108 / ~196 | ~88 / ~110 |
| Lights | 11 | 8 | 5 | 5 | 5 |
| Garbage while grinding | — | ~24 MB/s | ~9 MB/s | ~8 MB/s | ~7 MB/s |
| Slow laptop (CPU ×4 slower): typical / 95th-pct / worst frame | — | — | 27.9 / 49 / 129 ms | 21.9 / 34 / 88 ms | 18 / 25 / 33 ms |
| Stutter with sound on (frames > 35 ms in 12 s) | — | — | — | 10–24 | 0 |
| Click → job menu | — | — | ~1.05 s | ~0.15–0.5 s | ~0.15–0.5 s |
| Stall when grinding first starts | — | — | ~0.2 s | none | none |
| First freight train | 4.7 s freeze | no freeze | no freeze | no freeze | no freeze |
| G key (shadows off) | 4 s freeze | ~40 ms | ~40 ms | ~40–150 ms | ~40 ms |

- **Target**: 60fps on modern hardware at 1080p
- **Draw calls are the thing to watch.** The FPS counter (backtick) shows draw calls and triangles per frame. If it jumps after you add something, the new object probably needs to be baked, instanced or given a shared material.
- **Lights**: 5 — sun, sky (hemisphere), the cab work light, one grind-area light and the headlight spot. Every light costs something on every lit pixel of the scene, even at brightness 0, so small glows are faked:
  - the spark and contact glow add into the one grind-area light (`GrindEffects.update`);
  - the freight's headlight is a soft additive pool of light on the ground (`PassingTrain.createHeadlightPool`).
- **Shadows**: a 1024² map (High) covering 70 m just ahead of the camera. Most models cast through one shadow-only proxy each (see Merged Meshes).
- **Materials**: fully rough scenery (trees, bushes, rocks, grass, the ground) uses the cheaper `MeshLambertMaterial` — same diffuse lighting, none of the specular maths (`Environment.toMatte`).
- **Rendering pauses in menus**: in the job select, reports and the pause menu nothing on screen can change, so `Engine.renderHold` skips drawing and the browser keeps the last frame (0 draw calls). A window resize forces one fresh frame.
- **Render resolution**: about 540 rows on every screen. Game pixels are 2 screen pixels up to ~1080p, 3 at 1440p and 4 at 4K (`pixelScaleFor`). That keeps the same chunky look everywhere and stops 4K costing four times as much.
- **Rain and snow** are animated in the vertex shader from a fixed random seed per drop (`Weather.patchMaterial`): no per-frame CPU work or uploads, and they still stop at the train roofs.
- **Sparks and dust** keep a free list and skip all work (and drawing) while nothing is flying.
- **Garbage**: `RailProfile.compare()` writes into one reused result. The title screen's animation stops once the game starts (it used to keep drawing all game long). The remaining few MB/s is mostly three.js's own uniform caches, which grows with the number of draw calls.
- **Shader variants**: three.js compiles one shader per material *setting*, so a material shared by objects that differ (instanced vs not, shadow-receiving vs not) or that is see-through and double-sided (drawn twice, back then front) makes it re-check every draw. The see-through double-sided materials use `forceSinglePass`, and the landmarks' moving parts receive shadows like their baked parts.
- **Depth buffer**: a normal depth buffer (near 0.5 m, far 800 m is plenty). The logarithmic one stopped the GPU skipping hidden pixels early.
- **Bloom**: 3 blur levels instead of three.js's 5; the two widest were only a few pixels at this resolution.
- **2D overlays**: the profile displays and track map redraw only when something visible changes (the track map ignores progress changes smaller than a pixel), and at 30 fps while something on them is pulsing. The coloured profile line is drawn as one path per colour. HUD text is only written when its value changes.
- **Start-up**: no world is built until a job is picked (the job menu covers everything), the grinder is built just after the menu appears (`Game.ensureGrinder`), and the game is set up *while* the title fades out (an opacity fade runs on the compositor, so it stays smooth). Click → job menu went from ~1.05 s to ~0.15–0.5 s. Google Fonts load without blocking the first paint.
- **Page (HTML) stalls**: the browser's GPU also draws the HTML interface and 2D canvases, and the first time it draws a *new kind* of shape it builds a drawing pipeline (up to ~0.3 s). The heat bar used to be a rounded fill clipped by a rounded box — a combination nothing else on the page uses — which stalled the game ~0.4 s into the first grind. The fill is rounded itself now, with no clip. Floating score popups animate only `transform` and `opacity`, so their glow is painted once instead of every frame.
- **Profile displays**: the plot's height range snaps to 0.5 mm steps, so the grid and its ~20 text labels are drawn once into an off-screen canvas and reused (canvas text was the biggest cost on slow laptops).
- **Bundle**: three.js is already tree-shaken (unused parts such as loaders, animation and raycasting are left out). What remains is the WebGL renderer and its shader code.
- **Chunks** (`chunkFor` in `vite.config.ts`): `title` is all the title screen needs (~24 KB zipped). `three`, `world`, `ui` and `game` download behind it, started by the `import()` in `main.ts`. `three` only changes when three.js is updated, so returning players keep it cached. If the build prints "Circular chunk", a file is in the wrong group.
- **Frame timing**: game time comes from the screen's own clock (the `requestAnimationFrame` timestamp) through `FramePacer`, not from when the code happens to run. Otherwise the train moves unevenly even at a steady 60 fps.
- **Never animate a shadow** (`box-shadow`, `text-shadow`) or a size in CSS: each step repaints the panel. Draw the bright version once on an `::after` and animate its `opacity` (see `glow-pulse` in `index.html`).
- **Audio** (all sound is synthesized live, so the audio engine does real work):
  - Parameters are changed through `audio/glide.ts`: only when the value really moves, at most 20 times a second, with smoothing. Scheduling a new ramp on ~10 parameters every frame (and `stopGrinding()` fading three gains every frame while *not* grinding) made the game stutter while grinding with sound on.
  - Wheel clicks re-trigger one permanent voice instead of creating three audio nodes per click.
  - One shared noise buffer (wind, grinding grit, ambience), and the grinding sound is built at audio start-up rather than on the first grind.
  - The audio device (~90 ms to open) is opened on the title click and kept paused, so picking a job doesn't hitch; the menu stays silent as before.
- **Low preset** also makes the game pixels one step chunkier (`pixelBoost`) — on a weak GPU the number of pixels is the main cost.
- **Crossing bell** re-triggers one permanent two-tone voice (it rings twice a second; it used to make 4 new audio nodes per ding).
- **Profile displays** redraw the rail curve at most 30 times a second while grinding (other changes — aim, pressure, a new segment — still redraw at once).
- **Tried and rejected (measured worse)**:
  - *Cutting route-long objects into map tiles* so off-screen parts could be skipped (trees, scenery, rails, ties). The camera sees most of the route, so it only removed ~20% of the triangles but doubled the draw calls: GPU time went **up** (1.4 → 2.5 ms on Marias at 150 m tiles; no better at 300 m).
  - *Simpler models for distant grinder cars*: hiding the whole grinder (82k triangles) changed GPU time by ~0.005 ms — triangles aren't a cost in this game, draw calls are.
- **Not done, on purpose**: merging the three ground-mist layers (they cost ~0.01 ms of GPU and their separate heights give the mist depth), and caching the static part of the shadow map (the shadow box follows the camera, so a cache would be invalid nearly every frame; the whole pass is ~0.55 ms).
- **Particle count**: 800 sparks + 300 dust puffs + 2000 rain streaks or 1600 snowflakes (when falling)
