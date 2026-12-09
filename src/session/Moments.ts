/**
 * Moments - The "more fun" layer on top of a job (IMPROVEMENTS.md section 4).
 * One small object the Game owns (game.moments) that runs these each frame:
 *
 *   blocks       BlockChimes        #42 a bell + spark flare per restored 5 m block
 *   groove       Groove             #43 "in the groove" after ~5 s on target
 *   setPieces    SetPieceDirector   #45 hand-made moments on each route
 *   celebrations Celebrations       #46 sign pulled, crews wave, freight toot
 *   (planning)                      #44 the map's chosen target + train ETAs
 *
 * Game calls:
 *   startJob(job)       after the world is built (Game.rebuildForJob)
 *   update(dt)          every frame of play, after the grinding
 *   idle()              every frame that ISN'T play (paused, menus, job over)
 *   updateInspection()  every frame of the end-of-job inspection pass
 */

import type { Game } from '../Game';
import type { JobDefinition } from '../ui/JobSelect';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import { sectionEta } from '../game/planning';
import { BlockChimes } from './BlockChimes';
import { Groove } from './Groove';
import { SetPieceDirector } from './SetPieceDirector';
import { Celebrations } from './Celebrations';

/** How often the map's "can it be done before the train?" marks refresh (s) */
const PLAN_EVERY = 0.5;

export class Moments {
  readonly blocks: BlockChimes;
  readonly groove: Groove;
  readonly setPieces: SetPieceDirector;
  readonly celebrations: Celebrations;
  private planTimer = 0;

  constructor(private game: Game) {
    this.blocks = new BlockChimes(game);
    this.groove = new Groove(game);
    this.setPieces = new SetPieceDirector(game);
    this.celebrations = new Celebrations(game, this.setPieces);
    // Planning (#44): click / tap a section on the track map to make it NEXT
    game.trackMap.onChoose = (section) => this.chooseTarget(section);
  }

  /** A job's world has just been built */
  startJob(job: JobDefinition): void {
    this.blocks.reset();
    this.groove.stop();
    this.celebrations.reset();
    this.setPieces.startJob(job);
    this.game.trackMap.chosenTarget = -1;
  }

  /** Every frame of play */
  update(dt: number): void {
    this.blocks.update(dt);
    this.groove.update(dt);
    this.setPieces.update();
    this.celebrations.update(dt);
    this.planTimer -= dt;
    if (this.planTimer <= 0) { this.planTimer = PLAN_EVERY; this.updatePlan(); }
  }

  /** Not playing this frame: the groove ends, random events aren't held back */
  idle(): void {
    this.groove.stop();
  }

  /** The end-of-job inspection pass is running */
  updateInspection(): void {
    this.groove.stop();
    this.celebrations.updateInspection();
  }

  /**
   * The player clicked a section on the map. Unfinished: it becomes the NEXT
   * target (the arrow, the flag in the world, the prompt bar and the cruise
   * autopilot all follow it). Clicking the chosen one again clears it.
   */
  private chooseTarget(section: number): void {
    const g = this.game;
    const map = g.trackMap;
    if (section < 0 || section >= g.sectionCount) return;
    if (g.session.segmentCompleted[section]) {
      g.floatingScore.show(`SECTION ${section + 1} IS ALREADY DONE`, '#cfe8ff', undefined, undefined, 'low');
      return;
    }
    if (map.chosenTarget === section) {
      map.chosenTarget = -1;
      g.floatingScore.show('PLAN CLEARED — NEXT IS THE NEAREST SECTION', '#cfe8ff', undefined, undefined, 'low');
      return;
    }
    map.chosenTarget = section;
    const train = g.deadline.secondsLeft;
    const eta = this.etaFor(section);
    const fits = train === null ? '' : eta <= train ? '  ·  fits before the train' : '  ·  tight for the train';
    g.floatingScore.show(`PLAN: SECTION ${section + 1} NEXT${fits}  (double-tap W to cruise)`, '#8ad0ff', undefined, undefined, 'low');
  }

  /** Rough seconds until `section` could be finished from where the grinder is */
  private etaFor(section: number): number {
    const g = this.game;
    const s = g.session;
    const start = g.track.sectionOffset + section * GAME_SECTION_LENGTH;
    const passesLeft = (s.sectionPar[section] ?? 2) - (s.segmentPasses[section] || 0);
    return sectionEta(g.grinderPosition, start, GAME_SECTION_LENGTH, passesLeft);
  }

  /**
   * The map's planning marks: when a revenue train is on its way (or
   * scheduled), each unfinished section gets a dot: green if it could be
   * finished before the train arrives, red if not.
   */
  private updatePlan(): void {
    const g = this.game;
    const map = g.trackMap;
    // Drop a chosen target once it's finished
    if (map.chosenTarget >= 0 && g.session.segmentCompleted[map.chosenTarget]) map.chosenTarget = -1;
    const train = g.deadline.secondsLeft ?? map.scheduledSeconds;
    if (train === null || train < 0) { map.setPlanFits(null); return; }
    const fits: (boolean | null)[] = [];
    for (let i = 0; i < g.sectionCount; i++) {
      fits.push(g.session.segmentCompleted[i] ? null : this.etaFor(i) <= train);
    }
    map.setPlanFits(fits, train);
  }
}
