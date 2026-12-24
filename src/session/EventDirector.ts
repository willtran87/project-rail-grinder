/**
 * EventDirector - the things that happen to you during a job.
 *
 * What it owns: the timers and flags of each job event (fire, welders,
 * machine fault repair, stone change, regrowth, emergency calls, the
 * collectible, quiet-zone fine, the platform), reset per job.
 *
 * What it does:
 *   - buildJobEvents(): at job start, places the work crews / broken rail /
 *     wildlife / weather bits, rolls the machine fault and customer, loads the
 *     depot (machine + crew) and modifiers, and resets every event
 *   - updateJobEvents(): every frame of play, runs work crews, broken rail,
 *     fires, machine faults, stone wear and change, the revenue-train hold,
 *     regrowth, emergency calls, practice retries, the collectible, switches,
 *     the quiet zone and the station platform, then shows the most urgent
 *     one in the event pill (game.setEvent)
 *   - checkPhotoChallenges(): after a photo is saved, did it catch anything?
 *   - introduceKind(): the first time you meet a kind of damage, a card says
 *     what it is
 *
 * The per-job results of these events (fines, bonus pay, holds used) are
 * stored on the JobSession; the world objects (crews, wildlife) live on the
 * WorldBuilder.
 *
 * (See the Batch D notes in src/README.md.)
 */

import * as THREE from 'three';
import type { Game } from '../Game';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import type { JobDefinition } from '../ui/JobSelect';
import { GRIND_SPEED, EVENT_PAY, fineAllowed, TRAIN_WINDOW_SCALE } from '../game/rules';
import { getSettings } from '../core/settings';
import { TrackCrews, WORK_ZONE_SPEED, WORK_ZONE_HALF } from '../world/TrackCrews';
import { Wildlife } from '../world/Wildlife';
import { Atmos } from '../world/Atmos';
import { loadJSON, saveJSON } from '../core/storage';
import { featuresFor } from '../game/lessons';
import { STONE_GRADES, REGROWTH_INTERVAL, EMERGENCY_SECONDS, EMERGENCY_PAY, pickEmergencySection } from '../game/depth';
import {
  rankFor, rankPerks, loadDepot, MACHINES, collectibleFor, COLLECTIBLES, loadMuseum, addToMuseum,
  completePhotos, PHOTO_CHALLENGES, session, type PhotoId, type CollectibleId,
} from '../game/engage';
import { currentGoal, loadStats } from '../game/meta';
import { customerFor, nextGrade, rollFault, FAULTS, FAULT_REPAIR_SECONDS, PLATFORM_TILT, QUIET } from '../game/ops';
import { loadRecords } from '../game/progress';
import { loadCareer, saveCareer, totalBestStars } from '../game/career';
import { DEFECT_KINDS, seededRandom, hashSeed, type DefectKind } from '../game/defects';

export class EventDirector {
  // ---- Fire ----
  private fireBurnTime = 0;
  private fireFined = false;
  // ---- Broken rail: seconds left for the welders (-1 = not welding) ----
  /** Read by the grinder movement: no moving while the welders work */
  weldTimer = -1;
  private weldSparkTimer = 0;
  // ---- Stones and faults ----
  /** Seconds Z has been held for a stone change */
  private stoneChange = 0;
  private repairTime = 0;
  // ---- Regrowth / notices ----
  private regrowTimer = 0;
  /** Set by JobSession.regrowUntouched the first time traffic re-wears a section */
  regrowNoticeShown = false;
  private weatherNoticeShown = false;
  /**
   * A hand-made set piece is playing (session/SetPieceDirector.ts sets this):
   * random events (fires, emergency calls) become much rarer meanwhile, so
   * the moment isn't spoiled by event spam (#45).
   */
  calm = false;
  // ---- Emergency calls (the running one is JobSession.emergency) ----
  private emergencyTimer = 90;
  private emergenciesLeft = 2;
  // ---- Collectible: something old glinting beside the rail (museum) ----
  private collectible: { id: CollectibleId; dist: number; mesh: THREE.Mesh; found: boolean } | null = null;
  // ---- Hazards ----
  private quietFined = false;
  // ---- Fair fines: how long each warning has been up (see fineAllowed in game/rules.ts) ----
  /** Seconds each work crew's warning has been showing (index = crew) */
  private crewWarned: number[] = [];
  private brokenWarned = 0;
  private quietWarned = 0;
  /** The consist is alongside a station platform (stone tilt limited) */
  atPlatform = false;

  constructor(private game: Game) {}

  /** Set up this job's crews / broken rail and reset per-job event state */
  buildJobEvents(job: JobDefinition): void {
    const g = this.game;
    const s = g.session;
    const world = g.world;
    const track = g.track;
    const rand = seededRandom((job.seed ?? hashSeed(job.id)) ^ 0x5eed);
    const practice = job.id === 'practice';
    // A "quiet" job (Quick Shift) has no random events: no fires, crews or
    // broken rail here, no machine fault, emergency call or bounty below
    const quiet = practice || !!job.quiet;
    s.features = practice ? { fires: false, wearAndHold: true, crews: false }
      : job.quiet ? { ...featuresFor(loadStats().jobs), fires: false, crews: false } : featuresFor(loadStats().jobs);
    const crewDists: number[] = [];
    // Nothing may sit where the consist starts (it starts with its stones at
    // the first section; the cars reach CONSIST_AHEAD m further on). The
    // play-test found a crew inside the starting consist: a SAFETY VIOLATION
    // fine 1.2 s into the job. The first section a crew / broken rail may be in:
    const CONSIST_AHEAD = 76;
    const firstSafe = (clearance: number) => Math.min(g.sectionCount - 2,
      Math.ceil((CONSIST_AHEAD + clearance) / GAME_SECTION_LENGTH));
    if (s.features.crews) {
      // One crew on every job, long or short. (Two crews on long jobs slowed
      // most of the route to a crawl; harder jobs should mean harder rail,
      // not more interruptions.) Its work zone starts 40 m+ past the start.
      const from = firstSafe(40);
      const sec = from + Math.floor(rand() * Math.max(1, g.sectionCount - 1 - from));
      crewDists.push(track.sectionOffset + sec * GAME_SECTION_LENGTH + 10);
    }
    // A broken rail: far enough ahead (100 m+) to see the warning and stop
    const brokenFrom = firstSafe(100);
    const broken = s.features.crews && rand() < 0.35
      ? track.sectionOffset + Math.max(brokenFrom, Math.floor(g.sectionCount * (0.35 + rand() * 0.4))) * GAME_SECTION_LENGTH + 12
      : null;
    world.crews = new TrackCrews(track, crewDists, broken);
    g.engine.scene.add(world.crews.group);
    world.wildlife = new Wildlife(track, track.sectionOffset);
    g.engine.scene.add(world.wildlife.group);
    world.atmos = new Atmos(track, job.region);
    g.engine.scene.add(world.atmos.group);
    g.fire.reset();
    this.fireBurnTime = 0;
    this.fireFined = false;
    g.stoneLife = 100;
    this.stoneChange = 0;
    g.grindSpeedSetting = GRIND_SPEED;
    this.weldTimer = -1;
    this.crewWarned = [];
    this.brokenWarned = 0;
    this.quietWarned = 0;
    s.holdsUsed = 0;
    this.regrowTimer = 0;
    s.regrown = [];
    s.stopRegrow(); // a round left running from the last job
    s.customer = customerFor(job.id, job.region, job.seed ?? hashSeed(job.id));
    const f = quiet ? null : rollFault(loadStats().jobs, rand);
    s.fault = f ? { ...f, active: false, fixed: false } : null;
    this.repairTime = 0;
    s.pressureSum = 0;
    s.grindSeconds = 0;
    s.mirrorCount = 0;
    s.usedFastTravel = false;
    s.bounty = null;
    // (quiet jobs: count the bounties as already used up, so none is offered)
    s.bountiesOffered = job.quiet ? 99 : 0;
    s.bountyNudge = '';
    this.regrowNoticeShown = false;
    this.weatherNoticeShown = false;
    s.emergency = null;
    this.emergencyTimer = 80 + rand() * 60;
    this.emergenciesLeft = job.quiet ? 0 : 2;
    s.sectionPar = [];
    for (let i = 0; i < g.sectionCount; i++) s.sectionPar.push(s.estimatePasses(i));
    s.profilesBefore = [];
    s.segmentStars = [];
    // Modifiers, rank perks, depot (machine + crew)
    s.mods = job.modifiers ?? [];
    s.perks = rankPerks(rankFor(totalBestStars(loadRecords())).index);
    const depot = loadDepot();
    s.machine = MACHINES[depot.active];
    s.crew = {
      firewatch: depot.crew.includes('firewatch'), welder: depot.crew.includes('welder'),
      mechanic: depot.crew.includes('mechanic'), spotter: depot.crew.includes('spotter'),
    };
    if (s.mods.includes('wornStones')) g.stoneLife = 40;
    g.deadline.pace = s.mods.includes('traffic') ? 0.6 : 1;
    // Fairer deadlines: easier contracts give the revenue trains longer countdowns
    g.deadline.windowScale = TRAIN_WINDOW_SCALE[job.difficulty] ?? 1;
    s.retryOffer = null;
    s.practiced.clear();
    g.results.resultFrame = null;
    g.results.captureRequested = false;
    s.startProfiles = [];
    for (let vi = 0; vi < track.segmentCount; vi++) {
      s.startProfiles.push({
        left: track.getProfile(vi, 'left').points.map((p) => ({ x: p.x, y: p.y })),
        right: track.getProfile(vi, 'right').points.map((p) => ({ x: p.x, y: p.y })),
      });
    }
    // Collectible: something old glinting beside the rail (museum)
    this.collectible = null;
    const cf = practice || g.isFirstJob ? null : collectibleFor(job.seed ?? hashSeed(job.id), g.sectionCount, loadMuseum());
    if (cf && world.crews) {
      const dist = track.sectionOffset + (cf.section + 0.5) * GAME_SECTION_LENGTH;
      const tp = track.getTrackPoint(dist);
      const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.09),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe08a).multiplyScalar(2.5) }));
      mesh.position.copy(tp.position).addScaledVector(tp.right, -1.55);
      mesh.position.y = -0.3;
      world.crews.group.add(mesh); // disposed with the crews
      this.collectible = { id: cf.id, dist, mesh, found: false };
    }
    const goal = document.getElementById('goal-line');
    if (goal) { const gl = currentGoal(); goal.textContent = gl ? `NEXT: ${gl}` : ''; goal.style.display = gl ? 'block' : 'none'; }
    for (let i = 0; i < g.sectionCount; i++) {
      s.profilesBefore.push(track.getProfile(s.middleSegmentOf(i), 'left').points.map((p) => ({ x: p.x, y: p.y })));
    }
  }

  /** A new world was built: the quiet-zone fine can be given again */
  resetQuietZone(): void {
    this.quietFined = false;
  }

  /** Every frame of play: run the job's events and show the most urgent one */
  updateJobEvents(dt: number): void {
    const g = this.game;
    const s = g.session;
    const world = g.world;
    const pos = g.grinderPosition;
    const consistFrom = pos - 50, consistTo = pos + 76;
    let event = '';

    world.wildlife?.update(dt, consistTo, consistFrom, g.dayNight.darkness > 0.6);
    world.bystanders?.update(dt, consistFrom, consistTo);

    // ---- Work crews: pass them slowly ----
    if (world.crews) {
      world.crews.update(dt, consistFrom, consistTo);
      // The warning comes early enough to brake from any speed: at least 70 m,
      // more when fast (braking distance at 5 m/s² plus 2 s to react)
      const v = Math.abs(g.grinderSpeed);
      const warnAhead = Math.max(70, (v * v) / (2 * 5) + v * 2);
      world.crews.crews.forEach((c, i) => {
        const inZone = consistTo > c.dist - WORK_ZONE_HALF && consistFrom < c.dist + WORK_ZONE_HALF;
        // (either direction: reversing toward a crew needs the warning too)
        const approaching = !inZone && (g.grinderSpeed >= 0
          ? consistTo > c.dist - WORK_ZONE_HALF - warnAhead && consistTo < c.dist - WORK_ZONE_HALF
          : consistFrom < c.dist + WORK_ZONE_HALF + warnAhead && consistFrom > c.dist + WORK_ZONE_HALF);
        // How long the player has been warned about this crew (fines need time to react)
        this.crewWarned[i] = inZone || approaching ? (this.crewWarned[i] ?? 0) + dt : 0;
        // Only while driving: grinding is always slower than the limit. A calm
        // reminder while you're slow enough; it turns red (ui/eventTone.ts)
        // only when you're in the zone, or nearly, and going too fast
        if ((inZone || approaching) && !g.isGrinding && v > 0.3) {
          const limit = `${Math.round(WORK_ZONE_SPEED * 2.237)} mph`;
          const gap = g.grinderSpeed >= 0 ? c.dist - WORK_ZONE_HALF - consistTo : consistFrom - (c.dist + WORK_ZONE_HALF);
          const braking = (v * v - WORK_ZONE_SPEED ** 2) / (2 * 5); // metres needed to slow down
          event = v > WORK_ZONE_SPEED && (inZone || gap < braking + v * 1.5) && !g.grinding.cruising
            ? `👷 SLOW DOWN — WORK CREW, ${limit} limit`
            : `👷 WORK CREW — keep it under ${limit}`;
        }
        if (inZone && v > WORK_ZONE_SPEED && !c.violated && fineAllowed(g.playTime, this.crewWarned[i])) {
          c.violated = true;
          s.jobBonus -= EVENT_PAY.safetyFine;
          s.loseCombo('SAFETY VIOLATION');
          g.floatingScore.show(`SAFETY VIOLATION  −$${EVENT_PAY.safetyFine}`, '#ff5544', window.innerWidth / 2, window.innerHeight / 2 - 60);
          if (g.audioReady) g.audio.playOvergrindAlarm();
        }
      });
      // ---- Broken rail: stop short and wait for the welders ----
      const br = world.crews.brokenRail;
      if (br && !br.fixed) {
        const ahead = br.dist - consistTo;
        if (this.weldTimer >= 0) {
          this.weldTimer -= dt;
          g.grinderSpeed = 0;
          event = `🔧 WELDING THE BROKEN RAIL… ${Math.ceil(this.weldTimer)} s`;
          this.weldSparkTimer -= dt;
          if (this.weldSparkTimer <= 0) {
            this.weldSparkTimer = 0.15;
            const tp = g.track.getTrackPoint(br.dist);
            g.grindEffects.weldSparks(tp.position.clone().addScaledVector(tp.right, -0.8));
          }
          if (this.weldTimer <= 0) {
            world.crews.fixBrokenRail();
            this.weldTimer = -1;
            g.floatingScore.show('RAIL WELDED — PROCEED', '#7dff8a');
          }
        } else if (ahead < 0) {
          // Ran over it: emergency stop, fine, and it still has to be welded
          // (no fine if there wasn't time to react: just the stop)
          g.grinderSpeed = 0;
          if (fineAllowed(g.playTime, this.brokenWarned)) {
            s.jobBonus -= EVENT_PAY.brokenRailFine;
            s.loseCombo('BROKEN RAIL');
            g.floatingScore.show(`RAN A BROKEN RAIL  −$${EVENT_PAY.brokenRailFine}`, '#ff5544');
          } else {
            g.floatingScore.show('EMERGENCY STOP — BROKEN RAIL', '#ff8866');
          }
          g.camera.shake(0.3);
          this.weldTimer = s.crew.welder ? 4 : 8;
        } else if (ahead < 70) {
          // Stopped anywhere short of the flag: the welders get to work (the
          // play-test found "STOP" at 45-70 m left you waiting for nothing)
          event = '⚠ BROKEN RAIL AHEAD — STOP SHORT OF THE FLAG';
          this.brokenWarned += dt;
          if (Math.abs(g.grinderSpeed) < 0.15) this.weldTimer = s.crew.welder ? 3.5 : 7;
        }
      }
    }

    // ---- Fire: hot stones on a dry day can set the grass alight ----
    const fire = g.fire;
    const dry = !g.weather.isRaining && !g.weather.isSnowing && g.weather.snowCover < 0.5
      && s.features.fires;
    if (!fire.active && dry && g.isGrinding && g.stoneHeat > 60) {
      const chance = (0.004 + (g.stoneHeat - 60) * 0.0009) * (this.calm ? 0.25 : 1); // per second (rarer during a set piece)
      if (Math.random() < chance * dt) {
        const d = Math.max(5, pos - 60);
        const tp = g.track.getTrackPoint(d);
        fire.ignite(tp.position.clone().addScaledVector(tp.right, -4.6).setY(-0.6), d);
        this.fireBurnTime = 0;
        this.fireFined = false;
        g.floatingScore.show('🔥 SPARKS STARTED A FIRE!', '#ff8844');
      }
    }
    const spraying = g.input.isKeyDown('x');
    let reach = false;
    if (fire.active) {
      // The nearer water car does the spraying
      const cars = [pos - 26, pos + 38];
      const car = cars.reduce((a, b) => (Math.abs(b - fire.dist) < Math.abs(a - fire.dist) ? b : a));
      reach = Math.abs(car - fire.dist) < 18 && Math.abs(g.grinderSpeed) < 1;
      const tp = g.track.getTrackPoint(Math.max(0.1, Math.min(g.track.totalLength - 0.1, car)));
      fire.setSpraying(spraying && reach, tp.position.clone().addScaledVector(tp.right, -1.6).setY(tp.position.y + 3.4));
      this.fireBurnTime += dt;
      if (this.fireBurnTime > (s.crew.firewatch ? 40 : 25) && !this.fireFined) {
        this.fireFined = true;
        s.jobBonus -= EVENT_PAY.fireFine;
        s.loseCombo('FIRE SPREAD');
        g.floatingScore.show(`FIRE SPREAD  −$${EVENT_PAY.fireFine} FINE`, '#ff5544');
      }
      event = reach ? (spraying ? '💧 SPRAYING…' : '🔥 FIRE — hold X to spray it')
        : '🔥 FIRE BEHIND — stop beside it and hold X to spray';
    } else {
      fire.setSpraying(false);
    }
    const dryCountry = g.currentJob?.region === 'prairie' || g.currentJob?.region === 'desert';
    const grow = (dryCountry ? 0.045 : 0.03) * (s.crew.firewatch ? 0.5 : 1);
    if (fire.update(dt, grow, reach) === 'out') {
      // Close call: put out just before it would have spread
      if (!this.fireFined && this.fireBurnTime > (s.crew.firewatch ? 32 : 18)) {
        s.jobBonus += EVENT_PAY.fireCloseCall; g.floatingScore.show(`CLOSE CALL! FIRE OUT  +$${EVENT_PAY.fireCloseCall}`, '#7dff8a');
      } else if (!this.fireFined) { s.jobBonus += EVENT_PAY.fireOut; g.floatingScore.show(`FIRE OUT  +$${EVENT_PAY.fireOut}`, '#8ad0ff'); }
      else g.floatingScore.show('FIRE OUT', '#8ad0ff');
    }

    // ---- Machine fault: stop and hold Z to repair it ----
    const fault = s.fault;
    // (a machine fault waits until a set piece is over)
    if (fault && !fault.active && !fault.fixed && g.playTime >= fault.at && !this.interrupted() && !this.calm) {
      fault.active = true;
      const info = FAULTS[fault.kind];
      g.radioDispatch.say('GRINDER 42 · MECHANIC', `${fault.rail === 'left' ? 'Left' : 'Right'} side: ${info.name.toLowerCase()}. Stop when you can and I'll sort it.`);
      if (g.audioReady) g.audio.playOvergrindAlarm();
      if (getSettings().rumble) g.input.rumble(0.8, 0.8, 400);
    }
    if (fault?.active) {
      const info = FAULTS[fault.kind];
      const stopped = Math.abs(g.grinderSpeed) < 0.15 && !g.isGrinding;
      if (stopped && g.input.isKeyDown('z')) {
        this.repairTime += dt;
        const need = FAULT_REPAIR_SECONDS * (s.crew.mechanic ? 0.6 : 1);
        event = `🔧 REPAIRING… ${Math.min(100, Math.round(this.repairTime / need * 100))}%`;
        if (this.repairTime >= need) {
          fault.active = false;
          fault.fixed = true;
          g.floatingScore.show('FAULT REPAIRED', '#7dff8a');
        }
      } else {
        this.repairTime = 0;
        event = `⚙ ${fault.rail.toUpperCase()} ${info.name} (${info.effect}) — stop and hold Z to repair`;
      }
    }

    // ---- Stone wear: stop and hold Z to put new stones on ----
    if (!fault?.active && g.stoneLife < 100 && Math.abs(g.grinderSpeed) < 0.15 && !g.isGrinding && g.input.isKeyDown('z')) {
      this.stoneChange += dt;
      const changeTime = 2.5 * s.perks.stoneChange;
      event = `🔩 CHANGING STONES… ${Math.min(100, Math.round(this.stoneChange / changeTime * 100))}%`;
      if (this.stoneChange >= changeTime) {
        g.stoneLife = 100;
        this.stoneChange = 0;
        const changed = g.stoneGrade !== g.nextStoneGrade;
        g.stoneGrade = g.nextStoneGrade;
        g.floatingScore.show(`NEW ${STONE_GRADES[g.stoneGrade].name.toUpperCase()} STONES FITTED`, '#7dff8a');
        if (changed && g.stoneGrade === 'fine') g.floatingScore.show('Finish on fine stones for a MIRROR FINISH', '#cfe8ff', undefined, undefined, 'low');
      }
    } else {
      this.stoneChange = 0;
      if (!event && g.stoneLife <= 30) event = `🔩 STONES WORN (${Math.round(g.stoneLife)}%) — stop and hold Z to change`;
    }
    // I: pick the grade for the next stone change
    if (g.input.wasKeyPressed('i')) {
      g.nextStoneGrade = nextGrade(g.nextStoneGrade);
      g.floatingScore.show(`NEXT STONES: ${STONE_GRADES[g.nextStoneGrade].name.toUpperCase()} (hold Z stopped to fit)`, '#cfe8ff', undefined, undefined, 'low');
    }
    const lifeEl = document.getElementById('stone-life');
    if (lifeEl) {
      const gr = STONE_GRADES[g.stoneGrade].name.toUpperCase();
      const next = g.nextStoneGrade !== g.stoneGrade ? `→${STONE_GRADES[g.nextStoneGrade].name.toUpperCase()[0]}` : '';
      g.hud.setText(lifeEl, `${gr} ${Math.round(g.stoneLife)}%${next}`);
      g.hud.setStyle(lifeEl, 'color', g.stoneLife > 30 ? 'var(--ui-dim)' : g.stoneLife > 10 ? 'var(--ui-accent)' : 'var(--ui-red)');
    }

    // ---- Revenue train: ask for a hold (T) ----
    const left = g.deadline.secondsLeft;
    if (left !== null && left < 45 && !event && s.features.wearAndHold) event = `🚆 Train close — press T to ask for a 60 s hold ($${Math.round(EVENT_PAY.trainHold * s.perks.holdCost)})`;
    if (g.input.wasKeyPressed('t') && s.features.wearAndHold && g.deadline.requestHold(60)) {
      s.holdsUsed++;
      const cost = Math.round(EVENT_PAY.trainHold * s.perks.holdCost);
      s.jobBonus -= cost;
      g.floatingScore.show(`DISPATCH: TRAIN HELD 60 s  −$${cost}`, '#ffcc55');
    }

    // ---- Weather changes the work (once per job, when you first grind in it) ----
    if (world.weatherMods.label && g.isGrinding && !this.weatherNoticeShown) {
      this.weatherNoticeShown = true;
      g.floatingScore.show(world.weatherMods.label, '#8ad0ff', undefined, undefined, 'low');
    }

    // ---- Regrowth: traffic keeps wearing sections nobody has touched yet ----
    if (s.features.wearAndHold) {
      this.regrowTimer += dt;
      if (this.regrowTimer >= REGROWTH_INTERVAL) {
        this.regrowTimer = 0;
        s.startRegrow();
      }
      s.stepRegrow(); // a few rail pieces per frame, so it never freezes
    }

    // ---- Emergency calls ----
    if (s.features.crews) {
      if (s.emergency) {
        s.emergency.left -= dt;
        const m = Math.floor(Math.max(0, s.emergency.left) / 60);
        const sec = Math.floor(Math.max(0, s.emergency.left) % 60).toString().padStart(2, '0');
        if (!event) event = `🚨 EMERGENCY: clear section ${s.emergency.sec + 1} — ${m}:${sec} (+$${EMERGENCY_PAY})`;
        if (s.emergency.left <= 0) {
          g.floatingScore.show('EMERGENCY MISSED', '#ff8866');
          s.emergency = null;
        }
      } else if (this.emergenciesLeft > 0) {
        // (waits while something else needs the player: no stacking)
        // (and runs at a quarter speed during a set piece)
        if (!this.interrupted()) this.emergencyTimer -= dt * (this.calm ? 0.25 : 1);
        if (this.emergencyTimer <= 0) {
          this.emergencyTimer = 120 + Math.random() * 80;
          const es = pickEmergencySection(s.segmentCompleted, g.track.getSectionIndex(pos), Math.random);
          if (es >= 0) {
            this.emergenciesLeft--;
            s.emergency = { sec: es, left: EMERGENCY_SECONDS + (s.crew.spotter ? 40 : 0) };
            g.radioDispatch.say('DISPATCH · MARGE', `Grinder 42, priority call: a crew reports section ${es + 1} is bad. Clear it in the next couple of minutes?`);
            if (g.audioReady) g.audio.playDing();
          }
        }
      }
    }

    // ---- Retry a section after an over-grind (practice: it won't score) ----
    if (s.retryOffer) {
      if (g.playTime > s.retryOffer.until || s.segmentCompleted[s.retryOffer.sec]) s.retryOffer = null;
      else {
        // (touch screens: short, it has to fit a phone; the RETRY button is in the prompt bar.
        // Both keep "Press Y": PromptBar looks for it to offer that button.)
        const n = s.retryOffer.sec + 1;
        if (!event) event = g.input.lastDevice === 'touch'
          ? `↺ Redo section ${n}? Press Y · practice`
          : `↺ Press Y to retry section ${n} from scratch (practice — won't score)`;
        if (g.input.wasKeyPressed('y')) s.retrySection(s.retryOffer.sec);
      }
    }

    // ---- Collectible: look at it from the grind camera as you pass ----
    const col = this.collectible;
    if (col && !col.found) {
      col.mesh.rotation.y += dt * 2;
      const gap = col.dist - (pos + 6);
      if (Math.abs(gap) < 40 && !event) event = '✨ Something glints by the left rail — switch to camera 5 to look';
      if (Math.abs(gap) < 7 && (g.camera.angle === 'grind' || g.camera.angle === 'cab')) {
        col.found = true;
        col.mesh.visible = false;
        addToMuseum(col.id);
        session.collectibles++;
        const info = COLLECTIBLES.find((c) => c.id === col.id)!;
        g.toast.show('🏺', `FOUND: ${info.name}`, `${info.note} — added to the museum (Career page)`);
        if (g.audioReady) g.audio.playSweetSpot();
      }
    }

    // ---- Switches ahead: lift the stones ----
    const hazards = world.hazards;
    if (hazards) {
      if (g.isGrinding && hazards.switchAhead(pos, 30, g.grinding.direction)) event = '⚠ SWITCH AHEAD — LIFT THE STONES (SPACE)';
      // Quiet zone: at night, by the town, go easy on the pressure
      const night = g.dayNight.darkness > 0.6;
      if (night && hazards.inQuietZone(pos)) {
        const p = (g.stonePressure.left + g.stonePressure.right) / 2;
        if (!event) event = `🌙 QUIET ZONE — keep pressure under ${QUIET.pressure}%`;
        this.quietWarned += dt;
        if (g.isGrinding && p > QUIET.pressure && !this.quietFined && fineAllowed(g.playTime, this.quietWarned)) {
          this.quietFined = true;
          s.jobBonus -= QUIET.fine;
          g.floatingScore.show(`NOISE COMPLAINT  −$${QUIET.fine}`, '#ff8866', undefined, undefined, 'high');
          g.radioDispatch.say('DISPATCH · MARGE', 'Grinder 42, we\'ve had a call from the town. Ease off through there, please.');
        }
      }
    }
    // ---- Station platform: less room to tilt the stones ----
    const plat = world.bystanders?.platform;
    this.atPlatform = !!plat && pos > plat.from - 2 && pos < plat.to + 2;
    if (this.atPlatform && !event) event = `🚉 PLATFORM — field-side stone tilt limited to +${PLATFORM_TILT}°`;

    // ---- New kind of damage: introduce it once ----
    const sec = g.track.getSectionIndex(pos + 6);
    if (sec >= 0 && !s.segmentCompleted[sec]) this.introduceKind(s.sectionKinds[sec]);

    // Through the Game (not the HUD directly): the play-test bot wraps game.setEvent
    g.setEvent(event);
  }

  /**
   * Is something already demanding the player's attention (a fire, the
   * welders, a machine fault, an emergency call, or a train under 45 s
   * away)? A new machine fault or emergency call waits until it's over, so
   * interruptions come one at a time. (Harder jobs should mean harder rail,
   * not more interruptions at once.)
   */
  private interrupted(): boolean {
    const g = this.game;
    const s = g.session;
    const train = g.deadline.secondsLeft;
    return g.fire.active || this.weldTimer >= 0 || !!s.fault?.active || !!s.emergency
      || (train !== null && train < 45);
  }

  /** A photo was saved: did it meet any photo challenges? */
  checkPhotoChallenges(): void {
    const g = this.game;
    const world = g.world;
    const cam = g.engine.camera;
    const inView = (p: THREE.Vector3, range: number) => {
      if (p.distanceTo(cam.position) > range) return false;
      const v = p.clone().project(cam);
      return v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
    };
    const hits: PhotoId[] = [];
    if (world.wildlife?.deerPositions().some((p) => inView(p, 90))) hits.push('deer');
    if (g.engine.fx.uFlash.value > 0.1 || world.flash > 0.1) hits.push('lightning');
    if (g.isGrinding && g.dayNight.darkness > 0.6) hits.push('nightsparks');
    if (g.engine.fx.uShaft.value.z > 0.08) hits.push('sunset');
    if (world.crews?.crews.some((c) => inView(g.track.getTrackPoint(c.dist).position, 60))) hits.push('crew');
    if (g.fire.active && inView(g.fire.group.position, 80)) hits.push('fire');
    if (g.weather.isSnowing && g.isGrinding) hits.push('snow');
    const fresh = completePhotos(hits);
    if (!fresh.length) return;
    const c = loadCareer();
    fresh.forEach((id, i) => {
      c.money += PHOTO_CHALLENGES[id].reward;
      setTimeout(() => g.toast.show('📸', `PHOTO CHALLENGE: ${PHOTO_CHALLENGES[id].name}`, `+$${PHOTO_CHALLENGES[id].reward}`), i * 600);
    });
    saveCareer(c);
  }

  /** First time you reach a kind of damage, a card explains it (once per career) */
  private introduceKind(kind: DefectKind | undefined): void {
    if (!kind) return;
    const seen = loadJSON<string[]>('kinds-seen-v1', []);
    if (seen.includes(kind)) return;
    saveJSON('kinds-seen-v1', [...seen, kind]);
    const info = DEFECT_KINDS[kind];
    // Through the Game: the play-test bot wraps game.showCard
    this.game.showCard('NEW KIND OF DAMAGE', info.name, `<div>${info.tip}.</div>
      <div style="font-size: 10px; color: #999; margin-top: 6px;">Its name shows above the profile displays while you're on it.</div>`, 7);
  }
}
