/**
 * Game - the main game class: builds every system and runs the frame loop.
 *
 * Game.ts is the orchestrator. It owns the long-lived systems (renderer,
 * input, camera, audio, sky, weather, HUD widgets, menus) and the grinder's
 * own state (position, speed, stone angle / pressure / heat / life), and it
 * decides what runs each frame. The work itself lives in src/session/:
 *
 *   world    (WorldBuilder)       - the per-job 3D world, sky / weather looks, tunnels
 *   session  (JobSession)         - section progress, scoring, combo, slow orders, job setup
 *   events   (EventDirector)      - fires, crews, faults, emergencies, stone changes...
 *   grinding (GrindingController) - driving, stone controls, removing metal
 *   hud      (HudController)      - HUD readouts, event pill, cards, coach, hints
 *   results  (JobResults)         - inspection pass, results screen, career bookkeeping
 *
 * Each module gets a reference to this Game and reads / writes shared state
 * through it (for example `game.session.segmentCompleted`).
 *
 * The play-test scripts (scripts/playtest.mjs, scripts/visual-check.mjs) use
 * `window.game`, so a few things stay reachable here even though they moved
 * (see the "Read by the play-test scripts" getters below). The bot also
 * replaces completeSegment / setEvent / showCard on this object to log them,
 * so the modules always call those through the Game, never directly.
 */

import { Engine } from './core/Engine';
import { InputManager } from './core/InputManager';
import { GAME_SECTION_LENGTH } from './rail/RailTrack';
import { RailProfile } from './rail/RailProfile';
import { ProfileRenderer } from './rail/ProfileRenderer';
import { RailGrinder } from './world/RailGrinder';
import { DayNightCycle } from './world/DayNightCycle';
import { Weather } from './world/Weather';
import { GrindEffects } from './effects/GrindEffects';
import { GroundMist } from './world/GroundMist';
import { AudioManager } from './audio/AudioManager';
import { GuidedTutorial } from './ui/GuidedTutorial';
import { TrackMap } from './ui/TrackMap';
import { FloatingScore } from './ui/FloatingScore';
import { RadioDispatch, type RadioFacts } from './ui/RadioDispatch';
import { InspectionReport } from './ui/InspectionReport';
import { JobSelect, type JobDefinition } from './ui/JobSelect';
import { CameraController } from './core/CameraController';
import { RevenueTrainDeadline } from './world/RevenueTrainDeadline';
import type { TargetProfile } from './types/rail';
import { GRIND_SPEED } from './game/rules';
import { getSettings, updateSettings, onSettingsChange } from './core/settings';
import { SettingsMenu } from './ui/SettingsMenu';
import { Toast } from './ui/Toast';
import { LinesideFire } from './world/LinesideFire';
import { lessonFor } from './game/lessons';
import { TRACK_CLASSES, weatherModifiers, type StoneGrade } from './game/depth';
import { TouchControls } from './ui/TouchControls';
import { loadGhost, ghostAt, GHOST_STEP, loadStats, selectedLivery } from './game/meta';
import { crewBeat, margeRemark, nextStoryBeat, markStorySeen } from './game/story';
import { CUSTOMERS } from './game/ops';
import { CabView } from './ui/CabView';
import { Hints } from './ui/Hints';
import { isColorblindMode, toggleColorblindMode } from './ui/palette';
import { loadCareer, upgradeEffects } from './game/career';
import { PerfOverlay } from './ui/PerfOverlay';
import { PhotoMode } from './ui/PhotoMode';
import { loadQuality, cycleQuality, QUALITY_PRESETS, isQualityManual, saveAutoQuality, type QualityLevel } from './core/quality';
import { QualityWatcher } from './core/autoQuality';
import { WorldBuilder } from './session/WorldBuilder';
import { JobSession } from './session/JobSession';
import { EventDirector } from './session/EventDirector';
import { GrindingController } from './session/GrindingController';
import { HudController } from './session/HudController';
import { JobResults } from './session/JobResults';
import { Moments } from './session/Moments';
import { GhostReplay } from './session/GhostReplay';
import { OpeningCinematic } from './session/OpeningCinematic';
import { pickNextTarget } from './game/planning';
import { fadeOut, fadeIn, showLoading, setLoadingProgress } from './ui/ScreenFade';
import { nextFrame, part, runInSlices, runNow, type Steps } from './core/slices';
import { goalsFor, goalsNote, type Goal } from './game/goals';
import { warmUpHud } from './ui/warmHud';

export class Game {
  // ---- Long-lived systems ----
  engine: Engine;
  input: InputManager;
  profileRenderer: ProfileRenderer;
  profileRendererRight!: ProfileRenderer;
  dayNight: DayNightCycle;
  grindEffects: GrindEffects; // sparks, work lights, contact glow
  groundMist: GroundMist;
  audio: AudioManager;
  /** Audio is only started on the first click / key press */
  audioReady: boolean = false;
  trackMap: TrackMap;
  floatingScore: FloatingScore;
  radioDispatch: RadioDispatch;
  private perfOverlay: PerfOverlay;
  weather: Weather;
  inspectionReport: InspectionReport;
  jobSelect: JobSelect;
  guidedTutorial: GuidedTutorial;
  /** Camera views, screen shake, inspection cinematic */
  camera: CameraController;
  /** Free camera, hidden HUD, save PNG (key F) */
  photoMode: PhotoMode;
  /** Revenue train countdown + "missed window" penalty */
  deadline: RevenueTrainDeadline;
  private settingsMenu!: SettingsMenu;
  toast = new Toast();
  cabView = new CabView();
  /** Grass fire beside the line (made once, reset per job) */
  fire = new LinesideFire();
  touch!: TouchControls;
  hints!: Hints;
  private pauseMenu!: HTMLElement;
  /** Graphics quality preset (key G) */
  private quality: QualityLevel = loadQuality();
  /** Steps the preset down when play is slow, until the player picks one (autoQuality.ts) */
  private qualityWatcher = new QualityWatcher();
  /** The player chose the preset with G: leave it alone */
  private qualityManual = isQualityManual();
  /** Career upgrade multipliers for the current job (heat / removal / contact width) */
  upgrades = upgradeEffects(loadCareer().upgrades);
  /** Rail grinder consist (built by ensureGrinder) */
  grinder!: RailGrinder;

  // ---- The modules in src/session/ (see the header comment) ----
  readonly world: WorldBuilder;
  readonly session: JobSession;
  readonly events: EventDirector;
  readonly grinding: GrindingController;
  readonly hud: HudController;
  readonly results: JobResults;
  /** Block chimes, the groove, set pieces, celebrations, map planning (#42-#46) */
  readonly moments: Moments;
  /** "Watch best run": replays a stored ghost with the director camera (#49) */
  readonly ghostReplay: GhostReplay;
  /** The film before the job menu, the first time (session/OpeningCinematic.ts) */
  readonly opening: OpeningCinematic;

  // ---- Where we are ----
  currentJob: JobDefinition | null = null;
  /** Route RQI before any grinding (shown on the results screen) */
  preJobRQI: number = 0;
  gameStarted: boolean = false;
  isFirstJob: boolean = true;
  jobComplete: boolean = false;
  isPaused: boolean = false;
  inspectionPass: boolean = false;
  playTime: number = 0; // seconds of active play this job (not paused)
  /** A job is loading behind the fade curtain (see loadJob): the game waits */
  loading = false;
  /** This job's three optional goals (game/goals.ts), shown on the pre-job report; [] if none */
  jobGoals: Goal[] = [];

  /** The profile the rail should be ground to (changes with the route's track class) */
  targetProfile: TargetProfile;

  // ---- The grinder ----
  grinderPosition: number = 50;
  grinderSpeed: number = 0;
  isGrinding: boolean = false;
  /** Stone configuration — independent per rail */
  stoneAngle: { left: number; right: number } = { left: 0, right: 0 };
  stonePressure: { left: number; right: number } = { left: 50, right: 50 };
  stoneHeat: number = 0;
  overheatWarning: boolean = false;
  /** 0..100 how much grinding the stones have left in them */
  stoneLife = 100;
  /** Grinding speed the player has set with W / S (m/s) */
  grindSpeedSetting = GRIND_SPEED;
  stoneGrade: StoneGrade = 'standard';
  /** Grade fitted at the next stone change (key I cycles it) */
  nextStoneGrade: StoneGrade = 'standard';

  // ---- Read by the play-test scripts (and handy everywhere) ----
  get track() { return this.world.track; }
  /** Number of scored game sections on the current track */
  get sectionCount(): number { return this.track.sectionCount; }
  /** Total length of the current track spline, in metres */
  get trackLength(): number { return this.track.totalLength; }
  get segmentCompleted() { return this.session.segmentCompleted; }
  get completedCount() { return this.session.completedCount; }
  get segmentPasses() { return this.session.segmentPasses; }
  get segmentStars() { return this.session.segmentStars; }
  get sectionKinds() { return this.session.sectionKinds; }
  get emergency() { return this.session.emergency; }
  get features() { return this.session.features; }
  get holdsUsed() { return this.session.holdsUsed; }
  get eventText() { return this.hud.eventText; }

  /** Finish a section (stars, bonuses, celebration). See JobSession.completeSegment. */
  completeSegment(sectionIndex: number, accuracy: number, accepted = false): void {
    this.session.completeSegment(sectionIndex, accuracy, accepted);
  }
  /** Show a job event in the event pill ('' hides it). See HudController.setEvent. */
  setEvent(text: string): void {
    this.hud.setEvent(text);
  }
  /** The card at the top right. See HudController.showCard. */
  showCard(kicker: string, title: string, bodyHTML: string, seconds: number): void {
    this.hud.showCard(kicker, title, bodyHTML, seconds);
  }

  /**
   * Worst spots on a profile, remembered until the profile changes (finding
   * them means comparing every point, and drawProfiles runs every frame).
   */
  worstZonesFor(profile: RailProfile): Array<{ centerX: number; severity: number }> {
    const cached = this._zoneCache.get(profile);
    if (cached && cached.version === profile.version) return cached.zones;
    const zones = profile.findWorstZones(this.targetProfile, 3);
    this._zoneCache.set(profile, { version: profile.version, zones });
    return zones;
  }
  private _zoneCache = new WeakMap<RailProfile, { version: number; zones: Array<{ centerX: number; severity: number }> }>();

  /** Build the grinder consist if it isn't built yet (see the constructor) */
  *ensureGrinder(): Steps {
    this.grinderSteps ??= this.buildGrinder();
    // (picked a job while the train was half built? Then this finishes it)
    while (!this.grinder && !this.grinderSteps.next().done) yield 0;
  }
  private grinderSteps: Steps | null = null;
  private *buildGrinder(): Steps {
    const grinder = new RailGrinder();
    yield* grinder.build();
    this.engine.scene.add(grinder.group);
    const l = selectedLivery();
    grinder.setLivery(l.body, l.trim);
    grinder.setUpgrades(loadCareer().upgrades);
    this.grinder = grinder;
  }

  /**
   * Photo mode frame: game logic frozen, but the world keeps living —
   * sparks fall, dust drifts, sky/weather animate, and N/P still work.
   */
  private updatePhotoMode(dt: number): void {
    const target = this.photoMode.update(dt, this.track);
    this.world.updateAtmosphere(dt);
    this.grindEffects.update(dt);
    this.weather.update(dt, target);
    if (this.input.wasKeyPressed('n')) this.dayNight.cycleTime();
    if (this.input.wasKeyPressed('p')) this.weather.toggle();
  }

  /**
   * Automatic graphics quality (core/autoQuality.ts): while the player hasn't
   * picked a preset with G, step down one level when play has been slow for
   * a few seconds. Only real play counts (not menus, loading or pauses).
   */
  private watchQuality(): void {
    // (Not in automated test runs: screenshots and the bot need a fixed preset)
    if (this.qualityManual || navigator.webdriver) return;
    const playing = this.gameStarted && !this.isPaused && !this.jobComplete && !this.inspectionPass
      && !this.loading && !this.settingsMenu.isOpen && !this.photoMode.active && !this.ghostReplay.active
      && !this.engine.isCompiling && document.visibilityState === 'visible';
    const next = this.qualityWatcher.frame(this.engine.frameMs, playing, this.quality);
    if (!next) return;
    this.quality = next;
    saveAutoQuality(next); // start there next time too
    this.applyQuality();
    this.floatingScore.show(`GRAPHICS: ${next.toUpperCase()} (AUTO · G TO CHANGE)`, '#ffffff', undefined, undefined, 'low');
  }

  /**
   * Turn the current quality preset into renderer settings. These all apply
   * live, straight away.
   *
   * Not live: `sceneryDetail` (terrain grid density, lineside grass). That is
   * baked into the world's meshes when a job's world is built (Environment
   * reads the saved preset then), so changing quality mid-job leaves the
   * current scenery exactly as it is - nothing breaks - and the new detail
   * level is used from the next job (or restart). Rebuilding the whole world
   * mid-job would cause a long hitch, so we don't.
   */
  private applyQuality(): void {
    const q = QUALITY_PRESETS[this.quality];
    this.engine.bloomEnabled = q.bloom;
    this.engine.edges.value = q.outlines ? 1 : 0;
    this.engine.fpsCap = q.fpsCap;
    this.engine.setPixelBoost(q.pixelBoost);
    // Only turning shadows ON mid-job needs new shaders: compile them in the
    // background (the picture holds for a moment) rather than freezing
    if (this.engine.setShadows(q.shadowMapSize, this.gameStarted) && this.gameStarted) this.engine.prewarm(false);
    this.groundMist.group.visible = q.mist;
    this.grindEffects.dustAmount = q.dustAmount;
  }

  /**
   * @param audioContext - made on the title click (a user gesture), if available
   * @param continueJob - CONTINUE on the title screen: start this job straight away
   * @param withOpening - show the opening film before the job menu
   */
  constructor(audioContext?: AudioContext, continueJob?: JobDefinition, withOpening = false) {
    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;

    this.engine = new Engine(canvas);
    this.input = new InputManager();
    this.profileRenderer = new ProfileRenderer('profile-left');
    this.profileRendererRight = new ProfileRenderer('profile-right');
    this.profileRendererRight.mirrored = true;

    // The session modules (src/session/). The HUD caches its DOM elements now.
    this.world = new WorldBuilder(this);
    this.session = new JobSession(this);
    this.events = new EventDirector(this);
    this.grinding = new GrindingController(this);
    this.hud = new HudController(this);
    this.results = new JobResults(this);

    // Pause menu
    this.pauseMenu = document.getElementById('pause-menu')!;
    document.getElementById('pause-resume')!.addEventListener('click', () => this.togglePause());
    document.getElementById('pause-restart')!.addEventListener('click', () => {
      this.togglePause();
      if (this.currentJob) this.loadJob(this.currentJob);
    });
    // Pause when the player leaves mid-job: another tab, another window, or
    // the browser minimised (menus don't need it: nothing runs there).
    // Automated browsers (the play-test bot) are skipped: they can lose
    // focus at any moment and would pause themselves.
    const autoPause = () => {
      if (navigator.webdriver) return;
      if (this.gameStarted && !this.jobComplete && !this.inspectionPass && !this.isPaused && !this.loading
          && !this.photoMode.active) this.togglePause();
    };
    window.addEventListener('blur', autoPause);
    document.addEventListener('visibilitychange', () => { if (document.hidden) autoPause(); });
    document.getElementById('pause-quit')!.addEventListener('click', () => {
      this.togglePause();
      this.startJobSelect();
    });
    document.getElementById('pause-settings')!.addEventListener('click', () => this.settingsMenu.open('settings'));
    document.getElementById('pause-help')!.addEventListener('click', () => this.settingsMenu.open('controls'));
    document.getElementById('pause-glossary')!.addEventListener('click', () => this.settingsMenu.open('glossary'));

    this.targetProfile = {
      name: 'AREMA 136RE Standard',
      points: RailProfile.createAREMA136RE(),
      tolerance: 0.05,
    };

    // Ground (persistent — repositioned per job)
    const ground = this.world.createGround();

    // Rail grinder consist: built just after the job menu appears (it takes a
    // moment to merge its ~4,000 parts, and nobody sees it until a job starts).
    // Only a few ms per frame, so the menu stays smooth. Is a job picked first?
    // Then rebuildSteps finishes the train.
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    const build = () => { void runInSlices(this.ensureGrinder(), undefined, 6); };
    if (idle) idle(build); else setTimeout(build, 50);

    // Day/night cycle with rich color palettes
    this.dayNight = new DayNightCycle(
      this.engine.scene,
      this.engine.directionalLight,
      this.engine.ambientLight,
      this.engine.renderer,
      { bloom: this.engine.bloom, grade: this.engine.grade },
    );
    this.dayNight.setGroundMesh(ground);

    // Sparks, work lights, contact glow
    this.grindEffects = new GrindEffects(this.engine.scene);
    this.grindEffects.attachBloom(this.engine.bloom); // lets celebrateBlock() pulse the glow

    // Low-lying haze around the grinder (density/colour follow time of day)
    this.groundMist = new GroundMist();
    this.engine.scene.add(this.groundMist.group);
    this.applyQuality(); // bloom / shadows / mist / dust from the saved preset

    // Audio
    this.audio = new AudioManager();
    if (audioContext) {
      // The title click opened the audio device (the slow part); build the
      // sound graph now but stay silent in the menu, as before. The first
      // click / key press in the menu just resumes it (see initAudio below).
      this.audio.init(audioContext);
      void audioContext.suspend();
    }

    // Track map
    this.trackMap = new TrackMap();

    // Floating scores
    this.floatingScore = new FloatingScore();

    // Camera + revenue-train deadline
    this.camera = new CameraController(this.engine.camera);
    this.photoMode = new PhotoMode(this.engine, this.camera, this.input);
    this.deadline = new RevenueTrainDeadline({
      trackMap: this.trackMap,
      floatingScore: this.floatingScore,
      audio: this.audio,
      isAudioReady: () => this.audioReady,
      sendTrain: (seconds) => this.world.passingTrain.sendRevenueTrain(this.grinderPosition, seconds),
    });

    // Radio dispatch (each message plays the radio squelch and dips the music)
    this.radioDispatch = new RadioDispatch();
    this.radioDispatch.onShow = (seconds) => { if (this.audioReady) this.audio.playRadio(seconds); };
    this.perfOverlay = new PerfOverlay();
    // The "more fun" layer (block chimes, groove, set pieces, celebrations,
    // map planning) and the best-run replay: see src/session/Moments.ts
    this.moments = new Moments(this);
    this.ghostReplay = new GhostReplay(this);
    this.opening = new OpeningCinematic(this);

    // Weather
    this.weather = new Weather();
    this.engine.scene.add(this.weather.group);

    // Headlight beam at the front of the consist (fades in as it gets dark)
    this.world.createConsistLights();

    // Inspection report, job selection, guided tutorial
    this.inspectionReport = new InspectionReport();
    this.jobSelect = new JobSelect();
    this.settingsMenu = new SettingsMenu({
      getQuality: () => this.quality,
      cycleQuality: () => { this.quality = cycleQuality(this.quality); this.qualityManual = true; this.applyQuality(); },
      getColorblind: () => isColorblindMode(),
      toggleColorblind: () => { toggleColorblindMode(); },
    });
    // The job menu's Credits button plays the ending theme
    this.jobSelect.audio = this.audio;
    // A settings button on the job menu too
    this.jobSelect.onOpenSettings = () => this.settingsMenu.open('settings');
    this.hints = new Hints();
    this.engine.scene.add(this.fire.group, this.fire.sprayObject);
    this.touch = new TouchControls(this.input);
    this.photoMode.onSaved = () => this.events.checkPhotoChallenges();
    this.input.setKeymap(getSettings().keymap);
    onSettingsChange((s) => this.input.setKeymap(s.keymap));
    this.jobSelect.onLiveryChange = () => {
      const l = selectedLivery();
      this.grinder?.setLivery(l.body, l.trim);
    };
    onSettingsChange((s) => {
      if (this.audioReady) this.audio.setVolumes(s.masterVolume, s.effectsVolume, s.ambienceVolume, s.musicVolume);
      this.camera.motionScale = s.reducedMotion ? 0.3 : 1;
      this.camera.shakeScale = s.screenShake ? 1 : 0;
      this.engine.hitStopEnabled = !s.reducedMotion;
      this.engine.timeScale = s.gameSpeed;
      this.hints.enabled = s.hints;
      this.profileRenderer.simple = this.profileRendererRight.simple = s.simpleProfile;
      // Bigger HUD (text and panels) without touching every style
      for (const id of ['top-bar', 'profile-container', 'track-map', 'combo-pill', 'control-hint', 'radio-dispatch', 'deadline-bar']) {
        const el = document.getElementById(id);
        if (el) (el.style as CSSStyleDeclaration & { zoom: string }).zoom = String(s.uiScale);
      }
    });
    this.guidedTutorial = new GuidedTutorial();

    // (No world is built yet: the job-select screen covers everything, and the
    // world is built for whichever job the player picks. Building one just as
    // a hidden backdrop cost ~0.3 s plus compiling all its shaders on the first
    // frame, which froze the page for up to a second after clicking start.)
    // Compile what exists now (sky, ground, effects) in the background:
    this.engine.prewarm();

    // Show job selection screen first (or go straight into CONTINUE's job)
    // (A returning player, who has finished a job before, doesn't get the
    // guided first job again: their jobs show the pre-job report and goals.)
    if (continueJob || loadStats().jobs > 0) { this.isFirstJob = false; this.guidedTutorial.setReplay(); }
    if (withOpening) void this.opening.play().then(() => { this.startJobSelect(); setTimeout(() => this.warmHud(), 900); });
    else this.startJobSelect(continueJob);
    // Get the browser ready to draw the HUD while the menu is being read (after
    // the title's fade). Picked a job first? Then the loading screen waits for it
    if (!continueJob && !withOpening) setTimeout(() => this.warmHud(), 700);

    // Register update loop
    this.engine.onUpdate(this.update.bind(this));
    // Only draw the 3D scene while it can actually change: during play, the
    // inspection pass and photo mode. In menus, reports and the pause menu
    // the world is frozen, so the last frame is simply kept on screen.
    this.engine.renderHold = () => !(this.photoMode.active || this.inspectionPass || this.opening.drawing
      || (this.gameStarted && !this.jobComplete && !this.isPaused));

    // Start the sound on the first click or key press
    window.addEventListener('keydown', () => this.startAudio(), { once: true });
    window.addEventListener('click', () => this.startAudio(), { once: true });
    // (The profile displays and HUD are drawn once a job's world exists:
    // update() refreshes them every frame of play.)
  }

  /** Browsers only allow sound after a click or key press: from then on, this turns it on */
  startAudio(): void {
    if (this.audioReady) return;
    this.audio.init();
    this.audioReady = true;
    const st = getSettings();
    this.audio.setVolumes(st.masterVolume, st.effectsVolume, st.ambienceVolume, st.musicVolume);
  }

  // ---- MAIN UPDATE LOOP ----

  private togglePause(): void {
    this.hints.hideNow();
    if (!this.gameStarted || this.jobComplete || this.inspectionPass) return;
    this.isPaused = !this.isPaused;
    this.pauseMenu.style.display = this.isPaused ? 'flex' : 'none';
    if (this.isPaused) this.hud.fillPauseStats();
  }

  private update(dt: number): void {
    const world = this.world;
    const session = this.session;
    // Settings toggles work everywhere, including menus
    this.input.pollGamepad();
    this.touch?.setVisible(this.gameStarted && !this.jobComplete && !this.inspectionPass && !this.isPaused);
    this.touch?.syncGrinding(this.isGrinding);
    this.perfOverlay.update(this.engine.renderer.info.render);
    this.watchQuality();
    // The opening film runs itself
    if (this.opening.active) { this.opening.update(dt); this.input.endFrame(); return; }
    // The groove (#43) only lasts while a job is really being played
    if (!this.gameStarted || this.isPaused || this.jobComplete || this.inspectionPass || this.loading
        || this.settingsMenu.isOpen || this.photoMode.active) this.moments.idle();
    // Settings menu (H — O is the right stone's angle key); while it's open the game is paused
    if (this.settingsMenu.isOpen) { this.input.endFrame(); return; }
    // A job is loading behind the fade curtain: wait until it's shown
    if (this.loading) { this.input.endFrame(); return; }
    // Watching a best run (#49): it drives itself, ESC ends it
    if (this.ghostReplay.active) { this.ghostReplay.update(dt); this.input.endFrame(); return; }
    if (this.input.wasKeyPressed('h')) {
      const wasPlaying = this.gameStarted && !this.isPaused && !this.jobComplete && !this.inspectionPass;
      if (wasPlaying) this.togglePause();
      this.settingsMenu.open('settings', () => { if (wasPlaying && this.isPaused) this.togglePause(); });
      this.input.endFrame();
      return;
    }
    if (this.input.wasKeyPressed('v')) updateSettings({ simpleProfile: !getSettings().simpleProfile });
    this.hud.updateLoadingTip(dt);
    if (this.input.wasKeyPressed('`')) this.perfOverlay.toggle();
    if (this.input.wasKeyPressed('g')) {
      this.quality = cycleQuality(this.quality);
      this.qualityManual = true;
      this.applyQuality();
      this.floatingScore.show(`GRAPHICS: ${this.quality.toUpperCase()}`, '#ffffff');
    }
    if (this.input.wasKeyPressed('c')) {
      // Track map and profile displays read the palette every time they draw
      const on = toggleColorblindMode();
      this.floatingScore.show(on ? 'COLOUR-BLIND PALETTE ON' : 'COLOUR-BLIND PALETTE OFF', '#ffffff');
    }

    // F toggles photo mode during play; ESC also leaves it
    const canPhoto = this.gameStarted && !this.jobComplete && !this.inspectionPass && !this.isPaused;
    if (canPhoto && (this.input.wasKeyPressed('f')
        || (this.photoMode.active && this.input.wasKeyPressed('escape')))) {
      this.photoMode.setActive(!this.photoMode.active, this.track, this.grinderPosition);
      this.input.endFrame();
      return;
    }
    if (this.photoMode.active) {
      this.updatePhotoMode(dt);
      this.input.endFrame();
      return;
    }

    // R restarts the current job (only during active play — never from menus)
    if (this.input.wasKeyPressed('r') && this.gameStarted && !this.jobComplete
        && !this.inspectionPass && this.currentJob) {
      this.loadJob(this.currentJob); // (like Restart in the pause menu)
      this.input.endFrame();
      return;
    }

    // ESC toggles pause during gameplay
    if (this.input.wasKeyPressed('escape') && this.gameStarted && !this.jobComplete && !this.inspectionPass) {
      this.togglePause();
    }

    // While paused, render the frozen scene but skip all game logic
    if (this.isPaused) {
      this.input.endFrame();
      return;
    }

    if (this.inspectionPass) {
      this.results.handleInspectionPass(dt);
      const from = this.grinderPosition - 50, to = this.grinderPosition + 76;
      world.trackDetail?.update(this.grinderPosition);
      world.bystanders?.update(dt, from, to);
      world.crews?.update(dt, from, to);
      world.wildlife?.update(dt, to, from, this.dayNight.darkness > 0.6);
      world.updateAtmosphere(dt);
      // The world keeps moving: rails cool and stop flashing, sparks fall, rain
      // and snow keep coming down (all of this used to freeze here, which left
      // the last section glaring white until the report)
      this.track.updateSegments(dt);
      this.grindEffects.update(dt);
      this.weather.update(dt, this.track.getTrackPoint(this.grinderPosition).position);
      this.radioDispatch.update(dt, true);
      this.updateTravelSounds(dt, 1);
      this.grinder.update(dt, this.dayNight.darkness);
      // The last slow-order sign is pulled, and a freight runs alongside at
      // full track speed over the finished line (#46)
      world.slowSigns?.update(dt);
      if (this.results.running) this.moments.updateInspection();
      else this.moments.idle(); // (the last section's groove ends with it)
      world.passingTrain.update(dt, this.grinderPosition, this.dayNight.darkness);
      this.input.endFrame();
      return;
    }

    if (!this.gameStarted || this.jobComplete) {
      this.input.endFrame();
      return;
    }

    // Guided tutorial
    const tutResult = this.guidedTutorial.update(dt, {
      isGrinding: this.isGrinding,
      speed: this.grinderSpeed,
      angleChanged: this.input.isKeyDown('q') || this.input.isKeyDown('e') || this.input.isKeyDown('u') || this.input.isKeyDown('o'),
      pressureChanged: this.input.isKeyDown('a') || this.input.isKeyDown('d') || this.input.isKeyDown('j') || this.input.isKeyDown('l'),
      sectionsCompleted: session.completedCount,
    });
    // Auto-move during early tutorial
    if (tutResult.autoMove && !this.isGrinding && this.grinderSpeed < 1.5) {
      this.grinderSpeed = 1.5;
    }

    this.playTime += dt;
    this.grinding.checkSignOff(dt);
    this.grinding.handleGrinderMovement(dt);
    world.trackDetail?.update(this.grinderPosition);
    this.grinding.handleGrinding(dt);
    // Block chimes, the groove, set pieces, celebrations (src/session/Moments.ts)
    this.moments.update(dt);
    this.camera.update(dt, this.track, this.grinderPosition, this.grinderSpeed);
    world.updateAtmosphere(dt);
    this.grindEffects.update(dt);
    this.grinder.update(dt, this.dayNight.darkness);
    world.slowSigns?.update(dt);

    // Rail segment animations (hot rail cooling, completion flash) — only the
    // few segments that are actually animating get updated
    this.track.updateSegments(dt);

    // Profiles are redrawn inside handleGrinding while grinding; keep them live while driving too
    if (!this.isGrinding) {
      this.grinding.drawProfiles(
        this.track.getSegmentIndex(this.grinderPosition),
        this.track.getSectionIndex(this.grinderPosition));
    }

    // Update audio
    // (rail condition affects the wheel sound: completed sections are smooth)
    const under = this.track.getSectionIndex(this.grinderPosition);
    this.updateTravelSounds(dt, under >= 0 && session.segmentCompleted[under] ? 1 : 0);

    // Passing trains
    world.passingTrain.revenueIn = this.deadline.secondsLeft;
    world.passingTrain.update(dt, this.grinderPosition, this.dayNight.darkness);
    this.events.updateJobEvents(dt);

    // Radio dispatch
    this.radioDispatch.update(dt, this.hud.cardBusyUntil > performance.now() || !!this.hud.eventText, this.radioFacts);

    // Track map + next target
    // Normalize grinder position to the section area (offset to end of last section)
    const secOffset = this.track.sectionOffset;
    const secEnd = secOffset + this.sectionCount * GAME_SECTION_LENGTH;
    this.trackMap.setGrinderPosition((this.grinderPosition - secOffset) / (secEnd - secOffset));
    // Find nearest unfinished section (clamp so lead-in/run-out still points somewhere sensible),
    // unless the player chose one on the track map (#44: game/planning.ts)
    const curSec = Math.max(0, Math.min(this.sectionCount - 1,
      Math.floor((this.grinderPosition - secOffset) / GAME_SECTION_LENGTH)));
    const nextTarget = pickNextTarget(session.segmentCompleted, curSec, this.trackMap.chosenTarget);
    this.trackMap.setNextTarget(nextTarget);
    this.hud.setNextTarget(nextTarget); // the NEXT pill and the NEXT flag in the world
    // Ghost: record this run, and show where your best run was at this moment
    const runT = (this.grinderPosition - secOffset) / (secEnd - secOffset);
    session.ghostTimer += dt;
    if (session.ghostTimer >= GHOST_STEP) {
      session.ghostTimer -= GHOST_STEP;
      session.ghostSamples.push(Math.max(0, Math.min(1, runT)));
      this.ghostReplay.recordSample(this.isGrinding); // stones down? (for "Watch best run")
    }
    if (session.ghost) this.trackMap.setGhostPosition(ghostAt(session.ghost, this.playTime));
    this.trackMap.draw();

    // Boost exposure when grinding in the dark for spark drama (eased in DayNightCycle)
    this.dayNight.grindBoost = this.isGrinding ? 1 : 0;

    // Revenue train deadline (paused during the guided tutorial)
    if (!this.guidedTutorial.active && this.currentJob?.id !== 'practice') {
      const grinderT = (this.grinderPosition - secOffset) / (secEnd - secOffset);
      this.deadline.update(dt, session.completedCount, grinderT);
    }

    // Weather
    const grindTp = this.track.getTrackPoint(this.grinderPosition);
    this.weather.update(dt, grindTp.position);

    // Day/night toggle
    if (this.input.wasKeyPressed('n')) {
      this.dayNight.cycleTime();
    }
    // Weather toggle
    if (this.input.wasKeyPressed('p')) {
      this.weather.toggle();
    }
    // Mute toggle
    if (this.input.wasKeyPressed('m')) {
      this.audio.muted = !this.audio.muted;
    }

    this.hud.updateHints(dt);
    this.hud.updateFeel(dt);
    // B: the damage scan painted on the track
    if (this.input.wasKeyPressed('b') && world.overlay) {
      this.floatingScore.show(world.overlay.toggle() ? 'DAMAGE SCAN ON' : 'DAMAGE SCAN OFF', '#8ad0ff', undefined, undefined, 'low');
    }
    world.overlay?.update(dt, this.targetProfile, (s) => session.segmentCompleted[s], isColorblindMode());
    // Inside the cab: window frame, wipers and the dashboard
    this.cabView.setVisible(this.camera.angle === 'cab');
    this.cabView.update(dt, {
      mph: Math.abs(this.grinderSpeed) * 2.237, heat: this.stoneHeat, stoneLife: this.stoneLife, grinding: this.isGrinding,
      rain: this.weather.isRaining ? this.weather.intensity : 0, snow: this.weather.isSnowing,
    });
    session.checkJobComplete();
    this.hud.updateHUD();
    this.input.endFrame();
  }

  /**
   * Engine, wheels and the sounds of the route (birds, surf, rain, the crossing bell)
   * @param railCondition - 0 = rough rail, 1 = freshly ground and smooth
   */
  private updateTravelSounds(dt: number, railCondition: number): void {
    if (!this.audioReady) return;
    this.audio.setDieselSpeed(this.grinderSpeed,
      this.isGrinding ? (this.stonePressure.left + this.stonePressure.right) / 200 : 0);
    this.audio.updateWheelSound(this.grinderSpeed, dt, railCondition);
    const w = this.weather;
    this.audio.updateAmbience(dt, this.dayNight.darkness,
      w.isRaining ? w.intensity : 0, w.isSnowing ? w.intensity : 0, this.world.crossingBell);
  }

  /** What's true right now, so the radio chatter fits it (ui/RadioDispatch.ts) */
  private radioFacts = (): RadioFacts => {
    const s = this.session;
    let best = -1;
    s.segmentStars.forEach((stars, i) => { if (stars === 3) best = i; });
    return {
      raining: this.weather.isRaining, snowing: this.weather.isSnowing,
      night: this.dayNight.darkness > 0.6,
      done: s.completedCount, total: this.sectionCount,
      goodSection: best + 1,
      slowOrderAhead: s.segmentSlowOrder.some((on, i) => on && i > this.track.getSectionIndex(this.grinderPosition)),
      freightNear: this.world.passingTrain.nearing(this.grinderPosition),
      fires: s.features.fires, fireBurning: this.fire.active,
      trainDue: this.deadline.secondsLeft,
    };
  };

  // ---- Between jobs ----

  /** Show job selection and start a new job (`auto`: skip the menu and take this one) */
  startJobSelect(auto?: JobDefinition): void {
    this.gameStarted = false;
    this.jobComplete = false;
    // Only switch to "replay" mode once a job has actually been played.
    // (On the very first call — from the constructor — currentJob is still null,
    // so the guided tutorial and easy opening sections stay enabled.)
    if (this.currentJob) {
      this.guidedTutorial.setReplay();
      this.isFirstJob = false;
    }
    this.isPaused = false;
    this.pauseMenu.style.display = 'none';
    this.hud.setCinematic(false);
    this.floatingScore.clear();
    this.cabView.setVisible(false);
    this.audio.onCue = (t) => { if (getSettings().captions) this.hud.caption(t); };
    this.audio.music?.setIntensity(0);
    const glow = document.getElementById('combo-glow');
    if (glow) glow.style.opacity = '0';
    this.jobSelect.show(auto).then((picked) => {
      // "Watch best run" on a contract card (#49): replay it instead of playing
      if (this.jobSelect.watchRequested) {
        this.jobSelect.watchRequested = false;
        this.ghostReplay.watchFromMenu(picked);
        return;
      }
      // A new player's first contracts are short first shifts
      const job = JobSelect.firstShift(picked, loadStats().jobs);
      this.currentJob = job;
      this.loadJob(job);
    });
  }

  /**
   * Start a job behind a fade, so there's no hard cut or frozen frame:
   *   1. fade to the curtain (the job menu already did this when a job was
   *      picked; then this step is instant) and show the loading bar
   *   2. build the world, a bit per frame, so the bar keeps moving and shows
   *      how far it really is (rebuildSteps; see core/slices.ts)
   *   3. wait until its shaders are compiled and everything has reached the
   *      graphics card (on a slow machine too: an early start just means
   *      freezing during play instead). 20 s is only a safety net
   *   4. fade the curtain away, showing the pre-job report or the job
   * The game logic waits while `loading` is true.
   * (The play-test scripts call rebuildForJob directly, with no fade.)
   */
  loadJob(job: JobDefinition): void {
    if (this.loading) return; // (two clicks on Restart: one world at a time)
    void this.loadBehindCurtain(job.name, () => this.rebuildSteps(job)).then(() => {
      setTimeout(() => {
        this.loading = false;
        void fadeIn(400);
      }, 120);
    });
  }

  /** Steps 1-3 of loadJob, also for watching a best run (GhostReplay). `loading` stays true: the caller ends it */
  async loadBehindCurtain(title: string, build: () => Steps): Promise<void> {
    this.loading = true;
    await fadeOut(200);
    showLoading(title);
    setLoadingProgress(0.05);
    // Two frames, so the curtain and bar are really on screen before the build
    await nextFrame();
    await nextFrame();
    // (the marks show up in the browser's profiler, and scripts/census.mjs reads them)
    performance.mark('job: build');
    this.engine.holdPicture(true);
    try {
      await runInSlices(build(), (done) => setLoadingProgress(0.05 + 0.75 * done));
    } catch (e) {
      // Never leave the player stuck behind the curtain
      console.error('[STAYING ON TRACK] Job failed to load:', e);
    }
    this.engine.holdPicture(false);
    performance.mark('job: shaders');
    const started = performance.now();
    for (let t = 0; (this.engine.isCompiling || !this.hudReady) && t < 20000; t = performance.now() - started) {
      // The bar creeps towards 95% while compiling, then jumps to full
      setLoadingProgress(0.8 + 0.15 * Math.min(1, t / 1000));
      await nextFrame();
    }
    performance.mark('job: ready');
    setLoadingProgress(1);
  }

  /** The browser has everything it needs to draw the HUD (first job only: ui/warmHud.ts) */
  hudReady = false;
  private warmHud(): void {
    if (!this.hudReady) void warmUpHud().then(() => { this.hudReady = true; });
  }

  /** Tear down current job and rebuild for a new one, all at once (the play-test scripts use this) */
  rebuildForJob(job: JobDefinition): void {
    runNow(this.rebuildSteps(job));
  }

  /** The same, in steps (see loadJob) */
  *rebuildSteps(job: JobDefinition): Steps {
    const session = this.session;
    yield* this.ensureGrinder();
    // Freeze gameplay until startGame() runs (the pre-job report may be showing)
    this.gameStarted = false;
    this.jobComplete = false;
    this.inspectionPass = false;
    this.isPaused = false;
    this.pauseMenu.style.display = 'none';
    this.hud.setCinematic(false);
    if (this.photoMode.active) this.photoMode.setActive(false, this.track, this.grinderPosition);

    // Clear any revenue-train countdown (and missed-window count) from the previous attempt
    this.deadline.reset();

    // Stop grinding effects that may still be running
    this.isGrinding = false;
    this.dayNight.grindBoost = 0;
    this.grinder.setGrinding(false);
    this.grindEffects.stop();
    if (this.audioReady) this.audio.stopGrinding();

    this.applyQuality(); // a preset changed mid-job is now applied in full (Engine.setShadows)
    this.warmHud(); // (normally done already, behind the job menu)
    yield 0;
    yield* part(this.world.buildWorld(job), 0, 0.85);
    this.grinding.startJob();
    this.hud.startJob(job); // HUD layers for this player, route colour
    this.moments.startJob(job); // set pieces placed on this track, fresh block chimes / groove
    this.hud.showLoadingTip(job);
    yield 0.9;
    // Compile every shader for the new world now (in the background), so the
    // first spark / freight train / headlight doesn't stall the game mid-play
    this.engine.prewarm();
    // Grinder upgrades bought in the shop apply to this job
    this.upgrades = upgradeEffects(loadCareer().upgrades);

    // Compute pre-job report
    const preJobReport = session.labelDefects(this.inspectionReport.computeJobReport(this.track, this.targetProfile));
    this.preJobRQI = preJobReport.overallRQI;

    this.grinder.setUpgrades(loadCareer().upgrades);
    this.photoMode.stampText = `${job.name} · ${job.location}`;
    session.ghost = loadGhost(job.id);
    session.ghostSamples = [];
    session.ghostTimer = 0;
    this.ghostReplay.resetRecording();
    session.overgrindCount = 0;
    this.trackMap.setGhostPosition(-1);
    yield 0.95;
    // First draw of the rail profile panels and the track map now, behind the
    // loading screen: the first one builds their cached grids and lays out
    // all their text, which used to freeze the first frame of play
    this.grinding.drawProfiles(this.track.getSegmentIndex(this.grinderPosition),
      this.track.getSectionIndex(this.grinderPosition));
    this.trackMap.draw();

    const startGame = () => {
      if (session.mods.includes('night')) this.dayNight.setTime('night');
      this.gameStarted = true;
      this.jobComplete = false;
      this.playTime = 0;
      this.deadline.reset();
      // The dispatcher's story moves on as your career does
      // Staged tutorial: this job's one new lesson
      const lesson = this.currentJob?.id === 'practice' ? null : lessonFor(loadStats().jobs);
      if (lesson) {
        setTimeout(() => this.showCard('NEW ON THIS JOB', lesson.title,
          lesson.lines.map((l) => `<div style="margin-bottom: 4px;">• ${l}</div>`).join(''), 14), 1200);
      }
      const beat = nextStoryBeat(loadStats().jobs);
      if (beat) {
        markStorySeen(beat.id);
        setTimeout(() => this.radioDispatch.say(beat.lines[0].from, beat.lines[0].text), 2500);
      } else {
        // The crew you've hired have their own stories; Marge remembers yours
        const hired = Object.entries(session.crew).filter(([, on]) => on).map(([id]) => id);
        const line = crewBeat(hired);
        const remark = margeRemark(loadStats());
        if (line) setTimeout(() => this.radioDispatch.say(line.from, line.text), 2500);
        else if (remark) setTimeout(() => this.radioDispatch.say('DISPATCH · MARGE', remark), 2500);
      }
    };

    this.stoneGrade = 'standard';
    this.nextStoneGrade = 'standard';
    session.plannedPasses = 0;
    // Three optional goals (game/goals.ts): only on jobs that show the
    // pre-job report (not the guided first job) and not in the practice yard
    this.jobGoals = [];
    // First job: skip report, go straight to guided gameplay
    if (this.guidedTutorial.isFirstJob()) {
      startGame();
    } else {
      if (job.id !== 'practice') this.jobGoals = goalsFor(job.id, this.sectionCount);
      // Subsequent jobs: show the inspection report
      // The report has its own reading time: don't show the loading tip through it
      this.hud.hideLoadingTip();
      const wm = weatherModifiers(0, this.weather.snowCover > 0.5);
      const hazards = this.world.hazards;
      this.inspectionReport.showPreJobReport(preJobReport, {
        estimate: job.id === 'practice' ? 0 : session.sectionPar.reduce((a, b) => a + b, 0),
        profileName: TRACK_CLASSES[session.trackClass].name, profileTip: TRACK_CLASSES[session.trackClass].tip,
        notes: [
          `CUSTOMER: ${CUSTOMERS[session.customer].name.toUpperCase()} — wants ${CUSTOMERS[session.customer].wants} (+${Math.round(CUSTOMERS[session.customer].bonus * 100)}% pay)`,
          ...(hazards?.switches.length ? [`SWITCHES: ${hazards.switches.length} on this line — lift the stones (SPACE) over them (yellow board 130 ft before)`] : []),
          ...(hazards?.quiet ? ['QUIET ZONE by the station: at night keep the pressure under 60%'] : []),
          ...(session.sectionTurn.some((t) => Math.abs(t) > 0.03) ? ['CURVES: the outer rail wears its gauge face, the inner rail its crown'] : []),
          ...(wm.label ? [wm.label] : []),
          ...(this.jobGoals.length ? [goalsNote(this.jobGoals)] : []),
        ],
      }).then((p) => {
        this.stoneGrade = p.stone;
        this.nextStoneGrade = p.stone;
        session.plannedPasses = p.plan;
        startGame();
      });
    }
  }
}
