/**
 * JobSession - the state of the job being played, section by section.
 *
 * What it owns (all reset when a new job's world is built):
 *   - each section's progress: done or not, passes, stars, over-grind damage,
 *     hottest stone heat, slow order, kind of damage, starting accuracy
 *   - scoring: the 3-star combo, bonus pay, perfect passes, streak savers,
 *     the mid-job bounty and the emergency call
 *   - the job's setup: modifiers, rank perks, depot machine and crew,
 *     customer, machine fault, which job events are switched on
 *   - run statistics for the results screen (metal removed, feet restored,
 *     over-grinds, the ghost run)
 *
 * What it does:
 *   - puts the starting damage on the rails and picks the slow orders
 *   - finishes a section (completeSegment): stars, combo, bonuses, the
 *     celebration and the section banner
 *   - breaks the combo, re-wears untouched sections, resets a section for a
 *     practice retry, and notices when every section is done
 *
 * Everything else (the world, the HUD, job events, grinding) reads and writes
 * this state through `game.session`.
 */

import type { Game } from '../Game';
import { eventBus } from '../core/EventBus';
import { RailProfile } from '../rail/RailProfile';
import { GAME_SECTION_LENGTH, VISUAL_SEGMENT_LENGTH } from '../rail/RailTrack';
import type { JobDefinition } from '../ui/JobSelect';
import { loadLongHaul } from '../ui/JobSelect';
import type { BannerLine } from '../ui/FloatingScore';
import { sectionStars, EVENT_PAY } from '../game/rules';
import { sectionAccuracy, sectionMeanAccuracy, sectionWorstDeviation, sectionDeepestHump } from '../game/sectionMetrics';
import { getSettings } from '../core/settings';
import { loadJSON, saveJSON } from '../core/storage';
import { featuresFor } from '../game/lessons';
import {
  trackClassFor, applyTemplate, TRACK_CLASSES, curvePeaks, STONE_GRADES,
  REGROWTH_AMOUNT, REGROWTH_MAX, EMERGENCY_PAY, longHaulSeverity, type TrackClass,
} from '../game/depth';
import {
  rankPerks, MACHINES, earnSaver, session, type ModifierId, type SaverState,
} from '../game/engage';
import { COACH_LINES } from '../game/coach';
import { bountyStep, offerBounty, bountyText, type Bounty } from '../game/loop';
import { isMirrorFinish, MIRROR_BONUS, type Customer, type Fault } from '../game/ops';
import { routeCondition, conditionSeverity } from '../game/meta';
import {
  DEFECT_KINDS, chooseSectionKinds, defectPeaks, seededRandom, hashSeed, defectDepthAt, defectDepthScale,
  mixedKindFor, extraWearHumps, MIXED_DEPTH, type DefectKind,
  passEstimate,
} from '../game/defects';
import { Combo, isPerfectPass, type SectionRun } from '../game/scoring';

/** Both rails, in the order the profile displays use */
export const RAILS = ['left', 'right'] as const;
/** Damage kind → the mark drawn on the rail head (see RailBatch.setSurface) */
const DAMAGE_MARK: Record<DefectKind, number> = { wear: 1, corrugation: 2, headCheck: 3, gaugeFace: 4, flatCrown: 5 };

/** Rail pieces reshaped per frame during a regrowth round (see stepRegrow) */
const REGROWTH_PIECES_PER_FRAME = 6;

export class JobSession {
  // ---- Section progress ----
  initialSectionAccuracy: number[] = []; // mean accuracy at job start, for progress bars
  segmentCompleted: boolean[] = [];
  /** How many entries of segmentCompleted are true (kept up to date, not recounted every frame) */
  completedCount = 0;
  segmentPasses: number[] = [];
  /** Metres cut in each section since its last pass was counted (see game/turning.ts) */
  passMetres: number[] = [];
  segmentDamage: number[] = [];
  segmentSlowOrder: boolean[] = [];   // true = speed restricted
  /** Section the grinder was in last frame while grinding (for counting passes) */
  lastSectionIndex: number = -1;
  consecutiveCompleted: number = 0;
  /** Stars earned per finished section */
  segmentStars: number[] = [];
  /** Highest stone heat while grinding each section (for perfect passes) */
  sectionMaxHeat: number[] = [];
  /** Estimated passes per section at job start (for the "under par" bonus) */
  sectionPar: number[] = [];
  /** Defect kind of each section (see game/defects.ts) */
  sectionKinds: DefectKind[] = [];
  /** A second, lighter kind of damage in some Hard / Expert sections (null = none) */
  sectionMixKinds: (DefectKind | null)[] = [];
  /** Heading change across each section (+ = left), for curve wear */
  sectionTurn: number[] = [];
  /** Rounds of extra wear each section has had this job (capped at REGROWTH_MAX) */
  regrown: number[] = [];

  // ---- Track condition (game/depth.ts) ----
  baseTargetPoints = RailProfile.createAREMA136RE();
  trackClass: TrackClass = 'standard';
  /** Damage multiplier from the route's condition (see game/meta.ts) */
  conditionFactor = 1;

  // ---- Snapshots taken at job start ----
  /** Left-rail profile of each section's middle stretch at job start (results scrubber) */
  profilesBefore: { x: number; y: number }[][] = [];
  /** Every rail profile at job start (to put a section back for a retry) */
  startProfiles: { left: { x: number; y: number }[]; right: { x: number; y: number }[] }[] = [];
  retryOffer: { sec: number; until: number } | null = null;
  /** Sections replayed for practice: they don't score */
  practiced = new Set<number>();

  // ---- Scoring (game/scoring.ts) ----
  /** 3-star streak and its multiplier */
  combo = new Combo();
  /** Bonus pay earned this job (perfect passes, combos), paid at the end */
  jobBonus = 0;
  perfectCount = 0;
  mirrorCount = 0;
  savers: SaverState = loadJSON<SaverState>('savers-v1', { savers: 0, progress: 0 });
  /** The mid-job bounty, if one is running, and how many were offered */
  bounty: Bounty | null = null;
  bountiesOffered = 0;
  /** Set by the mid-job bounty (if one is running): replaces the nudge line */
  bountyNudge = '';
  /** Priority call: clear this section before the time runs out */
  emergency: { sec: number; left: number } | null = null;

  // ---- Run statistics ----
  trackRestoredFt: number = 0;
  totalMetalRemoved: number = 0;
  /** Over-grind events this job (for achievements / stats) */
  overgrindCount = 0;
  holdsUsed = 0;
  /** Pressure × seconds and seconds spent grinding (average pressure, for the scenic customer) */
  pressureSum = 0;
  grindSeconds = 0;
  /** Fast travel used this job (no-fast-travel badge) */
  usedFastTravel = false;
  /** Passes the player planned on the pre-job report (0 = no plan) */
  plannedPasses = 0;
  /** Best run's positions over time (raced on the track map), and this run's */
  ghost: number[] | null = null;
  ghostSamples: number[] = [];
  ghostTimer = 0;

  // ---- Job setup (picked in EventDirector.buildJobEvents) ----
  mods: ModifierId[] = [];
  perks = rankPerks(0);
  machine = MACHINES.g17;
  crew = { firewatch: false, welder: false, mechanic: false, spotter: false };
  customer: Customer = 'heavyHaul';
  fault: (Fault & { active: boolean; fixed: boolean }) | null = null;
  /** Which job events are switched on yet (staged tutorial, see game/lessons.ts) */
  features = featuresFor(0);

  constructor(private game: Game) {}

  /** Fresh scoring state for a newly built track (called from WorldBuilder.buildWorld) */
  resetForNewTrack(): void {
    const n = this.game.sectionCount;
    this.segmentCompleted = new Array(n).fill(false);
    this.completedCount = 0;
    this.segmentPasses = new Array(n).fill(0);
    this.passMetres = new Array(n).fill(0);
    this.segmentDamage = new Array(n).fill(0);
    this.segmentSlowOrder = new Array(n).fill(false);
    this.totalMetalRemoved = 0;
    this.trackRestoredFt = 0;
    this.lastSectionIndex = -1;
    this.consecutiveCompleted = 0;
    this.combo.reset();
    this.jobBonus = 0;
    this.perfectCount = 0;
    this.sectionMaxHeat = new Array(n).fill(0);
  }

  /** Remember each section's mean accuracy at job start (for the progress bars) */
  recordInitialAccuracy(): void {
    const g = this.game;
    this.initialSectionAccuracy = [];
    for (let sec = 0; sec < g.sectionCount; sec++) {
      this.initialSectionAccuracy.push(sectionMeanAccuracy(g.track, g.targetProfile, sec));
    }
  }

  /**
   * Generate multi-peak defects that require angle sweeping to fix.
   * Each section gets 2-4 distinct defect peaks at different lateral positions.
   * Later sections have more defects and tighter tolerance requirements.
   */
  applyInitialDefects(job: JobDefinition): void {
    const g = this.game;
    const totalVisual = g.track.segmentCount;
    // Seeded: the same contract always has the same damage (fair for best
    // scores); daily and random routes pass their own seed
    const rand = seededRandom(job.seed ?? hashSeed(job.id));
    // A well-kept route comes back in better shape; a neglected one worse
    this.conditionFactor = job.id.startsWith('daily-') || job.id.startsWith('random-')
      ? 1 : conditionSeverity(routeCondition(job.id));
    this.sectionKinds = job.id === 'practice'
      ? (['wear', 'corrugation', 'headCheck', 'gaugeFace', 'flatCrown'] as DefectKind[]).slice(0, g.sectionCount)
      : chooseSectionKinds(g.sectionCount, job.region, rand, g.isFirstJob);

    // Target profile for this route's class of track
    this.trackClass = job.id === 'practice' || g.isFirstJob ? 'standard' : trackClassFor(job.region, job.seed ?? 0);
    g.targetProfile.points = applyTemplate(this.baseTargetPoints, this.trackClass);
    g.targetProfile.name = TRACK_CLASSES[this.trackClass].name;
    // Long haul: a poor previous shift leaves more damage
    if (job.id.startsWith('haul-')) this.conditionFactor = longHaulSeverity(loadLongHaul().stars);
    if (job.modifiers?.includes('heavyDamage')) this.conditionFactor *= 1.3;
    // How much each section turns (+ = left): curves wear the high and low rail differently
    const sectionTurn: number[] = [];
    for (let s = 0; s < g.sectionCount; s++) {
      const a = g.track.getTrackPoint(g.track.sectionOffset + s * GAME_SECTION_LENGTH).forward;
      const b = g.track.getTrackPoint(Math.min(g.track.totalLength - 0.1, g.track.sectionOffset + (s + 1) * GAME_SECTION_LENGTH)).forward;
      let d = Math.atan2(b.x, b.z) - Math.atan2(a.x, a.z);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      sectionTurn.push(-d); // heading grows turning right (+x), so negate for "+ = left"
    }
    this.sectionTurn = sectionTurn;
    // How bad the damage is on this job (its severity × the route's condition)
    const jobSeverity = job.defectSeverity * this.conditionFactor;
    // Hard and Expert: some sections mix in a second kind of damage (see game/defects.ts)
    this.sectionMixKinds = this.sectionKinds.map((k) =>
      job.id === 'practice' || g.isFirstJob ? null : mixedKindFor(k, job.defectSeverity, rand));

    for (let vi = 0; vi < totalVisual; vi++) {
      const viDist = vi * VISUAL_SEGMENT_LENGTH;
      const secIdx = g.track.getSectionIndex(viDist);
      // Skip lead-in and run-out track (outside the scored sections)
      if (secIdx < 0) continue;
      // First 2 sections are easy for onboarding: one light pass. (Was 0.15:
      // with the gentler depths of round 4 that left humps too small to
      // measure, so there was nothing to grind and the lesson stalled)
      const easyMult = (g.isFirstJob && secIdx < 2) ? 0.5 : 1.0;
      // Depth ramps up along the route and (gently) with severity: all the
      // tuning is in defectDepthScale (game/defects.ts)
      const difficulty = defectDepthScale(jobSeverity, secIdx / g.sectionCount) * easyMult;
      const kind = this.sectionKinds[secIdx];
      const mix = this.sectionMixKinds[secIdx];

      for (const rail of ['left', 'right'] as const) {
        // Same kind on both rails, but each 5 m stretch of each rail varies a little
        const peaks = [
          ...defectPeaks(kind, rand, extraWearHumps(job.defectSeverity)),
          ...(mix ? defectPeaks(mix, rand).map((p) => ({ ...p, base: p.base * MIXED_DEPTH })) : []),
          ...(g.isFirstJob ? [] : curvePeaks(sectionTurn[secIdx] ?? 0, rail)),
        ];
        const profile = g.track.getProfile(vi, rail);
        for (const point of profile.points) {
          point.y -= defectDepthAt(point.x, peaks, difficulty, rand);
        }
        profile.markChanged();
        g.track.rebuildSegment(vi, rail);
      }
    }
  }

  /** Set the damage glow intensity on each 3D rail segment based on defect severity */
  setSegmentDefectGlow(): void {
    const g = this.game;
    for (let vi = 0; vi < g.track.segmentCount; vi++) {
      for (const rail of ['left', 'right'] as const) {
        const profile = g.track.getProfile(vi, rail);
        const dev = profile.compare(g.targetProfile);
        const severity = Math.min(1, dev.averageDeviation * 8);
        const segments = rail === 'left' ? g.track.leftSegments : g.track.rightSegments;
        if (vi < segments.length) {
          segments[vi].setDefectSeverity(severity);
          // Marks on the rail head show the kind of damage from a distance
          const kind = this.sectionKinds[g.track.getSectionIndex(vi * VISUAL_SEGMENT_LENGTH)];
          segments[vi].setDamageKind(kind ? DAMAGE_MARK[kind] : 0);
        }
      }
    }
  }

  /** Only assign slow orders to the worst ~45% of sections based on defect severity */
  assignSlowOrders(): void {
    const g = this.game;
    // Compute severity per section
    const severities: { sec: number; sev: number }[] = [];
    for (let sec = 0; sec < g.sectionCount; sec++) {
      if (g.track.getSegmentsForSection(sec).length === 0) continue;
      severities.push({ sec, sev: sectionWorstDeviation(g.track, g.targetProfile, sec) });
    }

    // Sort by severity, worst first
    severities.sort((a, b) => b.sev - a.sev);

    // Only the top ~45% get slow orders
    const slowCount = Math.ceil(severities.length * 0.45);
    this.segmentSlowOrder = new Array(g.sectionCount).fill(false);
    for (let i = 0; i < slowCount; i++) {
      this.segmentSlowOrder[severities[i].sec] = true;
    }
  }

  /** Paint each section's damage, accuracy and slow order onto the track map */
  updateTrackMapDefects(): void {
    const g = this.game;
    for (let sec = 0; sec < g.sectionCount; sec++) {
      if (g.track.getSegmentsForSection(sec).length === 0) continue;
      g.trackMap.updateSegment(sec, {
        defectSeverity: Math.min(1, sectionWorstDeviation(g.track, g.targetProfile, sec) * 10),
        accuracy: sectionAccuracy(g.track, g.targetProfile, sec),
        slowOrder: this.segmentSlowOrder[sec],
        kindCode: this.sectionKinds[sec] ? DEFECT_KINDS[this.sectionKinds[sec]].short : undefined,
      });
    }
    g.trackMap.describe = (i) => this.describeSection(i);
  }

  /** Track map hover: what this section needs */
  describeSection(i: number): string {
    const g = this.game;
    if (i < 0 || i >= g.sectionCount) return '';
    const kind = this.sectionKinds[i];
    const info = kind ? DEFECT_KINDS[kind] : null;
    if (this.segmentCompleted[i]) return `<b style="color:#7dff8a">SECTION ${i + 1} · DONE</b>`;
    const acc = Math.round(sectionAccuracy(g.track, g.targetProfile, i) * 100);
    const passes = this.estimatePasses(i);
    // Suggested settings from the worst hump of each rail in the middle stretch
    const vi = this.middleSegmentOf(i);
    const aim = RAILS.map((rail) => {
      const z = g.worstZonesFor(g.track.getProfile(vi, rail)).find((q) => q.severity > g.targetProfile.tolerance);
      return z ? `${Math.round(Math.max(-40, Math.min(40, z.centerX / 0.7)))}°` : '—';
    });
    const press = kind ? { wear: 50, corrugation: 40, headCheck: 80, gaugeFace: 75, flatCrown: 35 }[kind] : 50;
    const mix = this.sectionMixKinds[i];
    return `<b style="color:#ffcc55">SECTION ${i + 1} · ${info ? info.name : ''}${mix ? ' + ' + DEFECT_KINDS[mix].name : ''}</b><br>`
      + `${info ? info.tip + '<br>' : ''}`
      + `<span style="color:#8ad0ff">Try: angle L ${aim[0]} · R ${aim[1]} · pressure ~${press}%</span><br>`
      + `Accuracy ${acc}% · est. ${passes} pass${passes === 1 ? '' : 'es'}`
      + (this.segmentSlowOrder[i] ? '<br><span style="color:#ffcc00">Slow order: 10 mph until fixed</span>' : '');
  }

  /**
   * Roughly how many grinding passes a section needs, from its tallest hump
   * and the kind of damage (numbers in game/defects.ts).
   */
  estimatePasses(sec: number): number {
    const g = this.game;
    // The deepest hump decides it (the play-test found the average deviation
    // said "1 pass" for every section of every job)
    const excess = sectionDeepestHump(g.track, g.targetProfile, sec) - g.targetProfile.tolerance;
    return passEstimate(this.sectionKinds[sec], excess, g.upgrades.removal);
  }

  /** The visual segment in the middle of a section */
  middleSegmentOf(section: number): number {
    const track = this.game.track;
    const d = track.sectionOffset + (section + 0.5) * GAME_SECTION_LENGTH;
    return Math.min(track.segmentCount - 1, Math.floor(d / VISUAL_SEGMENT_LENGTH));
  }

  /**
   * The stretch of rail under a switch has nothing to grind (you lift the
   * stones over it): put it back to the target profile.
   */
  clearSwitchStretches(): void {
    const g = this.game;
    const hazards = g.world.hazards;
    if (!hazards) return;
    const touched = new Set<number>();
    for (const z of hazards.switches) {
      const vi = g.track.getSegmentIndex(z.from + 0.5);
      for (const rail of RAILS) {
        const p = g.track.getProfile(vi, rail);
        p.points.forEach((pt, i) => { pt.y = g.targetProfile.points[i]?.y ?? pt.y; });
        p.markChanged();
        g.track.rebuildSegment(vi, rail);
      }
      touched.add(g.track.getSectionIndex(z.from + 0.5));
    }
    if (!touched.size) return;
    this.setSegmentDefectGlow();
    for (const sec of touched) {
      if (sec >= 0) this.initialSectionAccuracy[sec] = sectionMeanAccuracy(g.track, g.targetProfile, sec);
    }
  }

  /**
   * Add a little more of each untouched section's damage (traffic keeps
   * wearing it).
   *
   * Reshaping a rail piece and rebuilding its 3D model is slow, and doing every
   * piece of the track in one frame caused a visible freeze. So this is done a
   * few pieces per frame: startRegrow() begins a round, and stepRegrow() (called
   * every frame) works through the next `budget` pieces until the round is done.
   * regrowUntouched() still does a whole round at once (used by tests).
   */
  regrowUntouched(): void {
    this.startRegrow();
    this.stepRegrow(Infinity);
  }

  /** Begin a regrowth round (it's worked through by stepRegrow) */
  startRegrow(): void {
    this.regrowCursor = 0;
    this.regrowTouched.clear();
    this.regrowAny = false;
  }

  /** Abandon a running round (a new job is starting) */
  stopRegrow(): void { this.regrowCursor = -1; }

  /** Regrow the next `budget` rail pieces of the current round (if one is running) */
  stepRegrow(budget = REGROWTH_PIECES_PER_FRAME): void {
    const g = this.game;
    if (this.regrowCursor < 0) return; // no round running
    const current = g.track.getSectionIndex(g.grinderPosition);
    const rand = Math.random;
    const touched = this.regrowTouched;
    let done = 0;
    for (; this.regrowCursor < g.track.segmentCount && done < budget; this.regrowCursor++) {
      const vi = this.regrowCursor;
      const sec = g.track.getSectionIndex(vi * VISUAL_SEGMENT_LENGTH);
      if (sec < 0 || sec === current || this.segmentCompleted[sec] || (this.segmentPasses[sec] || 0) > 0) continue;
      // (a section counts once per round, so check the cap only when first seen)
      if (!touched.has(sec) && (this.regrown[sec] ?? 0) >= REGROWTH_MAX) continue;
      // Not under a switch: you can't grind there (the stones must be lifted),
      // so wear there could never be fixed (the play-test bot got stuck on it)
      if (g.world.hazards?.onSwitch(vi * VISUAL_SEGMENT_LENGTH + 0.5)) continue;
      if (!touched.has(sec)) { touched.add(sec); this.regrown[sec] = (this.regrown[sec] ?? 0) + 1; }
      this.regrowAny = true;
      done++;
      for (const rail of ['left', 'right'] as const) {
        const profile = g.track.getProfile(vi, rail);
        const peaks = defectPeaks(this.sectionKinds[sec], rand);
        for (const p of profile.points) p.y -= defectDepthAt(p.x, peaks, REGROWTH_AMOUNT);
        profile.markChanged();
        g.track.rebuildSegment(vi, rail);
      }
    }
    if (this.regrowCursor < g.track.segmentCount) return; // more next frame
    this.regrowCursor = -1; // round finished
    if (this.regrowAny && !g.events.regrowNoticeShown) {
      g.events.regrowNoticeShown = true;
      g.floatingScore.show('Traffic is wearing the sections you haven\'t touched', '#ffb070',
        window.innerWidth / 2, window.innerHeight / 2 + 120);
    }
  }
  /** Next rail piece of the running regrowth round (-1 = no round running) */
  private regrowCursor = -1;
  /** Sections already counted in this round */
  private regrowTouched = new Set<number>();
  /** Did this round change anything? */
  private regrowAny = false;

  /** Put a section back the way it was at job start, and back the consist up to it */
  retrySection(sec: number): void {
    const g = this.game;
    for (let vi = 0; vi < g.track.segmentCount; vi++) {
      if (g.track.getSectionIndex(vi * VISUAL_SEGMENT_LENGTH) !== sec) continue;
      for (const rail of ['left', 'right'] as const) {
        const profile = g.track.getProfile(vi, rail);
        const saved = this.startProfiles[vi][rail];
        profile.points.forEach((p, i) => { p.y = saved[i].y; });
        profile.markChanged();
        g.track.rebuildSegment(vi, rail);
      }
    }
    this.segmentPasses[sec] = 0;
    this.passMetres[sec] = 0;
    this.segmentDamage[sec] = 0;
    this.sectionMaxHeat[sec] = 0;
    this.practiced.add(sec);
    this.retryOffer = null;
    g.grinderPosition = Math.max(0, g.track.sectionOffset + sec * GAME_SECTION_LENGTH - 20);
    g.grinderSpeed = 0;
    g.grinding.resetDriving();
    g.trackMap.updateSegment(sec, { grindProgress: 0, accuracy: 0 });
    g.floatingScore.show(`SECTION ${sec + 1} RESET — PRACTICE RUN`, '#8ad0ff');
  }

  /** The 3-star streak is broken (over-grind / overheat) */
  loseCombo(reason: string): void {
    const g = this.game;
    // A streak saver keeps a combo of 3+ alive once
    if (this.combo.count >= 3 && this.savers.savers > 0) {
      this.savers = { ...this.savers, savers: this.savers.savers - 1 };
      saveJSON('savers-v1', this.savers);
      g.floatingScore.show(`${reason} — SAVER USED, STREAK KEPT (${this.savers.savers} left)`, '#8ad0ff',
        window.innerWidth / 2, window.innerHeight / 2 - 90);
      return;
    }
    const had = this.combo.count > 1;
    this.combo.break();
    g.hud.updateComboHud();
    if (had) {
      g.floatingScore.show(`${reason} — COMBO LOST`, '#ff6655', undefined, undefined, 'high');
      if (getSettings().rumble) g.input.rumble(1, 0.2, 320);
      if (g.audioReady) g.audio.playComboBreak();
    }
  }

  /**
   * A section passes. Called through game.completeSegment() (the play-test
   * bot wraps that one to log results).
   * @param accepted - signed off over-ground (nothing left to grind): one star, no bonuses
   */
  completeSegment(sectionIndex: number, accuracy: number, accepted = false): void {
    const g = this.game;
    // The job's final section: a moment of slow motion
    if (this.completedCount === g.sectionCount - 1 && !getSettings().reducedMotion) g.engine.slowMo(1400, 0.3);
    const hadSlowOrder = this.segmentSlowOrder[sectionIndex];
    if (hadSlowOrder) g.world.slowSigns?.clear(sectionIndex); // board spins to green
    this.segmentCompleted[sectionIndex] = true;
    this.completedCount++;
    this.segmentSlowOrder[sectionIndex] = false;
    this.consecutiveCompleted++;

    // Star rating: accuracy, minus penalties for extra passes and over-grind damage
    const stars = accepted ? 1 : sectionStars(accuracy, this.segmentPasses[sectionIndex] || 0, this.segmentDamage[sectionIndex] || 0);
    // Everything about this section goes in ONE banner (it used to be up to
    // eight separate pop-ups at once)
    const lines: BannerLine[] = [];
    if (accepted) lines.push({ text: 'SIGNED OFF OVER-GROUND', color: '#ffb0a0' });
    // Skill scoring: perfect pass, combo, bonus pay (see game/scoring.ts)
    const run: SectionRun = {
      passes: this.segmentPasses[sectionIndex] || 0,
      damage: this.segmentDamage[sectionIndex] || 0,
      maxHeat: this.sectionMaxHeat[sectionIndex] || 0,
    };
    const perfect = !accepted && isPerfectPass(accuracy, run);
    if (perfect) this.perfectCount++;
    const practiced = this.practiced.has(sectionIndex);
    let bonus = practiced ? 0 : Math.round(this.combo.sectionDone(stars, perfect) * STONE_GRADES[g.stoneGrade].bonus);
    if (practiced) lines.push({ text: 'PRACTICE — NOT SCORED', color: '#aaaaaa' });
    // Close call: cleared with the revenue train almost here
    const trainIn = g.deadline.secondsLeft;
    if (!practiced && trainIn !== null && trainIn < 15) {
      bonus += EVENT_PAY.trainCloseCall;
      lines.push({ text: `CLOSE CALL WITH THE TRAIN  +$${EVENT_PAY.trainCloseCall}`, color: '#ff66ff' });
    }
    // Streak savers: one for every few perfect passes
    if (perfect && !practiced) {
      const before = this.savers.savers;
      this.savers = earnSaver(this.savers);
      saveJSON('savers-v1', this.savers);
      if (this.savers.savers > before) g.toast.show('★', 'STREAK SAVER EARNED', 'Your next combo break is forgiven');
      session.perfects++;
    }
    if (this.emergency && this.emergency.sec === sectionIndex) {
      bonus += EMERGENCY_PAY;
      this.emergency = null;
      lines.push({ text: `EMERGENCY CLEARED  +$${EMERGENCY_PAY}`, color: '#7dff8a' });
      g.radioDispatch.say('DISPATCH · MARGE', 'Emergency section cleared. That one\'s going in your file, Grinder 42.');
    }
    // Mirror finish: finished on fine stones, very accurately
    if (!practiced && !accepted && isMirrorFinish(g.stoneGrade, accuracy)) {
      const m = Math.round(MIRROR_BONUS * this.combo.multiplier);
      bonus += m;
      this.mirrorCount++;
      lines.push({ text: `MIRROR FINISH  +$${m}`, color: '#cfe8ff' });
    }
    // Under par: finished in no more passes than the estimate at job start
    const par = this.sectionPar[sectionIndex] ?? 99;
    if (run.passes + 1 <= par && par > 1) {
      bonus += EVENT_PAY.underPar;
      lines.push({ text: `UNDER PAR  +$${EVENT_PAY.underPar}`, color: '#8ad0ff' });
    }
    this.jobBonus += bonus;
    g.hud.updateComboHud();
    // Mid-job bounty: settle it, or offer one when you're on a roll
    if (!practiced && !accepted) {
      if (this.bounty) {
        const res = bountyStep(this.bounty, stars, perfect);
        if (res === 'won') {
          this.jobBonus += this.bounty.reward;
          lines.push({ text: `BOUNTY CLAIMED  +$${this.bounty.reward}`, color: '#ff88cc' });
          this.bounty = null;
        } else if (res === 'lost') {
          lines.push({ text: 'BOUNTY MISSED', color: '#aa8899' });
          this.bounty = null;
        }
      } else if (g.hud.layers.money) { // (no bounties while the HUD hides money: first job)
        const b = offerBounty(this.combo.count, this.bountiesOffered, g.sectionCount - this.completedCount, Math.random);
        if (b) {
          this.bounty = b;
          this.bountiesOffered++;
          setTimeout(() => {
            if (!g.jobComplete && this.bounty === b) g.toast.show('◎', 'BOUNTY OFFERED', bountyText(b).replace('BOUNTY: ', ''));
          }, 900);
        }
      }
      this.bountyNudge = this.bounty ? bountyText(this.bounty) : '';
    }
    for (const m of g.hud.coach.sectionDone()) {
      g.toast.show('✔', 'TIP LEARNED', `The coach won't mention it again: "${COACH_LINES[m].split(' — ')[0]}"`);
    }
    // Track restored: each section is ~20m = 65ft of rail returned to full speed
    const sectionFt = Math.round(GAME_SECTION_LENGTH * 3.281); // metres → feet
    this.trackRestoredFt += sectionFt;

    // Celebration: the section turns polished, then a bright glint sweeps along
    // it stretch by stretch while spark fountains ripple down both rails
    const track = g.track; // capture: a restart may replace the track mid-sweep
    track.getSegmentsForSection(sectionIndex).forEach((vi, order) => {
      if (vi >= track.leftSegments.length) return;
      track.leftSegments[vi].setGrindProgress(1);
      track.rightSegments[vi].setGrindProgress(1);
      setTimeout(() => {
        track.leftSegments[vi].flashComplete();
        track.rightSegments[vi].flashComplete();
      }, order * 110);
    });
    const sectionStart = track.sectionOffset + sectionIndex * GAME_SECTION_LENGTH;
    // Bigger celebration for better work
    const strength = perfect ? 2 : stars >= 3 ? 1.4 : stars === 2 ? 1 : 0.6;
    g.grindEffects.celebrate(track, sectionStart, sectionStart + GAME_SECTION_LENGTH, strength);
    // Make it land: a brief freeze and a punch-in (bigger for better work)
    g.engine.hitStop(perfect ? 110 : stars >= 3 ? 80 : 50);
    if (getSettings().rumble) g.input.rumble(perfect ? 0.7 : 0.45, 0.5, perfect ? 380 : 220);
    g.camera.punch(perfect ? 1.6 : stars >= 3 ? 1.1 : 0.6);

    // The section banner: stars, what it earned, and what's next
    const head: BannerLine[] = [
      { text: '★'.repeat(stars) + '☆'.repeat(3 - stars), color: stars === 3 ? '#ffdd00' : '#aaaaaa' },
      { text: `+${sectionFt} FT RESTORED${hadSlowOrder ? ' · SLOW ORDER LIFTED' : ''}`, color: '#44ff44' },
    ];
    // Layered HUD (hudLayers.ts): on early jobs the money and combo readouts
    // are hidden, so the banner doesn't talk about them either
    const shows = g.hud.layers;
    if (perfect) head.push({ text: shows.money ? `PERFECT PASS  +$${bonus}` : 'PERFECT PASS', color: '#ffd84a' });
    else if (bonus > 0 && shows.money) head.push({ text: `BONUS  +$${bonus}`, color: '#9fe0a0' });
    if (this.combo.count > 1 && shows.combo) head.push({ text: `COMBO ${this.combo.count}  ×${this.combo.multiplier.toFixed(2).replace(/\.?0+$/, '')}`,
      color: this.combo.count >= 5 ? '#ff66ff' : '#ffaa00' });
    const extra = shows.money ? lines : lines
      .filter((l) => !l.text.startsWith('BOUNTY'))
      .map((l) => ({ ...l, text: l.text.replace(/\s+\+\$[\d,]+$/, '') })); // "CLOSE CALL…  +$50" → "CLOSE CALL…"
    g.floatingScore.banner(`SECTION ${sectionIndex + 1} COMPLETE`, perfect ? '#ffd84a' : '#ffffff',
      [...head, ...extra], this.nextNudge(stars));

    // Track map
    this.segmentStars[sectionIndex] = stars;
    g.trackMap.updateSegment(sectionIndex, { completed: true, slowOrder: false, stars });

    // Audio: the fanfare scales with how well it went
    if (g.audioReady) {
      g.audio.playSectionFanfare(stars, perfect, this.combo.count);
      if (perfect) g.audio.music?.sting();
    }
    const calm = getSettings().reducedMotion;
    // Perfect pass: a beat of slow motion on the shining rail
    if (perfect && !calm && this.completedCount < g.sectionCount) g.engine.slowMo(500, 0.45);
    // Close call with the revenue train: a one-second replay from the lineside
    if (!calm && !practiced && trainIn !== null && trainIn < 15 && this.completedCount < g.sectionCount) {
      g.camera.startReplay(1.3);
      g.engine.slowMo(1300, 0.3);
    }

    // Screen shake for completion
    g.camera.shake(0.05);

    // Tell the world (session/Celebrations.ts: crews wave, a freight toots
    // past, a set piece's 3-star bonus)
    eventBus.emit('section-complete', {
      section: sectionIndex, stars, practiced, last: this.completedCount >= g.sectionCount,
    });
  }

  /**
   * The "one more" line under the section banner: how close the next combo
   * step, bounty or job star is (see the addictive-loop notes in src/README.md).
   */
  nextNudge(stars: number): string {
    const g = this.game;
    const left = g.sectionCount - this.completedCount;
    if (left <= 0) return 'LAST SECTION — INSPECTION PASS NEXT';
    const fmt = (m: number) => m.toFixed(2).replace(/\.?0+$/, '');
    // (bounty and combo only once the HUD shows money and combos: hudLayers.ts)
    if (this.bountyNudge && g.hud.layers.money) return this.bountyNudge;
    if (this.combo.count >= 1 && stars >= 3 && g.hud.layers.combo) {
      return `${left} to go · next 3★ → COMBO ×${fmt(Math.min(3, 1 + 0.25 * this.combo.count))}`;
    }
    // Where the job's stars stand now (RQI over the whole route)
    const rqi = g.inspectionReport.computeJobReport(g.track, g.targetProfile).overallRQI;
    const steps = [60, 75, 85, 95];
    const next = steps.find((t) => rqi < t);
    return next ? `${left} to go · route RQI ${Math.round(rqi)} — ★${steps.indexOf(next) + 2} at ${next}` : `${left} to go · route RQI ${Math.round(rqi)} — 5★ pace`;
  }

  /** Every section done? Then the job is complete: start the inspection pass */
  checkJobComplete(): void {
    const g = this.game;
    if (g.jobComplete) return;
    const completedCount = this.completedCount;
    if (completedCount >= g.sectionCount) {
      g.jobComplete = true;
      // Start inspection pass instead of immediately showing report
      g.results.startInspectionPass();
    }
  }

  /** Name each section in a report by its real damage kind */
  labelDefects<R extends { sections: Array<{ index: number; defectType: string }> }>(report: R): R {
    for (const sec of report.sections) {
      const kind = this.sectionKinds[sec.index];
      if (kind) sec.defectType = DEFECT_KINDS[kind].name;
    }
    return report;
  }
}
