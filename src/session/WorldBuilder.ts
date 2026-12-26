/**
 * WorldBuilder - the 3D world of the current job, and how it looks frame by frame.
 *
 * What it owns: the track and everything built along it for a job (scenery,
 * sea, slow-order boards, landmarks and level crossings, bridges and tunnels,
 * track hardware, bystanders, the damage overlay, switches, work crews,
 * wildlife, weather bits, the passing freight train), the ground plane, the
 * consist's headlight, and the weather "look" state (wetness, dawn, lightning
 * flash, heat haze, cloud shadows) plus its effect on the work (weatherMods).
 *
 * What it does:
 *   - createGround(): the persistent ground plane (made once)
 *   - buildWorld(job): throws away the last job's world and builds a new one.
 *     Along the way it asks the JobSession to put the damage on the rails and
 *     pick the slow orders, and the EventDirector to set up the job's events,
 *     in the same order as always (some steps depend on earlier ones).
 *   - updateAtmosphere(dt): every frame, sky / sun / fog / colour grade,
 *     weather looks, tunnels, the headlight, level crossings, mist and sea
 *   - updateWorldFx / updateScreenFx / updateTunnel / updateWeatherShelter:
 *     the parts of updateAtmosphere
 */

import * as THREE from 'three';
import type { Game } from '../Game';
import { RailTrack, GAME_SECTION_LENGTH } from '../rail/RailTrack';
import { Environment } from '../world/Environment';
import { createGroundTexture, createSnowGroundTexture } from '../world/ProceduralTextures';
import { Ocean } from '../world/Ocean';
import { SlowOrderSigns } from '../world/SlowOrderSigns';
import { Landmarks, type Occupancy } from '../world/Landmarks';
import { ConsistLights } from '../world/ConsistLights';
import { PassingTrain } from '../world/PassingTrain';
import { Signals } from '../world/Signals';
import { WorkLimits } from '../world/WorkLimits';
import type { JobDefinition } from '../ui/JobSelect';
import { disposeObject3D } from '../core/dispose';
import { part, type Steps } from '../core/slices';
import type { Region } from '../types/rail';
import { getSettings } from '../core/settings';
import type { TrackCrews } from '../world/TrackCrews';
import type { Wildlife } from '../world/Wildlife';
import type { Atmos } from '../world/Atmos';
import { featuresFor } from '../game/lessons';
import { seasonForMonth, SEASON_LOOK, applyCloudShadows, type Season } from '../world/Seasons';
import { Structures } from '../world/Structures';
import { groundHeightAt, GROUND_LEVEL } from '../world/Terrain';
import { TrackDetail } from '../world/TrackDetail';
import { Bystanders } from '../world/Bystanders';
import { DamageOverlay } from '../world/DamageOverlay';
import { Hazards } from '../world/Hazards';
import { weatherModifiers } from '../game/depth';
import { loadStats } from '../game/meta';
import { seededRandom, hashSeed } from '../game/defects';

/**
 * What the countryside looks like for each kind of route:
 *   trees     - woodland density (1 = forest)
 *   mountains - distant ranges (0 = flat horizon, >1 = taller)
 */
const REGION_SCENERY: Record<Region, { trees: number; mountains: number }> = {
  prairie:  { trees: 0.15, mountains: 0 },    // Kansas: open grassland, flat horizon
  mountain: { trees: 1.2,  mountains: 1.4 },  // Marias Pass: forest under big peaks
  city:     { trees: 0.3,  mountains: 0 },    // Chicago: scrubby trees, skyline instead
  coast:    { trees: 0.45, mountains: 0.55 }, // California: low coastal hills
  desert:   { trees: 0.02, mountains: 0.6 },  // Mojave: open, with distant ranges
  forest:   { trees: 1.7,  mountains: 1.0 },  // Cascades: dense firs under big hills
  appalachia: { trees: 1.0, mountains: 0.7 }, // rolling wooded ridges
};

export class WorldBuilder {
  // ---- Built per job in buildWorld() ----
  track!: RailTrack;
  environment!: Environment;
  ocean: Ocean | null = null; // only on coastal jobs
  slowSigns: SlowOrderSigns | null = null;
  landmarks: Landmarks | null = null;   // route landmarks + level crossings
  crossingBell = 0;                     // 0..1, from the level crossings
  passingTrain!: PassingTrain;
  signals: Signals | null = null;
  private workLimits: WorkLimits | null = null;
  /** Bridges and tunnels on this job's line */
  structures: Structures | null = null;
  /** Tie plates, clips and weld collars around the consist */
  trackDetail: TrackDetail | null = null;
  /** Railfans and a station platform full of waving kids */
  bystanders: Bystanders | null = null;
  /** The scan painted on the track (key B) */
  overlay: DamageOverlay | null = null;
  /** Switches to lift over, and the quiet zone by the platform */
  hazards: Hazards | null = null;
  // Built in EventDirector.buildJobEvents (disposed here with the rest of the world)
  crews: TrackCrews | null = null;
  wildlife: Wildlife | null = null;
  atmos: Atmos | null = null;

  // ---- Made once ----
  consistLights!: ConsistLights;        // headlight that comes on at dusk
  private ground!: THREE.Mesh;
  private grassGroundTexture!: THREE.Texture;
  private snowGroundTexture!: THREE.Texture;
  private cloudShadows: ReturnType<typeof applyCloudShadows> | null = null;

  // ---- Weather looks (see updateWorldFx / updateScreenFx) ----
  /** How the weather changes the work (tolerance, removal), from game/depth.ts */
  weatherMods = weatherModifiers(0, false);
  private season: Season = 'summer';
  private wetness = 0;
  private dawnAmount = 0;
  private lightningTimer = 8;
  /** Lightning flash brightness (read by the photo challenges) */
  flash = 0;
  private hazeLevel = 0;

  // Pre-allocated temp objects (no per-frame garbage)
  private _fxVec = new THREE.Vector3();
  private _focus = new THREE.Vector3();
  private _dustColor = new THREE.Color();
  private _occupancy: Occupancy[] = [];
  private _occGrinder: Occupancy = { from: 0, to: 0 };
  private _occFreight: Occupancy = { from: 0, to: 0 };
  private _shelterPts = new Float32Array(Math.ceil(126 / 1.5 + 1) * 2);

  constructor(private game: Game) {}

  /** The persistent ground plane (repositioned and re-textured per job) */
  createGround(): THREE.Mesh {
    // Large ground plane centered on the track area (track goes x:0-55, z:-10 to 350)
    const groundGeo = new THREE.PlaneGeometry(800, 800);
    // Grass by default; snowy routes swap in the snow texture (see buildWorld)
    this.grassGroundTexture = createGroundTexture();
    this.snowGroundTexture = createSnowGroundTexture();
    // Matte (Lambert) shading: the ground is fully rough, so this looks the
    // same as the standard material and is cheaper on the biggest surface in view
    const groundMat = new THREE.MeshLambertMaterial({
      color: 0x4a6a3a,
      map: this.grassGroundTexture,
    });
    this.ground = new THREE.Mesh(groundGeo, groundMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.set(30, -0.6, 170); // centered on the track midpoint
    this.ground.receiveShadow = true;
    this.cloudShadows = applyCloudShadows(groundMat);
    this.game.engine.scene.add(this.ground);
    return this.ground;
  }

  /** Headlight beam at the front of the consist (fades in as it gets dark) */
  createConsistLights(): void {
    this.consistLights = new ConsistLights();
    this.game.engine.scene.add(this.consistLights.group);
  }

  /** World position of the grinder (lighting/shadows/mist follow this) */
  grinderFocus(): THREE.Vector3 {
    const g = this.game;
    return this._focus.copy(this.track.getTrackPoint(g.grinderPosition).position);
  }

  /**
   * Build the per-job world: track (with defects and slow orders), scenery,
   * passing train, and fresh scoring state. Disposes the previous job's world first.
   * A long job (about a second), so in steps: see core/slices.ts.
   */
  *buildWorld(job: JobDefinition): Steps {
    const g = this.game;
    const scene = g.engine.scene;
    const session = g.session;
    // Remove old track, environment, and passing train — and free their GPU memory
    // (removing from the scene alone leaves geometry/materials/textures allocated)
    if (this.track) {
      scene.remove(this.track.group);
      this.track.dispose();
    }
    if (this.environment) {
      scene.remove(this.environment.group);
      disposeObject3D(this.environment.group);
    }
    if (this.slowSigns) {
      scene.remove(this.slowSigns.group);
      disposeObject3D(this.slowSigns.group);
      this.slowSigns = null;
    }
    if (this.ocean) {
      scene.remove(this.ocean.group);
      disposeObject3D(this.ocean.group);
      this.ocean = null;
    }
    if (this.landmarks) {
      scene.remove(this.landmarks.group);
      disposeObject3D(this.landmarks.group);
      this.landmarks = null;
    }
    if (this.crews) {
      scene.remove(this.crews.group);
      disposeObject3D(this.crews.group);
      this.crews = null;
    }
    if (this.wildlife) {
      scene.remove(this.wildlife.group);
      disposeObject3D(this.wildlife.group);
      this.wildlife = null;
    }
    if (this.atmos) {
      scene.remove(this.atmos.group);
      disposeObject3D(this.atmos.group);
      this.atmos = null;
    }
    if (this.passingTrain) {
      scene.remove(this.passingTrain.group);
      scene.remove(this.passingTrain.adjacentTrack);
      disposeObject3D(this.passingTrain.group);
      disposeObject3D(this.passingTrain.adjacentTrack);
    }

    // Build new track from job definition (50m lead-in before section 1)
    yield 0;
    const track = new RailTrack(job.trackPoints, undefined, job.sections, 50, true);
    yield* part(track.build(), 0, 0.15);
    this.track = track;
    scene.add(this.track.group);

    // Reset scoring + grinder state
    session.resetForNewTrack();
    g.grinderPosition = 50;
    g.grinderSpeed = 0;
    g.grinding.overheated = false;
    g.stoneAngle = { left: 0, right: 0 };
    g.stonePressure = { left: 50, right: 50 };
    g.stoneHeat = 0;

    // Apply defects with job severity, then slow-order only the worst sections
    session.applyInitialDefects(job);
    session.setSegmentDefectGlow();
    session.assignSlowOrders();
    // Physical slow-order boards at each restricted section
    this.slowSigns = new SlowOrderSigns(this.track, session.segmentSlowOrder);
    scene.add(this.slowSigns.group);
    session.recordInitialAccuracy();

    // Route weather (climate), background sounds and snow cover
    g.weather.setRegion(job.region);
    g.dayNight.region = job.region; // the route's own colour look
    if (job.forceWeather) g.weather.force(job.forceWeather); // Storm variants, winter event
    g.audio.setRegion(job.region);
    g.dayNight.snowCover = g.weather.snowCover;
    const groundMat = this.ground.material as THREE.MeshLambertMaterial;
    // (the pale snow texture, tinted, also makes the desert's sand)
    const groundMap = g.weather.snowCover > 0.5 || job.region === 'desert' ? this.snowGroundTexture : this.grassGroundTexture;
    if (groundMat.map !== groundMap) { groundMat.map = groundMap; groundMat.needsUpdate = true; }

    yield 0.2;
    // Landmarks + level crossings first, so the scenery can keep clear of them
    const landmarks = new Landmarks(this.track, job.region);
    this.landmarks = landmarks;
    scene.add(landmarks.group);

    yield 0.25;
    // Bridges and tunnels, clear of crossings and landmarks
    if (this.structures) {
      scene.remove(this.structures.group);
      this.structures.dispose(); // (not disposeObject3D: the tunnel hills share the ground material)
    }
    this.structures = new Structures(this.track, job.region, (job.seed ?? hashSeed(job.id)) ^ 0x7b1d, (d) => {
      const tp = this.track.getTrackPoint(d);
      const x = tp.position.x, z = tp.position.z, rx = tp.right.x, rz = tp.right.z;
      return landmarks.blocks(x, z) || landmarks.blocks(x + rx * 5, z + rz * 5) || landmarks.blocks(x - rx * 8, z - rz * 8);
    }, (river) => landmarks.inTheWayOf(river.line, river.half, job.scenery === 'coast' ? -12 : -Infinity),
    g.weather.snowCover);
    scene.add(this.structures.group);
    const structures = this.structures;
    yield 0.35;
    // The rivers are settled: now the city's streets can be laid out around them
    landmarks.planCity((x, z) => structures.riverEdge(x, z));
    // The chase and side cameras keep out of cutting banks and tunnel hills (CameraController.keepClear)
    g.camera.solidHeightAt = (x, z) => Math.max(groundHeightAt(x, z), structures.solidHeightAt(x, z));
    // Track hardware around the consist, and the people who come to watch
    for (const old of [this.trackDetail, this.bystanders]) {
      if (old) { scene.remove(old.group); disposeObject3D(old.group); }
    }
    this.trackDetail = new TrackDetail(this.track);
    scene.add(this.trackDetail.group);
    const overlayWasOn = this.overlay?.on ?? false;
    if (this.overlay) { scene.remove(this.overlay.mesh); disposeObject3D(this.overlay.mesh); }
    this.overlay = new DamageOverlay(this.track);
    if (overlayWasOn) this.overlay.toggle();
    scene.add(this.overlay.mesh);
    const crossings = landmarks.crossingDistances;
    let platformAt: number | null = null;
    const prand = seededRandom((job.seed ?? hashSeed(job.id)) ^ 0x51a7);
    for (let tries = 0; tries < 10 && platformAt === null; tries++) {
      const d = this.track.sectionOffset + (2 + Math.floor(prand() * Math.max(1, g.sectionCount - 4)) + 0.5) * GAME_SECTION_LENGTH;
      const clearOfCrossings = crossings.every((c) => Math.abs(c - d) > 30);
      const clearOfStructures = structures.list.every((s) => d < s.from - 25 || d > s.to + 25);
      if (clearOfCrossings && clearOfStructures) platformAt = d;
    }
    this.bystanders = new Bystanders(this.track, crossings, platformAt, (job.seed ?? hashSeed(job.id)) ^ 0x2f3);
    scene.add(this.bystanders.group);
    // Switches (once crews and broken rails are on: see game/lessons.ts) and the quiet zone
    if (this.hazards) { scene.remove(this.hazards.group); disposeObject3D(this.hazards.group); }
    const switches = job.id === 'practice' || !featuresFor(loadStats().jobs).crews ? 0 : g.sectionCount >= 18 ? 2 : 1;
    this.hazards = new Hazards(this.track, switches, (job.seed ?? hashSeed(job.id)) ^ 0x5717, (d) =>
      structures.list.some((s) => d > s.from - 10 && d < s.to + 10)
      || crossings.some((c) => Math.abs(c - d) < 12)
      || (platformAt !== null && Math.abs(platformAt - d) < 25), platformAt);
    scene.add(this.hazards.group);
    session.clearSwitchStretches();
    g.events.resetQuietZone();
    const plat = this.bystanders.platform;
    const platformBlocks = (x: number, z: number) => {
      if (!plat) return false;
      const mid = this.track.getTrackPoint((plat.from + plat.to) / 2).position;
      return (x - mid.x) ** 2 + (z - mid.z) ** 2 < 16 * 16;
    };

    // New environment (coastal routes keep the west side clear for the sea)
    const coast = job.scenery === 'coast';
    // Season: built-in contracts follow the calendar, random routes roll their own
    this.season = job.season ? job.season : job.id.startsWith('random-')
      ? (['spring', 'summer', 'autumn', 'winter'] as Season[])[(job.seed ?? 0) % 4]
      : seasonForMonth(new Date().getMonth());
    const look = SEASON_LOOK[this.season];
    g.dayNight.seasonGround = look.grassAmount > 0 ? new THREE.Color(look.grass).multiplyScalar(1.1) : null;
    g.dayNight.seasonAmount = look.grassAmount;
    if (job.region === 'desert') {
      // Sand looks the same all year
      g.dayNight.seasonGround = null;
    }
    this.environment = new Environment(this.track, {
      season: this.season,
      clearSide: coast ? { side: -1, beyond: 7 } : undefined,
      flatSide: job.region === 'city' ? 1 : undefined,
      blocked: (x, z) => landmarks.blocks(x, z) || structures.blocks(x, z) || platformBlocks(x, z),
      river: (x, z) => structures.riverEdge(x, z, 45), // (Terrain.carve looks no further than that)
      road: (x, z) => landmarks.roadNear(x, z),
      passes: (x, z) => Math.min(landmarks.roadEdge(x, z), structures.riverEdge(x, z)),
      snow: g.weather.snowCover,
      ...REGION_SCENERY[job.region],
    });
    yield* part(this.environment.build(), 0.4, 0.7);
    scene.add(this.environment.group);
    // Now there's ground to lay them on: the roads, out to the horizon (and the city's skyline)
    yield* part(landmarks.finish(groundHeightAt, (x, z) => structures.riverEdge(x, z)), 0.7, 0.85);
    // Signal lamps, and the boards at the two ends of the job
    if (this.signals) { scene.remove(this.signals.mesh); disposeObject3D(this.signals.mesh); }
    this.signals = new Signals([...landmarks.signalHeads, ...this.environment.signalHeads]);
    scene.add(this.signals.mesh);
    if (this.workLimits) { scene.remove(this.workLimits.group); disposeObject3D(this.workLimits.group); }
    this.workLimits = new WorkLimits(this.track);
    scene.add(this.workLimits.group);
    if (coast) {
      this.ocean = new Ocean(this.track, -1, landmarks.carParkAt);
      scene.add(this.ocean.group);
    }

    yield 0.9;
    // New passing train
    this.passingTrain = new PassingTrain();
    this.passingTrain.setTrack(this.track);
    scene.add(this.passingTrain.group);
    scene.add(this.passingTrain.adjacentTrack);
    yield 0.95;
    g.events.buildJobEvents(job);
    // (instanced shadow casters get their own shadow material in Engine.prewarm: see core/shadowDepth.ts)

    // The people at crossings and the platform: built now that the terrain
    // exists (they stand on it), so the shader warm-up includes them
    this.bystanders.prepare();

    // Scenery that never moves: work out where everything is once, then tell
    // Three.js to stop recomputing it every frame (see freezeStatic)
    for (const o of [this.environment.group, this.structures.group, this.track.group,
      this.trackDetail.group, this.passingTrain.adjacentTrack, this.ocean?.group, this.workLimits.group]) {
      if (o) freezeStatic(o);
    }

    // Set time of day from job
    const times = ['dawn', 'day', 'dusk', 'night'];
    g.dayNight.setTime(times[job.timeOfDay] || 'day');

    // Update ground position to cover new track
    this.ground.position.set(30, -0.6, g.trackLength / 2);

    // Track map
    g.trackMap.init(g.sectionCount);
    session.updateTrackMapDefects();
  }

  /**
   * Stretches of track that level crossings must treat as "train coming":
   * the grinder consist and any passing freight, each stretched ahead by
   * ~6 seconds of travel so the lights and gates get going in good time.
   */
  private crossingOccupancy(): Occupancy[] {
    const LEAD_SECONDS = 6;
    const pos = this.game.grinderPosition;
    const v = this.game.grinderSpeed;
    // The consist runs from ~50 m behind grinderPosition to ~76 m ahead of it
    // (reuses the same objects every frame: no per-frame garbage)
    const occ = this._occupancy;
    occ.length = 1;
    occ[0] = this._occGrinder;
    this._occGrinder.from = pos - 50 - 15 - Math.max(0, -v) * LEAD_SECONDS;
    this._occGrinder.to = pos + 76 + 45 + Math.max(0, v) * LEAD_SECONDS;
    const freight = this.passingTrain.span();
    if (freight) {
      const lead = freight.front + freight.dir * freight.speed * LEAD_SECONDS;
      const tail = freight.rear - freight.dir * 10;
      this._occFreight.from = Math.min(lead, tail);
      this._occFreight.to = Math.max(lead, tail);
      occ.push(this._occFreight);
    }
    return occ;
  }

  /**
   * Rain and snow stop at the train roofs instead of falling through the cars
   * (and into the cab view): give the weather a chain of points along the
   * middle of the consist, every 1.5 m from its tail (−50 m) to its nose (+76 m).
   */
  private updateWeatherShelter(): void {
    const g = this.game;
    const pts = this._shelterPts;
    const n = pts.length / 2;
    for (let i = 0; i < n; i++) {
      const p = this.track.getTrackPoint(g.grinderPosition - 50 + i * 1.5).position;
      pts[i * 2] = p.x;
      pts[i * 2 + 1] = p.z;
    }
    // radius 1.7 m at 1.5 m spacing covers the 3.1 m-wide cars; roofs are ~4.4 m up
    g.weather.setShelter(pts, n, 1.7, 4.4);
  }

  private _mainTrain = { front: 0, rear: 0 }; // the consist, for the signals

  /** Sky, sun, fog, colour grade and ground mist — all follow time of day and the grinder */
  updateAtmosphere(dt: number): void {
    const g = this.game;
    const focus = this.grinderFocus();
    // Weather feeds the sky: clouds grey it out, snow whitens the ground
    g.dayNight.overcast = g.weather.overcast;
    this.updateWorldFx(dt);
    g.dayNight.update(dt, g.engine.camera, focus);
    this.updateScreenFx(dt);
    const inTunnel = this.updateTunnel(dt);
    const dark = Math.max(g.dayNight.darkness, inTunnel);
    this.updateWeatherShelter();
    this.consistLights.update(this.track, g.grinderPosition, dark, g.weather.haze);
    this.crossingBell = this.landmarks?.update(dt, this.crossingOccupancy(), g.grinderPosition, dark) ?? 0;
    this._mainTrain.front = g.grinderPosition + 76;
    this._mainTrain.rear = g.grinderPosition - 50;
    this.signals?.update(this._mainTrain, this.passingTrain.span());
    g.groundMist.update(dt, focus, g.dayNight.fogColor, g.dayNight.currentName);
    this.ocean?.update(dt, g.dayNight.sky, g.dayNight.fogColor);
    // Dust takes on the colour of the air around it: pale tan by day, dim at night
    const fog = g.dayNight.fogColor;
    const skyLight = Math.min(1, 0.3 + (fog.r * 0.3 + fog.g * 0.59 + fog.b * 0.11) * 1.3);
    this._dustColor.setRGB(0.62, 0.56, 0.48).lerp(fog, 0.5).multiplyScalar(skyLight);
    const cam = g.engine.camera;
    g.grindEffects.setDustLook(this._dustColor,
      g.engine.renderHeight / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)), g.dayNight.darkness);
  }

  /**
   * Tunnels: where is the camera, and how far inside? Daylight drops away
   * (headlight and sparks do the lighting), sound echoes, rain stops.
   * @returns 0 (outside) .. 1 (deep inside)
   */
  private updateTunnel(dt: number): number {
    const g = this.game;
    const st = this.structures;
    // A rock cutting (banks rising both sides) gets a lighter echo than a tunnel
    const cutting = this.cuttingAmount(dt);
    if (!st || !st.list.some((s) => s.kind === 'tunnel')) {
      if (g.audioReady) g.audio.setEcho(cutting * 0.3);
      return 0;
    }
    // Nearest track point to the camera, searched around the grinder
    const cam = g.engine.camera.position;
    let best = Infinity, bestD = g.grinderPosition;
    for (let d = g.grinderPosition - 90; d <= g.grinderPosition + 110; d += 2) {
      const p = this.track.getTrackPoint(d).position;
      const dd = (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2;
      if (dd < best) { best = dd; bestD = d; }
    }
    const tp = this.track.getTrackPoint(bestD);
    const side = (cam.x - tp.position.x) * tp.right.x + (cam.z - tp.position.z) * tp.right.z;
    const inside = side > -3.6 && side < 8.6 && cam.y - tp.position.y < 6;
    st.update(dt, bestD, inside);
    const t = st.tunnelAmount;
    if (t > 0.01) {
      g.engine.directionalLight.intensity *= 1 - 0.93 * t;
      g.engine.ambientLight.intensity *= 1 - 0.7 * t;
    }
    g.weather.group.visible = t < 0.5;
    if (g.audioReady) g.audio.setEcho(Math.max(st.insideTunnel(g.grinderPosition), cutting * 0.3));
    return t;
  }

  /** Last cutting measurement (0..1) and seconds until the next one */
  private cutting = 0;
  private cuttingTimer = 0;

  /**
   * How deep in a cutting the grinder is: 0 (open ground) .. 1 (banks 4 m+
   * above the line on BOTH sides). Measures the terrain (world/Terrain.ts)
   * 16 m out each side, where a cutting's banks reach full height.
   * Re-measured 4 times a second (that's plenty for a slow echo change).
   */
  private cuttingAmount(dt: number): number {
    this.cuttingTimer -= dt;
    if (this.cuttingTimer > 0 || !this.track) return this.cutting;
    this.cuttingTimer = 0.25;
    const g = this.game;
    const tp = this.track.getTrackPoint(g.grinderPosition);
    const at = (side: number) => groundHeightAt(tp.position.x + tp.right.x * side, tp.position.z + tp.right.z * side);
    const lower = Math.min(at(16), at(-16)) - GROUND_LEVEL;
    this.cutting = Math.max(0, Math.min(1, (lower - 1) / 3));
    return this.cutting;
  }

  // ---------------------------------------------------------------------------
  // Visual extras: wet ground, cloud shadows, lightning, heat haze, sun shafts
  // ---------------------------------------------------------------------------

  /** World-side weather looks (before the sky/lighting update) */
  private updateWorldFx(dt: number): void {
    const g = this.game;
    // Wet: soaks in quickly while it rains, dries slowly afterwards
    const rain = g.weather.isRaining ? g.weather.intensity : 0;
    this.wetness = rain > 0 ? Math.min(1, this.wetness + rain * 0.25 * dt) : Math.max(0, this.wetness - 0.01 * dt);
    g.dayNight.wetness = this.wetness;
    this.weatherMods = weatherModifiers(this.wetness, g.weather.snowCover > 0.5 || g.weather.isSnowing);
    // Dawn: frost in the mountains, sea fog on the coast
    this.dawnAmount += ((g.dayNight.currentName.toLowerCase() === 'dawn' ? 1 : 0) - this.dawnAmount) * Math.min(1, dt * 0.5);
    const seaFog = g.currentJob?.region === 'coast' ? 1 - 0.45 * this.dawnAmount : 1;
    if (g.results.vistaTime < 0) {
      g.dayNight.fogScale = (g.session.mods.includes('fog') ? 0.4 : 1) * seaFog;
      g.engine.setViewDistance();
    }
    if (this.atmos && g.grinder) {
      const open = g.currentJob?.region === 'prairie' || g.currentJob?.region === 'desert';
      const wind = 0.3 + g.weather.intensity * 0.9 + (open ? 0.3 : 0);
      this.atmos.update(dt, g.engine.camera, g.grinder.cars.map((c) => g.grinderPosition + c.offset),
        this.wetness, g.weather.isSnowing, g.dayNight.darkness, this.dawnAmount, wind);
    }
    g.grindEffects.spray.wet = this.wetness;
    const ballast = this.track.ballastMaterial;
    if (ballast) {
      ballast.roughness = 1 - 0.6 * this.wetness;
      ballast.color.setHex(0xe6e0d6).multiplyScalar(1 - 0.35 * this.wetness);
    }
    // Cloud shadows drift with the wind on bright days
    if (this.cloudShadows) {
      this.cloudShadows.uCloudOffset.value.x += 2.2 * dt;
      this.cloudShadows.uCloudOffset.value.y += 1.1 * dt;
      this.cloudShadows.uCloudAmount.value = 0.3 * (1 - g.dayNight.darkness) * (1 - g.weather.intensity)
        * (g.weather.snowCover > 0.5 ? 0.5 : 1);
    }
  }

  /** Output-pass effects (Engine.fx): heat haze, lightning, sun shafts */
  private updateScreenFx(dt: number): void {
    const g = this.game;
    const fx = g.engine.fx;
    fx.uTime.value += dt;
    const cam = g.engine.camera;
    const reduced = getSettings().reducedFlashing;

    // Lightning in heavy rain: a double flicker, thunder a few seconds later
    if (g.weather.isRaining && g.weather.intensity > 0.55) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningTimer = 7 + Math.random() * 14;
        const near = Math.random();
        this.flash = (reduced ? 0.2 : 0.6) + near * (reduced ? 0.1 : 0.4);
        setTimeout(() => { this.flash = Math.max(this.flash, reduced ? 0.15 : 0.5); }, 140);
        if (g.audioReady) g.audio.playThunder(0.6 + (1 - near) * 3, near);
      }
    }
    this.flash = Math.max(0, this.flash - dt * 4);
    fx.uFlash.value = this.flash * (1 - 0.6 * (1 - g.dayNight.darkness));

    // Heat haze above hot stones
    const hot = g.gameStarted && g.isGrinding ? Math.max(0, (g.stoneHeat - 30) / 70) : 0;
    this.hazeLevel += (hot - this.hazeLevel) * Math.min(1, dt * 2);
    if (this.hazeLevel > 0.01) {
      const tp = this.track.getTrackPoint(g.grinderPosition + 6);
      // Smaller and fainter the further away the stones are
      const dist = cam.position.distanceTo(tp.position);
      const v = this._fxVec.copy(tp.position).project(cam);
      fx.uHaze.value.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5,
        v.z < 1 ? this.hazeLevel * Math.min(1, Math.max(0.15, 10 / dist)) : 0, Math.min(0.25, Math.max(0.03, 2.5 / dist)));
    } else fx.uHaze.value.z = 0;

    // Sun shafts: low sun in view, clear sky
    const sun = g.dayNight.sunDirection;
    const v = this._fxVec.copy(cam.position).addScaledVector(sun, 500).project(cam);
    const onScreen = v.z < 1 && Math.abs(v.x) < 1.4 && v.y > -0.6 && v.y < 1.5;
    const low = Math.max(0, 1 - Math.max(0, sun.y) / 0.6);
    const strength = onScreen ? low * (1 - g.dayNight.darkness) * (1 - g.weather.overcast) * (1 - g.weather.intensity) : 0;
    fx.uShaft.value.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, strength);
  }
}

/**
 * Stop Three.js recomputing the position (world matrix) of a group of objects
 * that never move. Normally every object's world matrix is rebuilt every
 * frame, moving or not: for scenery (hundreds of trees, poles, rocks, tunnel
 * pieces) that is pure waste. Instanced copies keep their own positions, so
 * those are unaffected. Anything in the group that has to move later must
 * call updateMatrixWorld itself (nothing in these groups does).
 */
function freezeStatic(root: THREE.Object3D): void {
  root.updateMatrixWorld(true); // final positions, computed once
  root.traverse((o) => { o.matrixAutoUpdate = false; });
  root.matrixWorldAutoUpdate = false; // the scene skips this whole group from now on
}

