# Staying on Track

A browser game about the railroad work nobody sees: you drive a rail grinding train and restore worn, rusty track to its correct shape with precision grindstones. Aim the stones, set the pressure, watch the heat, and clear each section before the next freight train is due. Seven routes across the US (on fictional railroads), a career with pay, upgrades and ranks, and an ending to work towards. Built with Three.js and TypeScript. Everything, including the art, sound and music, is generated in code.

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
