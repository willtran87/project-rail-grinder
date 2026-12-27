# Staying on Track

A browser game about the railroad work nobody sees: you drive a rail grinding train and restore worn, rusty track to its correct shape with precision grindstones. Aim the stones, set the pressure, watch the heat, and clear each section before the next freight train is due. Seven routes across the US (on fictional railroads), a career with pay, upgrades and ranks, and an ending to work towards. Built with Three.js and TypeScript. Everything, including the art, sound and music, is generated in code.

**Play online:** [willtran87.github.io/project-rail-grinder](https://willtran87.github.io/project-rail-grinder/)

![Staying on Track pixel-art title screen with rail grinding train at sunset](docs/screenshots/title.png)

| Northern Tier Hi-Line — Marias Pass | Pacific Shoreline Coast Sub — Surf to SLO |
| :---: | :---: |
| ![Grinding head checks through snowy Montana mountains at dusk with dual rail profile gauges](docs/screenshots/marias-pass.jpg) | ![Grinding corrugation along the golden-hour California coastline beside the Pacific Ocean](docs/screenshots/pacific-coast.jpg) |
| *Aim both stones onto gauge-corner head checks while managing cold steel and stone heat.* | *Restore corrugated coastal rail along the Pacific before the next revenue freight arrives.* |

## Highlights

- **Precision dual-rail grinding**: Independently aim and pressurize left and right grindstones against live rail profile graphs across five wear types (general wear, corrugation, head checks, gauge-face wear, and flattened crowns) without over-grinding.
- **Seven US corridors & career progression**: Work fictional railroads across Kansas prairie, Montana's Marias Pass, Chicago's Clearing Yard, the California coast, Mojave desert, Stevens Pass, and West Virginia coal country — earning pay, upgrades, crew hires, custom paint, and the three-shift **Grand Contract** finale.
- **Living railway & hazards**: Shifting dawn-to-night cycles, rain and snow, working signals, passing freight trains, level crossings, lineside fires, work crews, broken rails, and switches to clear safely.
- **Extra modes**: Quick Shift, Practice Yard, Daily Contract, Weekly Challenge, Long Haul, Seasonal Events, and shareable random route codes.
- **100% procedural**: Three.js 3D scenes with pixel-art downscaling, procedural textures, Canvas 2D rail profiles, and Web Audio diesel, grinding, horn, and adaptive music synthesis — no external media assets.

## Quick start

```bash
npm install
npm run dev        # open http://localhost:5173 and click the title screen
```

| Command | What it does |
|---------|--------------|
| `npm run build` | Type-check and build to `dist/` |
| `npm run preview` | Serve the production build |
| `npm test` | Unit tests (Vitest) |
| `npm run playtest` | A bot plays whole jobs and writes `playtest/report.json` |
| `npm run opening` | Every shot of the opening film as one picture, `visual/current/opening.png` |
| `npm run visual` | Screenshot check against `visual/baseline/` |

## Controls

| Key | Action |
|-----|--------|
| W / S (or ↑ / ↓) | Drive forward / reverse; while grinding, set the grinding speed |
| SPACE | Hold to grind |
| SHIFT | Hold for fast travel |
| W W (double-tap), or hold W at full speed | Cruise: drive to the next unfinished section and stop at its start |
| BACKSPACE (⌫) | Turn around for another pass: while grinding, the train reverses and grinds straight back; with the stones up, it lines up at the end of the section |
| Q / E · A / D | Left stone: angle · pressure |
| U / O · J / L | Right stone: angle · pressure |
| X | Hold to spray a lineside fire (stop beside it) |
| Z | Hold (stopped) to change stones or repair a fault |
| T | Ask dispatch to hold the revenue train (costs $500) |
| 1–6 | Camera angles (3 = cab, 6 = director) |
| F | Photo mode (K saves a PNG) |
| H | Settings, controls and how to play |
| ESC | Pause menu |
| R | Restart the job |

Keys can be rebound in Settings → Controls (Backspace included). Gamepads and touch screens work too:

| Gamepad | Action |
|---------|--------|
| (A) | Grind |
| RT / LT | Drive forward / back (smooth grinding speed while grinding) |
| (B) | Fast travel |
| d-pad ↑ / ↓ | Cruise to the next section / turn around for another pass |
| Left stick · right stick | Left stone · right stone (◀▶ angle, ▲▼ pressure) |
| (X) · RB · LB | Spray a fire · change stones · hold the revenue train |
| (Y) · START | Next camera · pause |

On a touch screen the two thumb sticks steer the stones, ▲ ▼ ≫ drive and fast travel, GRIND lowers / lifts the stones, and anything else you need right then (SPRAY, STONES, CRUISE, TURN …) appears as a button in the prompt bar.

**Debug** (for testing): N skips to the next time of day, P toggles rain/snow, `` ` `` shows the frame counter, G cycles graphics quality, and `?unlock` in the URL opens every contract.

## More

- [docs/FEATURES.md](docs/FEATURES.md): the full feature list (how to play, career, routes, world)
- [docs/PLAYTESTING.md](docs/PLAYTESTING.md): how to run a session with first-time players
- [src/README.md](src/README.md): code architecture
- [IMPROVEMENTS.md](IMPROVEMENTS.md): the improvement list

## License

MIT
