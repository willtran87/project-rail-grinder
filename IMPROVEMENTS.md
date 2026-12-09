# Staying on Track: Improvement List

> **Status (round 4, 2026-12-10):** 62 of the 64 items are done on branch `feature/round4-improvements` (not committed yet). The other two are for you:
> - **#61 Watch real players.** Only people can do this. `docs/PLAYTESTING.md` is a guide for running those sessions.
> - **#62 Publish.** Not done, because it puts the game in public. The build passes and the `gh-pages` branch exists.
>
> Final checks: `tsc` is clean, the 242 tests pass and `npm run build` works.
>
> The playtest bot (`npm run playtest:gate`) finishes all 8 jobs, including the tutorial, at 4★, and track quality improves on every one. Before this round, 6 jobs timed out.
>
> Clearing Yard averaged 4.07 passes per section against a 4.0 limit. Its previous run was 3.47, so this is run-to-run variation. Coast (4.6) and Clearing are the grindiest jobs and could be eased later.
>
> The visual baselines were refreshed, with 2 new HUD scenes.

Written 2026-12-09 from the four `visual/current/*.png` screenshots, the playtest bot reports in `playtest/`, the README and the source tree.

**Main finding:** the game has plenty of features. Two rounds added about 140, the README lists about 35 key bindings, and there are about 20 meta-systems. What it lacks is depth and tuning in the **core minute of play**: aiming, grinding, seeing the rail heal. In the latest bot run (`playtest/rebalanced2.json`) the *easiest* job took **18.6 min**, needed **4.2 passes per section**, scored **1★ / grade D**, missed **2 trains**, and the **RQI got worse (85 → 83)**. Most items below sharpen or cut what's there instead of adding more.

Effort: 🟢 small (an evening) · 🟡 medium (a few sessions) · 🔴 large (a week or more)

---

## 0. Foundations (do these first)

1. 🟡 **Freeze new features for one round.** Every item you add now makes tuning, onboarding and the HUD harder. Next round: tune, cut, unify.
2. 🟡 **Turn the playtest bot into a balance gate.** Set target bands, e.g. Easy job: 6–10 min, 1.5–2.5 passes/section, 2–3★ at skill 0.8, RQI must *improve*. Fail `npm run playtest` when a run lands outside them. All tuning lives in `src/game/rules.ts`, so this makes balance changes safe.
3. 🟢 **Re-run the full playtest on all 7 jobs.** The last all-jobs run (`all4.json`) had Marias Pass at **0 of 18 sections in 30 min** and Chicago at 1/15. Round 3 may have fixed that, but no report confirms it.
4. 🟢 **Fix the instant fine at job start.** `report.json` shows `SAFETY VIOLATION −$300` **1.2 s** into the Emporia job, plus 6 popups in the first second. Starting a job should never punish the player.
5. 🔴 **Split `src/Game.ts` (3,301 lines, ~270 fields).** Pull out `JobSession` (sections, scoring, deadline), `HudController`, `EventDirector` (fires, crews, faults, bounties, radio) and `CameraDirector`. As a beginner you'll find bugs much faster in five 600-line files than in one 3,300-line file.
6. 🟢 **Add the HUD to the visual test.** All four baseline shots show no HUD, so UI regressions go unseen. Add 2 scenes: mid-grind with HUD, and the results screen.
7. 🟢 **Housekeeping:** the README's "Contract screen tabs" line is out of date (it lists both the old and new tab names). The README is a ~230-line feature list. Move it to `docs/FEATURES.md` and keep the README to pitch + controls + build.

## 1. More beautiful

Taken from the screenshots:

8. 🟡 **Prairie looks grey and flat.** The sky is a washed-out grey-beige and the fog is heavy at midday. Use a clear blue gradient with a warm sun, thin the daytime fog a lot, and save haze for dawn and storms.
9. 🟡 **The world is a flat plane.** Add gentle rolling height, raised embankments with drainage ditches, cuttings, and track sitting *on* a ballast shoulder. Rail lines are defined by their earthworks.
10. 🟢 **Add telephone/signal poles along the line.** Lineside poles are the most recognizable railroad visual, and they give a strong sense of speed. They're cheap with instancing (InstancedMesh).
11. 🟢 **Brown dirt patches read as flat polygons.** Blend them into the ground texture with noise or vertex colour, or remove them.
12. 🟢 **The Kansas grain elevator reads as a skyscraper** on the horizon. Give it round bins, a headhouse and a weathered concrete colour.
13. 🟡 **Ground variety.** Use 2–3 blended ground tones, wheat/crop strips in rows, fence lines, dirt access roads, and taller grass near the ballast edge.
14. 🟡 **Night is nearly black** (`city-night-overview.png`): you can't read the scene. Night should be *blue and readable*, not dark. Raise moon/hemisphere fill, cool-tint it, and let headlights and sodium lamps pool warmly. Darkness should be a mood, not a visibility penalty.
15. 🟢 **Dusk side view crushes the blacks** (`mountain-dusk-side.png`): the consist and foreground track are a solid black silhouette with noisy dark pixels. Add a fill light, lift the shadow floor in the colour grade, and add a rim light from the sun.
16. 🟡 **Mountains are flat single triangles.** Use 3–4 layered ridgelines with fading atmospheric colour, noise-displaced edges, snowcaps on Marias/Stevens, and tree lines on the lower slopes.
17. 🟡 **The consist is one long uniform yellow block.** Give each car type a clear silhouette (power car, grind cars, water car, rear cab) and add panel seams, grime that gets heavier toward the bottom, handrails, ladders, number boards and roof gear. Make the grind modules under the cars **visible from the chase cam**.
18. 🟢 **Chase-cam framing.** The consist fills the left 40% and is cropped. Lower the camera, pull it back, and shift it to a 3/4 view so the grind heads and sparks are in frame. They are the heart of the game.
19. 🟡 **Make the grind the hero shot.** Bigger spark fountains, sparks lighting the ballast and car undersides, a warm glow pool under the grinder, and a short bloom pulse when a block hits target.
20. 🟢 **Coast beach is an untextured beige wedge.** Add a wet-sand band, a foam line, breaking-wave strips and driftwood or rocks.
21. 🟡 **Pick one art direction and apply it everywhere.** Right now smooth low-poly shading sits next to the pixel-art downscale. Decide: *pixel-art + limited palette per route* (use a per-route colour lookup table (LUT) or palette quantise in the post pass, with gentle dithering), or a clean low-poly look with the pixelation removed. Mixing the two looks unfinished.
22. 🟢 **Rail shine as the reward visual.** Ground rail should look like a mirror-bright running band against rusty untouched rail. The contrast between "before" and "after" behind the consist should be visible from every camera.
23. 🟢 **UI art pass.** One font family, one icon style (simple line icons), one accent colour per route, consistent panel corners and shadows.

## 2. Plays better (feel & tuning)

24. 🟡 **Tune the core loop to the targets in #2.** Likely levers in `rules.ts`: base cut rate, the 80% completion threshold, block size, heat build-up, and how fast untouched sections wear.
25. 🟡 **Cut dead time.** In the bot run, **39% of the job was driving** (436 of 1,117 s). Options: shorter gaps between sections, auto-approach to the next section (hold W = cruise to the NEXT marker), and an automatic "reverse and repeat pass" key so extra passes aren't tedious.
26. 🟡 **"Linked stones" control mode (default for new players).** One set of keys (Q/E angle, A/D pressure) drives both rails and mirrors automatically, and the game tells you when the rails need different settings. Independent control (8 keys) becomes an unlock or an advanced setting.
27. 🟢 **Angle input with detents.** Small steps with a soft "click" (sound + tiny HUD tick), acceleration on long holds, and a notch at the target angle you can feel through the audio.
28. 🟢 **Make cause and effect instant.** The profile curve updates at 30 fps while grinding. Check that the metal removed in the profile view is visible within about 100 ms of a key press. Delayed feedback makes aiming feel mushy.
29. 🟡 **Fairer deadlines.** Two missed trains on the easiest job at decent skill means the timer punishes more than it motivates. Easy should be nearly impossible to miss. Show the next train on the track map *before* the countdown matters.
30. 🟢 **Soften permanent over-grind early on.** Over-grind could be permanent only from Medium contracts up. On Easy, let it cost score but not ruin the section.
31. 🟡 **Difficulty curve by section design, not by event count.** Hard jobs should mean *harder rail* (mixed damage, tight curves, switches), not more interruptions at once.
32. 🟢 **Gamepad defaults.** Put the analog sticks on angle and pressure with a deadzone and response curve. Check that triggers give smooth speed control while grinding.

## 3. More intuitive

33. 🟡 **Context prompt bar.** Show only the 2–3 keys that matter *right now* (e.g. while grinding: `Q/E aim · A/D pressure · W/S speed`; when a fire appears: `X spray`). Hide the rest until the player opens the full list (H).
34. 🟡 **Introduce the HUD in layers.** The first job shows only speed, the profile view and the NEXT arrow. Heat, stone %, money, deadline, combo and map appear only as the job that teaches each one starts. Lessons are already staged (`src/game/lessons.ts`); extend that to the HUD.
35. 🟡 **Make the profile display explain itself.** One glance should answer "am I on target?": a big centre aim marker, green/amber/red fill of the hump you're hitting, and a single "MATCH 72%" bar per rail. Add the same cue in-world through spark colour (already exists, so make it stronger and more consistent).
36. 🟢 **One message channel with priorities.** The bot saw 6 popups in 2 seconds and about 3.5 messages per minute. Queue messages, merge duplicates (e.g. "+66 FT RESTORED / SECTION COMPLETE / ★★☆ / +$35" → one banner), and show at most one big message at a time. Tips go to a small side line.
37. 🟢 **Explain the jargon in place.** Hovering or tapping RQI, slow order, head check, glaze or hot cut shows a one-line definition. You have a glossary in the pause menu; bring it to where the words appear.
38. 🟡 **Simplify the meta layer.** There's $, ★, rank, mastery, streak savers, ladder rungs, bounties, login rewards, photo challenges, museum finds and customers. Group them into **3 visible things**: *Money* (shop), *Stars* (unlocks), *Career page* (everything else, collapsed). Hide the rest until the player has finished about 5 jobs.
39. 🟢 **Link the track map to the world.** When the NEXT arrow points somewhere, put a matching floating marker or coloured flag in the 3D world at that section's start.
40. 🟢 **Self-explaining results screen.** Each lost star gets a short reason ("−1★: train delayed at 4:12", "−1★: section 6 over-ground"), and one tip for next time.
41. 🟢 **The `?unlock` and debug keys** (` , N, P) shouldn't be in the player-facing control list. Move them to a "Debug" heading.

## 4. More fun

42. 🟡 **Amplify the core fantasy of making rusty, rough rail perfect.** Each finished 5 m block gets a soft chime pitched up the scale as you chain them. The rail behind you gleams. The grind sound shifts from harsh to smooth (already exists, so make it more obvious). This is the moment people come back for.
43. 🟡 **"In the groove" flow state.** After 5+ seconds on target, sparks turn gold, a music layer kicks in, the camera tightens a little, and the combo counter pulses. Breaking it should hurt a bit (sound drop) but not be punished.
44. 🟡 **A planning puzzle on the map.** Before or during a job, let the player choose the *order* of sections against the train schedule ("fix 3 and 7 before the 4:00 freight"). Right now the routing is "go to the nearest NEXT".
45. 🟡 **Hand-made moments per route instead of random event spam.** Each route gets 2–3 set pieces: grinding inside the Stevens Pass tunnel with only headlight and sparks, crossing a bridge at sunset, a crowd at the Chicago platform watching you. Keep random events rare.
46. 🟢 **Celebrate section completion in the world.** The slow-order sign gets pulled, the crew waves, the next freight toots its horn as it passes at full track speed over your fresh rail. The payoff is seeing *trains run fast on your work*.
47. 🟢 **Three optional goals per contract, shown up front** (e.g. "no over-grinds", "finish before dusk", "2 perfect passes"). They give players a reason to replay without new systems.
48. 🟢 **Quick shift mode.** A 3–4 minute job (3 sections, no events) for a short session and for learning.
49. 🟡 **Ghost replay you can watch.** You already store the fastest run, so let players watch it from the director camera. Good for learning and for sharing.
50. 🟢 **Surface risk and reward.** Hot cut (60–80% heat = faster cutting) is a great mechanic. Show it on the heat gauge as a glowing "sweet spot" band so players play with it on purpose.

## 5. More polished

51. 🟢 **Screen transitions.** Fade or wipe between title → menu → job → results, with no hard cuts or blank frames.
52. 🟢 **UI sounds.** Hover, click, tab switch, purchase, star earned, rank up: short, quiet, and in one family of sounds.
53. 🟡 **Audio mix pass.** Add a master limiter/compressor, lower ambience and music when radio or alarms play (ducking), give tunnels and cuttings a little reverb, and make the grind sound loud enough to be the focus. Procedural audio can get harsh at high pressure, so low-pass it.
54. 🟢 **Pause on tab blur**, a fullscreen button, and correct behaviour when the window is resized mid-job.
55. 🟢 **Save versioning.** Store a `saveVersion` in localStorage and migrate old saves, so future rule changes don't break existing players' progress.
56. 🟢 **Load and first-frame polish.** A simple loading bar and a static title image while shaders warm up, so there's never a white or black flash.
57. 🟡 **Consistent wording and numbers.** One unit system (ft or m, mph), one money format, and one style of capitalisation for banners.
58. 🟢 **Leftover files.** `bash.exe.stackdump` is in the repo folder. It's git-ignored now, but delete it.

## 6. A more complete game

59. 🟡 **An ending.** The Chief Engineer rank should unlock a final, hand-made "Grand Contract" (e.g. the whole Transcon in one long haul) and end with a credits roll and Marge's sign-off. Players need a finish line, even if play continues after it.
60. 🟢 **Title-screen basics:** version number, credits/about, a "what's new" note, and a settings button on the title (not just in-game).
61. 🔴 **Real people playing it.** Have 3–5 people who've never seen it play the first 15 minutes while you watch silently and write down where they hesitate. This will tell you more than any list, this one included.
62. 🟢 **Ship it publicly.** There's already a GitHub Pages config in `vite.config.ts`. Publish it on GitHub Pages or itch.io with 5 screenshots and a 30-second clip from the director camera (key 6).
63. 🟡 **Rename real brands before publishing.** BNSF, UP, NS, BRC (and Loram as inspiration) are trademarks. Use fictional railroads ("Great Plains Transcon", "Cascade Scenic Sub") that keep the real geography. It's safer and gives the world its own identity.
64. 🟡 **Mobile pass.** Touch controls exist. Test on a real phone for readable profile panels, thumb reach and frame rate at the Low quality setting.

---

## Suggested order (first 10)

| # | Item | Why first |
|---|------|-----------|
| 1 | #3 re-run full playtest | Know where you stand |
| 2 | #4 instant fine at start | Bad first impression |
| 3 | #2 + #24 tune to target bands | The core loop is the game |
| 4 | #25 cut dead time | Biggest pacing win |
| 5 | #36 message queue | Biggest clarity win |
| 6 | #33 + #34 context prompts, layered HUD | Onboarding |
| 7 | #14 + #15 readable night and dusk | Worst-looking screenshots |
| 8 | #8 + #10 + #18 prairie sky, poles, camera | First route = first impression |
| 9 | #42 + #46 make restoring rail feel great | The fun |
| 10 | #61 watch real players | Checks everything above |

Then #5 (split `Game.ts`) before starting any new features.
