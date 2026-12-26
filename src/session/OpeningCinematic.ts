/**
 * OpeningCinematic - The film that opens the game: 40 seconds, shot live in
 * the game's own world with its own trains, sky and sparks (no video file).
 *
 * This is the director. The script (shots, words, times) is
 * game/openingPlan.ts; the words and the logo are drawn by
 * ui/OpeningTitles.ts; the music is audio/OpeningTheme.ts.
 *
 *   play()    black screen, build the world, then roll. Resolves when it's
 *             over or skipped: the job menu can be shown
 *   update()  every frame while `active` (Game.update hands over to it)
 *   skip()    SPACE, ENTER, ESC, the pad's (A) or the SKIP button
 *
 * When does it play? The first time someone starts the game, and again from
 * the title screen's OPENING button: see main.ts. Never in automated test
 * runs, unless the address ends in ?opening.
 */

import * as THREE from 'three';
import type { Game } from '../Game';
import type { JobDefinition } from '../ui/JobSelect';
import { OpeningTitles } from '../ui/OpeningTitles';
import { GRIND_CAR_OFFSETS } from '../effects/GrindEffects';
import { RailProfile } from '../rail/RailProfile';
import { nextFrame, part, runInSlices, type Steps } from '../core/slices';
import { getSettings } from '../core/settings';
import { markOpeningSeen } from '../game/openingSeen';
import {
  BAR, LOGO_AT, OPENING_FREIGHT_SPEED, OPENING_SECONDS, SHOTS, STONES_DROP, cloudSpeedAt, framingAt, freightAt,
  grinderAt, grinderShown, grindingAt, shotAt, skyAt,
} from '../game/openingPlan';

/** The film set: a stretch of prairie main line, straight at first, then a long bend */
const SET: JobDefinition = {
  id: 'opening', region: 'prairie', season: 'summer', seed: 42, quiet: true,
  name: 'Opening', location: '', description: '', difficulty: 'Easy', difficultyColor: '#ffffff', basePay: 0, starsToUnlock: 0,
  trackLength: '480m', sections: 24, defectSeverity: 0.9, timeOfDay: 2,
  trackPoints: [
    new THREE.Vector3(0, 0, -10), new THREE.Vector3(0, 0, 80), new THREE.Vector3(0, 0, 170), new THREE.Vector3(1, 0, 240),
    new THREE.Vector3(8, 0, 310), new THREE.Vector3(24, 0, 380), new THREE.Vector3(42, 0, 450), new THREE.Vector3(54, 0, 530),
    new THREE.Vector3(58, 0, 610),
  ],
};

/** The first words stay up at least this long, however fast the world is built (ms) */
const FIRST_WORDS_MS = 3000;
/** Shaders still not ready after this long? Start anyway (ms) */
const PATIENCE_MS = 20000;
/** The game's normal lens (see Engine) */
const CAMERA_LENS = 60;

export class OpeningCinematic {
  /** From the black screen to the menu: Game.update hands every frame to update() */
  active = false;
  /** The film is running */
  rolling = false;
  /** Drawing a shot behind the black, to get the graphics card ready: this moment (s), or null */
  private rehearsing: number | null = null;
  /** Does the 3D world have to be drawn? (Game.ts → renderHold) */
  get drawing(): boolean { return this.rolling || this.rehearsing !== null; }

  private t = 0;
  private over = false;
  private titles: OpeningTitles | null = null;
  private done: () => void = () => {};
  private polishedTo = 0;
  private readonly fresh = RailProfile.createAREMA136RE();
  private readonly right = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();

  constructor(private readonly game: Game) {}

  /** Show the opening. Resolves when the job menu can be shown */
  play(): Promise<void> {
    markOpeningSeen(); // (now, not at the end: if anything goes wrong it won't be in the way again)
    this.active = true;
    this.titles = new OpeningTitles(() => this.skip());
    document.addEventListener('visibilitychange', this.onHidden);
    const g = this.game;
    g.startAudio();
    g.audio.onCue = (text) => { if (getSettings().captions) this.titles?.caption(text); };
    g.audio.playOpeningTheme();
    void this.prepare().then(() => { if (!this.over) this.roll(); }, (e) => {
      console.error('[STAYING ON TRACK] The opening could not be filmed:', e);
      this.skip();
    });
    return new Promise((resolve) => { this.done = resolve; });
  }

  /** Build the film set, a bit per frame, and get it all onto the graphics card */
  private async prepare(): Promise<void> {
    const g = this.game;
    const started = performance.now();
    await nextFrame();
    await nextFrame();
    if (this.over) return;
    g.engine.holdPicture(true);
    await runInSlices(this.untilSkipped(this.buildSteps()), (done) => this.titles?.setProgress(0.75 * done));
    if (this.over) return;
    g.engine.holdPicture(false);
    g.engine.prewarm();
    const wait = performance.now();
    while (!this.over && g.engine.isCompiling && performance.now() - wait < PATIENCE_MS) {
      this.titles?.setProgress(0.75 + 0.2 * Math.min(1, (performance.now() - wait) / 1500));
      await nextFrame();
    }
    await this.rehearse();
    this.titles?.setProgress(1);
    while (!this.over && performance.now() - started < FIRST_WORDS_MS) await nextFrame();
  }

  /** Skipped halfway? Then leave the set half built: the next job clears it away */
  private *untilSkipped(steps: Steps): Steps {
    for (const done of steps) {
      yield done;
      if (this.over) return;
    }
  }

  /**
   * Draw every shot (and move the logo) once, behind the black. The graphics
   * card does its last work on a thing the first time it's really drawn;
   * without this the film froze for half a second in its first shot.
   */
  private async rehearse(): Promise<void> {
    for (const shot of SHOTS) {
      for (const at of [0.1, 0.9]) {
        if (this.over) return;
        this.rehearsing = (shot.from + (shot.to - shot.from) * at) * BAR;
        this.titles?.rehearse(at);
        await nextFrame();
      }
    }
    // Then until it runs smoothly (or this computer just isn't that fast)
    const until = performance.now() + 1500;
    let last = performance.now();
    for (let smooth = 0; !this.over && smooth < 12 && last < until;) {
      await nextFrame();
      const now = performance.now();
      smooth = now - last < 34 ? smooth + 1 : 0;
      last = now;
    }
    this.game.grindEffects.stop();
  }

  private *buildSteps(): Steps {
    const g = this.game;
    yield* part(g.ensureGrinder(), 0, 0.3);
    g.currentJob = SET; // (some of the scenery asks which route this is)
    yield* part(g.world.buildWorld(SET), 0.3, 1);
    g.hud.setCinematic(true);
    g.weather.force(0);
    g.dayNight.autoAdvance = false;
    g.dayNight.setClock(skyAt(0));
  }

  /** Action! */
  private roll(): void {
    const g = this.game;
    this.t = 0;
    this.polishedTo = 0;
    this.rehearsing = null;
    this.rolling = true;
    g.world.passingTrain.film(freightAt(0) ?? 0, OPENING_FREIGHT_SPEED);
    g.audio.beginOpeningTheme();
    if (g.audioReady) g.audio.playTrainHorn();
  }

  /** Every frame, from the black screen to the end */
  update(dt: number): void {
    const g = this.game;
    if (this.over) return;
    if ([' ', 'enter', 'escape'].some((key) => g.input.wasKeyPressed(key))) { this.skip(); return; }
    if (this.rehearsing !== null) this.film(dt, this.rehearsing);
    if (!this.rolling) return;

    // Follow the music. Steady steps look smoothest, so drift toward its clock
    // instead of copying it; only after a real hold-up jump to where it is
    const before = this.t;
    this.t += dt;
    const heard = g.audio.openingTime;
    if (heard !== null) this.t = Math.abs(heard - this.t) > 0.25 ? heard : this.t + (heard - this.t) * Math.min(1, dt * 2);
    const t = this.t = Math.max(before, this.t);
    const step = t - before;
    if (t >= OPENING_SECONDS) { this.finish(); return; }

    this.cues(before, t);
    this.film(step, t);
    this.titles?.show(t);
    if (g.audioReady) this.sound(step, t);
  }

  /** Put everything where it is at `t` seconds: trains, camera, light */
  private film(step: number, t: number): void {
    const g = this.game;
    this.moveTrains(step, t);
    this.moveCamera(t);

    // The world around it
    const w = g.world;
    const pos = g.grinderPosition;
    g.dayNight.setClock(skyAt(t));
    g.dayNight.sky.update(step * (cloudSpeedAt(t) - 1), g.engine.camera.position);
    g.dayNight.grindBoost = grindingAt(t) ? 1 : 0;
    w.updateAtmosphere(step);
    w.bystanders?.update(step, pos - 50, pos + 76);
    w.slowSigns?.update(step);
    g.track.updateSegments(step);
    g.grindEffects.update(step);
    g.grinder.update(step, g.dayNight.darkness);
    g.weather.update(step, this.pos);
  }

  /** Things that happen once, when the film passes their moment */
  private cues(before: number, now: number): void {
    const g = this.game;
    const passed = (at: number) => before < at && now >= at;
    if (passed(2 * BAR)) g.world.passingTrain.clear();
    if (passed(4.4 * BAR) && g.audioReady) g.audio.playRadio(3.5);
    if (passed(6.25 * BAR) && g.audioReady) g.audio.playTrainHorn();
    if (passed(STONES_DROP)) {
      if (!getSettings().reducedFlashing) g.world.flash = 0.35;
      g.grindEffects.stoneImpact();
      if (g.audioReady) g.audio.playStoneDrop();
      g.input.rumble(0.8, 0.5, 250);
    }
    if (passed(LOGO_AT) && g.audioReady) g.audio.stopGrinding();
  }

  private moveTrains(dt: number, t: number): void {
    const g = this.game;
    const pos = grinderAt(t);
    const speed = dt > 0 ? (pos - g.grinderPosition) / dt : 0;
    g.grinderPosition = pos;
    g.grinderSpeed = Math.abs(speed) < 30 ? speed : 0; // (a jump between two shots isn't a speed)
    g.grinder.group.visible = grinderShown(t);
    g.ghostReplay.placeCars(pos);

    const freight = freightAt(t);
    if (freight !== null) g.world.passingTrain.film(freight, OPENING_FREIGHT_SPEED);
    g.world.passingTrain.update(0, pos, g.dayNight.darkness);

    // The stones start down a moment early (in the black), so they're on the rail on the beat
    const grinding = grindingAt(t);
    g.grinder.setGrinding(t >= STONES_DROP - 0.5);
    g.grindEffects.stoneHeat = 0.75;
    g.grindEffects.comboBoost = 0.7;
    g.grindEffects.setState(g.track, pos, grinding, grinding ? 70 : 0);
    if (grinding && this.rolling) this.polish(dt, pos); // (the rail stays worn while we rehearse)
  }

  /** The machines and the night (the music has its own clock: OpeningTheme.ts) */
  private sound(dt: number, t: number): void {
    const g = this.game;
    const grinding = grindingAt(t);
    if (grinding && t < LOGO_AT) g.audio.startGrinding(0.4, 0.5);
    if (grinderShown(t)) g.audio.setDieselSpeed(g.grinderSpeed, grinding ? 0.6 : 0.2);
    g.audio.updateAmbience(dt, g.dayNight.darkness, 0, 0, 0);
  }

  /** The rail under the stones glows; behind them it's bright steel in its proper shape */
  private polish(dt: number, pos: number): void {
    const track = this.game.track;
    for (const car of GRIND_CAR_OFFSETS) {
      for (const z of [-4, 0, 4]) {
        const i = track.getSegmentIndex(pos + car + z);
        track.leftSegments[i].heatUp(3 * dt);
        track.rightSegments[i].heatUp(3 * dt);
      }
    }
    const last = track.getSegmentIndex(pos - 6); // (behind the third car's stones)
    // (a few per frame: when the grinder jumps to its next shot there's a lot of rail to do)
    for (let n = 0; this.polishedTo <= last && n < 6; this.polishedTo++, n++) {
      for (const rail of ['left', 'right'] as const) {
        const profile = track.getProfile(this.polishedTo, rail);
        profile.points.forEach((p, k) => { p.y = this.fresh[k]?.y ?? p.y; });
        profile.markChanged();
        track.rebuildSegment(this.polishedTo, rail);
        track[rail === 'left' ? 'leftSegments' : 'rightSegments'][this.polishedTo].setGrindProgress(1);
      }
    }
  }

  private moveCamera(t: number): void {
    const now = shotAt(t);
    if (!now) return; // (black: leave the camera where it is)
    const g = this.game;
    const { shot, at } = now;
    const still = getSettings().reducedMotion;
    const [ahead, right, up, lookAhead, lookRight, lookUp, lens] = framingAt(shot, at, still ? 0.25 : 1, g.engine.camera.aspect < 1);
    const from = shot.on === 'grinder' ? g.grinderPosition : 0;
    this.place(this.pos, from + ahead, right, up);
    this.place(this.look, from + lookAhead, lookRight, lookUp);
    // Never inside a bank or a hill
    const ground = g.camera.solidHeightAt?.(this.pos.x, this.pos.z) ?? -Infinity;
    this.pos.y = Math.max(this.pos.y, ground + 0.4);
    // The ground shakes under a train: two waves that never line up
    if (shot.shake && !still && getSettings().screenShake) {
      const k = shot.shake[0] + (shot.shake[1] - shot.shake[0]) * at;
      this.pos.x += k * (0.6 * Math.sin(t * 41) + 0.4 * Math.sin(t * 67 + 1.7));
      this.pos.y += k * (0.6 * Math.sin(t * 47 + 0.8) + 0.4 * Math.sin(t * 73 + 4.1));
    }
    const camera = g.engine.camera;
    camera.position.copy(this.pos);
    camera.lookAt(this.look);
    if (camera.fov !== lens) { camera.fov = lens; camera.updateProjectionMatrix(); }
    // Tie plates and clips are only drawn around one spot: where we're looking
    g.world.trackDetail?.update(from + ahead);
  }

  /** A spot `ahead` metres along the line, `right` metres sideways and `up` metres above the rail */
  private place(out: THREE.Vector3, ahead: number, right: number, up: number): void {
    const p = this.game.track.getTrackPoint(ahead);
    this.right.set(p.right.x, 0, p.right.z).normalize(); // (flat: on a banked curve it tilts)
    out.copy(p.position).addScaledVector(this.right, right);
    out.y = p.position.y + up;
  }

  /** The player has seen enough */
  skip(): void {
    if (this.over) return;
    this.over = true;
    this.game.audio.stopOpeningTheme(0.4);
    void this.titles?.blackout().then(() => this.finish());
  }

  /** Hand the game over exactly as it would be without the film */
  private finish(): void {
    const g = this.game;
    this.over = true;
    this.rolling = this.active = false;
    this.rehearsing = null;
    document.removeEventListener('visibilitychange', this.onHidden);
    g.engine.holdPicture(false);
    g.engine.camera.fov = CAMERA_LENS;
    g.engine.camera.updateProjectionMatrix();
    g.dayNight.autoAdvance = true;
    g.dayNight.grindBoost = 0;
    g.weather.auto = true;
    g.grindEffects.stoneHeat = g.grindEffects.comboBoost = 0;
    g.grindEffects.stop();
    g.grinderSpeed = 0;
    if (g.grinder) { g.grinder.setGrinding(false); g.grinder.group.visible = true; }
    g.world.passingTrain?.clear();
    if (g.audioReady) { g.audio.stopGrinding(); g.audio.setDieselSpeed(0); }
    g.hud?.setCinematic(false);
    g.currentJob = null; // (so the first job is still the first job)
    this.done(); // the job menu appears under the titles...
    this.titles?.close(); // ...and they fade away over it
    this.titles = null;
  }

  /** Another tab in front: the pictures stop, so the music waits too */
  private readonly onHidden = (): void => { this.game.audio.wait(document.hidden); };
}
