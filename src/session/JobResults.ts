/**
 * JobResults - the end of a job: inspection pass, arrival and the results screen.
 *
 * What it owns: the inspection pass timer, the end-of-job vista shot, and the
 * captured frame used for the share card.
 *
 * What it does:
 *   - startInspectionPass() / handleInspectionPass(): the end of a job, in
 *     three stages. 'celebrate': the last section gets its moment (sparks, the
 *     glint, the banner) while the consist rolls to a stop. 'run': the consist
 *     runs the line fast while the camera flies along the left side of it.
 *     'vista': it brakes, and the camera cranes up over the restored track.
 *     SPACE, ENTER, ESC or a tap skips to the report.
 *   - arrival(): horn, cheer, Marge on the radio, a glint along the whole line
 *   - showCompletionReport(): stars, pay (contract, bonuses, customer, plan,
 *     long haul), records, and the results screen with share / initials
 *   - afterJobProgress(): career bookkeeping (stats, streaks, route condition,
 *     ghost, achievements, mastery, badges, weekly ladder, event rewards, paint)
 *   - suggestNextJob(): the contract offered next
 */

import * as THREE from 'three';
import type { Game } from '../Game';
import { GAME_SECTION_LENGTH, VISUAL_SEGMENT_LENGTH } from '../rail/RailTrack';
import { JOBS, loadLongHaul, saveLongHaul, type JobDefinition } from '../ui/JobSelect';
import { jobStars, EVENT_PAY } from '../game/rules';
import { recordResult, loadRecords, formatTime } from '../game/progress';
import { saveJSON } from '../core/storage';
import { FAR_VIEW } from '../core/viewDistance';
import { planBonus, longHaulBonus, LONG_HAUL_SHIFTS } from '../game/depth';
import { modifierPay, earnSaver, session, weekKey } from '../game/engage';
import {
  currentGoal, loadGhost, saveGhost, timeMedal, recordGradeAndMedal, updateRouteConditions,
  boardRank, addBoardEntry, loadStats, saveStats, nextDailyStreak, selectedLivery, LIVERIES, liveryProgress, loadBoard,
} from '../game/meta';
import {
  addMastery, MASTERY_UNLOCKS, awardBadges, BADGES, loadLadder, saveLadder, LADDER_RUNG_PAY, LADDER_TOP_PAY,
  currentEvent, grantEventRewards, loadCustomPaint,
} from '../game/loop';
import { addCrewJob } from '../game/story';
import { CUSTOMERS, customerMet } from '../game/ops';
import { makeShareCard, shareBlob } from '../ui/ShareCard';
import { checkAchievements, unlockedAchievements } from '../game/achievements';
import { todayKey } from '../game/routes';
import { jobGrade, GRADE_COLORS, type Grade } from '../game/scoring';
import { loadCareer, saveCareer, jobPay, totalBestStars, formatMoney, isUnlocked } from '../game/career';
import { explainStars } from './starReasons';
import { scoreGoals, goalsResultHTML } from '../game/goals';
import { loadGrand, saveGrand, recordGrandShift, isGrandJob, GRAND_SHIFTS } from '../game/grand';
import { openCredits } from '../ui/Credits';
import { keyCap, keyFor } from '../ui/keyGlyphs';
import { fadeIn, fadeOut } from '../ui/ScreenFade';

/** Inspection pass: where it starts (m along the track) and its speed (m/s) */
const RUN_START = 50;
const RUN_SPEED = 25;
/** It rolls into the closing shot at this speed, braking at RUN_BRAKE m/s² before that */
const RUN_END_SPEED = 5;
const RUN_BRAKE = 9;
/** How long the last section is celebrated before the inspection pass (real ms) */
const CELEBRATE_MS = 1900;
/** The closing shot: its length, and when the share card's picture is taken (s) */
const VISTA_SECONDS = 5;
const VISTA_PHOTO_AT = 4.6;

export class JobResults {
  /** Which part of the end-of-job sequence is playing (see the header) */
  private stage: 'celebrate' | 'run' | 'vista' = 'celebrate';
  /** performance.now() when the last section was finished */
  private finishedAt = 0;
  /** The curtain is moving: nothing else may start until it's done */
  private fading = false;
  private skipHint: HTMLElement | null = null;
  /** Seconds the next revenue train was still away when the job was finished */
  private trainSpare = 0;
  /** End-of-job vista: seconds into the shot, or -1 */
  vistaTime = -1;
  /** A frame of the vista, for the share card */
  resultFrame: Blob | null = null;
  captureRequested = false;

  // Pre-allocated temp objects (no per-frame garbage)
  private _tmpVec = new THREE.Vector3();
  private _tmpVec2 = new THREE.Vector3();
  private _tmpVec3 = new THREE.Vector3();
  private _tmpMat = new THREE.Matrix4();
  private _worldUp = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {}

  /** The consist is running the line (Game starts the finale freight then) */
  get running(): boolean { return this.stage === 'run'; }

  /** Where the inspection pass ends (m along the track) */
  private get runEnd(): number {
    const g = this.game;
    // (the job is signed off, so it may run on past the work limits: the line does)
    return g.track.sectionOffset + g.sectionCount * GAME_SECTION_LENGTH + 30;
  }

  /** Every section is done: celebrate the last one, then run the line for the cameras */
  startInspectionPass(): void {
    const g = this.game;
    g.inspectionPass = true;
    this.stage = 'celebrate';
    this.fading = false;
    this.tapped = false;
    this.finishedAt = performance.now();
    // Job's done — no more revenue trains (but remember how early you were:
    // it pays a bonus. It used to be read after this cancel, so it was always 0)
    this.trainSpare = g.deadline.secondsLeft ?? 0;
    g.deadline.cancel();
    // Stones up
    g.isGrinding = false;
    g.dayNight.grindBoost = 0;
    g.audio.stopGrinding();
    g.grinder.setGrinding(false);
    g.grindEffects.setState(g.track, g.grinderPosition, false, 0);
    // Hide the gameplay HUD for the cinematic (restored when a job starts / menu opens)
    g.hud.setCinematic(true);
  }

  /** Each frame of the end-of-job sequence, until the report */
  handleInspectionPass(dt: number): void {
    const g = this.game;
    if (!g.inspectionPass) return;
    if (this.stage === 'celebrate') this.celebrate(dt);
    else if (this.stage === 'run') this.run(dt);
    else this.vista(dt);
    if (this.stage !== 'celebrate' && !this.fading && this.skipPressed()) this.skip();
  }

  /** The last section's moment: the consist rolls to a stop in the player's own view */
  private celebrate(dt: number): void {
    const g = this.game;
    g.grinderSpeed *= Math.exp(-1.6 * dt);
    g.grinderPosition += g.grinderSpeed * dt; // (past the work limit is fine now: the line goes on)
    this.placeCars();
    g.camera.update(dt, g.track, g.grinderPosition, g.grinderSpeed);
    if (this.fading || performance.now() - this.finishedAt < CELEBRATE_MS) return;
    this.throughCurtain(() => {
      this.stage = 'run';
      g.grinderPosition = RUN_START;
      g.grinderSpeed = RUN_SPEED;
      this.placeCars();
      g.camera.beginInspection();
      g.floatingScore.clear(); // (the last section's banner had its moment)
      g.floatingScore.show('INSPECTION PASS', '#7dff8a');
      if (g.audioReady) g.audio.playSegmentComplete();
      this.showSkipHint(true);
    });
  }

  /** Run the line fast, braking near the end, with the camera flying alongside */
  private run(dt: number): void {
    const g = this.game;
    const end = this.runEnd;
    const left = Math.max(0, end - g.grinderPosition);
    g.grinderSpeed = Math.min(RUN_SPEED, Math.sqrt(RUN_END_SPEED ** 2 + 2 * RUN_BRAKE * left));
    g.grinderPosition = Math.min(end, g.grinderPosition + g.grinderSpeed * dt);
    this.placeCars();
    const progress = (g.grinderPosition - RUN_START) / Math.max(1, end - RUN_START);
    g.camera.updateInspection(dt, g.track, g.grinderPosition, progress, g.grinderSpeed);
    if (left < 0.05) {
      this.stage = 'vista';
      this.vistaTime = 0;
      document.body.classList.add('vista'); // (Marge's radio call shows in this shot)
      g.floatingScore.show('TRACK RESTORED', '#7dff8a', window.innerWidth / 2, window.innerHeight * 0.3);
      this.arrival();
    }
  }

  /** Last shot: crane up over the restored line, then the report */
  private vista(dt: number): void {
    const g = this.game;
    this.vistaTime += dt;
    // The consist rolls the last few metres to a stop
    if (g.grinderSpeed > 0) {
      g.grinderSpeed = Math.max(0, g.grinderSpeed - 3 * dt);
      g.grinderPosition += g.grinderSpeed * dt;
      this.placeCars();
    }
    const from = g.track.sectionOffset;
    g.camera.updateVista(g.track, from, g.grinderPosition, Math.min(1, this.vistaTime / (VISTA_SECONDS - 0.5)));
    // Push the fog back as the camera rises, so the whole line is visible
    g.dayNight.fogScale = 1 + Math.min(1, this.vistaTime / 3) * 1.8;
    g.engine.setViewDistance(FAR_VIEW); // (and see as far as that: the line, and the land beyond it)
    if (this.vistaTime > VISTA_PHOTO_AT && !this.captureRequested) {
      this.captureRequested = true;
      g.engine.captureFrame().then((b) => { this.resultFrame = b; });
    }
    if (this.vistaTime > VISTA_SECONDS) {
      this.vistaTime = -1;
      g.dayNight.fogScale = 1;
      g.inspectionPass = false;
      document.body.classList.remove('vista');
      this.showSkipHint(false);
      this.showCompletionReport();
    }
  }

  /** Dip to the curtain, change something behind it, and come back */
  private throughCurtain(change: () => void): void {
    const g = this.game;
    const track = g.track;
    this.fading = true;
    void fadeOut(220, true).then(() => {
      // (the player can't leave during this, but a test script might rebuild the world)
      if (g.track === track && g.inspectionPass) change();
      return fadeIn(420);
    }).then(() => { this.fading = false; });
  }

  // ---- Skipping it ----

  private skipPressed(): boolean {
    const input = this.game.input;
    const pressed = this.tapped || [' ', 'enter', 'escape'].some((k) => input.wasKeyPressed(k));
    this.tapped = false;
    return pressed;
  }
  /** The skip button was tapped or clicked */
  private tapped = false;

  /** Jump to the last moment of the closing shot (so the share card still gets its picture) */
  private skip(): void {
    const g = this.game;
    this.showSkipHint(false);
    this.throughCurtain(() => {
      this.stage = 'vista';
      g.floatingScore.clear();
      g.grinderPosition = this.runEnd;
      g.grinderSpeed = 0;
      this.placeCars();
      this.vistaTime = VISTA_PHOTO_AT;
    });
  }

  /** "SPACE skip" in the bottom right corner (also a button) */
  private showSkipHint(on: boolean): void {
    if (!this.skipHint) {
      if (!on) return;
      this.skipHint = document.createElement('button');
      this.skipHint.id = 'skip-hint';
      this.skipHint.className = 'ui-panel';
      this.skipHint.addEventListener('click', () => {
        this.tapped = true;
        this.skipHint!.blur(); // (or SPACE would press it again later)
      });
      document.body.appendChild(this.skipHint);
    }
    const device = this.game.input.lastDevice;
    if (on) this.skipHint.innerHTML = device === 'touch' ? 'SKIP ▸' : `${keyCap(keyFor(' ', device))}<span>skip</span>`;
    this.skipHint.classList.toggle('on', on);
  }

  /** Put every car on its wheels at grinderPosition */
  private placeCars(): void {
    const g = this.game;
    for (const car of g.grinder.cars) {
      const frontPt = g.track.getTrackPoint(g.grinderPosition + car.offset + car.halfLength);
      const rearPt = g.track.getTrackPoint(g.grinderPosition + car.offset - car.halfLength);
      car.group.position.lerpVectors(rearPt.position, frontPt.position, 0.5);
      const fwd = this._tmpVec.subVectors(frontPt.position, rearPt.position).normalize();
      const right = this._tmpVec2.crossVectors(this._worldUp, fwd).normalize();
      const up = this._tmpVec3.crossVectors(fwd, right).normalize();
      car.group.quaternion.setFromRotationMatrix(this._tmpMat.makeBasis(right, up, fwd));
    }
  }

  /**
   * The job's done: horn, the crowd cheers, Marge says so, and a glint runs
   * the whole length of the restored line while the camera cranes up.
   */
  private arrival(): void {
    const g = this.game;
    if (g.audioReady) {
      g.audio.playTrainHorn();
      setTimeout(() => g.audio.playCheer(), 500);
      g.audio.music?.setIntensity(4);
      setTimeout(() => g.audio.music?.sting(), 900);
    }
    g.radioDispatch.say('DISPATCH · MARGE', 'That\'s the whole line back to track speed. Lovely work, Grinder 42.');
    const track = g.track;
    const segs = track.leftSegments.length;
    for (let vi = 0; vi < segs; vi++) {
      if (track.getSectionIndex(vi * VISUAL_SEGMENT_LENGTH + 0.1) < 0) continue;
      setTimeout(() => {
        if (g.track !== track) return;
        track.leftSegments[vi].flashComplete();
        track.rightSegments[vi].flashComplete();
      }, 300 + vi * 28);
    }
  }

  /** Work out the pay and show the results screen */
  private showCompletionReport(): void {
    const g = this.game;
    const s = g.session;
    g.floatingScore.clear();
    const postJobReport = s.labelDefects(g.inspectionReport.computeJobReport(g.track, g.targetProfile));
    const elapsed = g.playTime; // excludes time spent paused
    const completedCount = s.completedCount;

    const rqiAfter = postJobReport.overallRQI;
    // RQI-based stars, minus one per delayed revenue train (never below 1)
    const stars = jobStars(rqiAfter, g.deadline.missedWindows);

    // Previous best (for the comparison line), then save this run
    const prev = g.currentJob ? loadRecords()[g.currentJob.id] : undefined;
    const { newBest } = g.currentJob
      ? recordResult(g.currentJob.id, { stars, rqi: rqiAfter, time: elapsed })
      : { newBest: false };

    // Career: get paid for the contract (more stars = more pay)
    const practice = g.currentJob?.id === 'practice';
    // Grind plan: stayed within the passes you planned?
    if (s.plannedPasses > 0 && !practice) {
      const actual = s.segmentPasses.reduce((a, b) => a + (b || 0), 0) + g.sectionCount;
      const estimate = s.sectionPar.reduce((a, b) => a + b, 0);
      const pb = planBonus(s.plannedPasses, actual, estimate, g.sectionCount);
      s.jobBonus += pb;
      setTimeout(() => g.toast.show('📋', pb > 0 ? `PLAN MET  +$${pb}` : 'PLAN MISSED',
        `${actual} passes against a plan of ${s.plannedPasses}`), 600);
    }
    // Long haul: record this shift; the last one pays the big bonus
    if (g.currentJob?.id.startsWith('haul-')) {
      const h = loadLongHaul();
      h.stars.push(jobStars(s.labelDefects(g.inspectionReport.computeJobReport(g.track, g.targetProfile)).overallRQI, g.deadline.missedWindows));
      h.shift++;
      if (h.shift >= LONG_HAUL_SHIFTS) {
        const b = longHaulBonus(h.stars);
        s.jobBonus += b;
        setTimeout(() => g.toast.show('🚂', `LONG HAUL COMPLETE  +$${b}`, h.stars.map((st) => '★'.repeat(st)).join(' · ')), 900);
        saveLongHaul({ seed: Math.floor(Math.random() * 1e9), shift: 0, stars: [] });
      } else {
        saveLongHaul(h);
        setTimeout(() => g.toast.show('🚂', `SHIFT ${h.shift}/${LONG_HAUL_SHIFTS} DONE`, 'The next shift is waiting on the contract screen'), 900);
      }
    }
    // Finished with the revenue train still out: the main line is clear early
    if (this.trainSpare > 0 && !practice) s.jobBonus += Math.round(this.trainSpare * EVENT_PAY.earlyClearPerSecond);
    // Risk modifiers and rank raise the contract pay
    const contractPay = g.currentJob && !practice
      ? Math.round(jobPay(g.currentJob.basePay, stars) * modifierPay(s.mods) * s.perks.pay) : 0;
    // The customer pays extra if the job gave them what they wanted
    if (!practice) {
      const met = customerMet(s.customer, {
        rqi: rqiAfter, medal: timeMedal(elapsed, g.sectionCount),
        avgPressure: s.grindSeconds > 0 ? s.pressureSum / s.grindSeconds : 0, overgrinds: s.overgrindCount,
      });
      const c = CUSTOMERS[s.customer];
      if (met) {
        const extra = Math.round(contractPay * c.bonus);
        s.jobBonus += extra;
        setTimeout(() => g.toast.show('🤝', `${c.name.toUpperCase()}: HAPPY  +$${extra}`, `They wanted ${c.wants}`), 1200);
      } else {
        setTimeout(() => g.toast.show('🤝', `${c.name.toUpperCase()}: NOT QUITE`, `They wanted ${c.wants}`), 1200);
      }
    }
    // The three optional goals shown on the pre-job report (game/goals.ts): each one met pays its bonus
    const goals = scoreGoals(g.jobGoals, {
      overgrinds: s.overgrindCount, perfects: s.perfectCount, elapsed, missedWindows: g.deadline.missedWindows,
      bestCombo: s.combo.best, rqi: rqiAfter,
    });
    if (!practice) s.jobBonus += goals.bonus;
    // The Grand Contract (the ending, game/grand.ts): next shift, or the finish + credits
    let rollCredits = false;
    if (g.currentJob && isGrandJob(g.currentJob.id)) {
      const r = recordGrandShift(loadGrand(), stars);
      saveGrand(r.state);
      s.jobBonus += r.bonus;
      rollCredits = r.finished;
      setTimeout(() => g.toast.show('🏁', r.finished ? `GRAND CONTRACT COMPLETE  +$${r.bonus}` : `GRAND CONTRACT: SHIFT ${r.state.shift}/${GRAND_SHIFTS.length} DONE`,
        r.finished ? 'Kansas to the Pacific. Stay for the credits.' : 'The next shift is waiting on the Contracts tab'), 900);
    }
    const pay = practice ? 0 : Math.max(0, contractPay + s.jobBonus);
    const grade: Grade = jobGrade(stars, s.perfectCount, s.combo.best, g.sectionCount);
    if (!practice) this.afterJobProgress(stars, grade, rqiAfter, elapsed, pay);
    const jobId = g.currentJob?.id ?? '';
    const rank = jobId && !practice ? boardRank(jobId, pay) : -1;
    const career = loadCareer();
    career.money += pay;
    saveCareer(career);

    // Why stars were lost, and one tip for next time (starReasons.ts)
    const starReasons = explainStars({
      stars, rqiAfter, missedAt: g.hud.missedAt,
      sections: postJobReport.sections.map((sec) => ({ index: sec.index, rqi: sec.rqi })),
      overground: s.segmentDamage,
      keys: { hold: keyFor('t'), pressureDown: `${keyFor('a')} / ${keyFor('j')}` },
      canHold: s.features.wearAndHold,
    });

    g.inspectionReport.showCompletionReport({
      ...postJobReport,
      sectionsCompleted: completedCount,
      trackRestoredFt: s.trackRestoredFt,
      elapsedTime: elapsed,
      metalRemoved: s.totalMetalRemoved,
      stars,
      rqiBefore: g.preJobRQI,
      rqiAfter,
      missedWindows: g.deadline.missedWindows,
      newBest,
      pay,
      contractPay,
      bonusPay: s.jobBonus,
      perfects: s.perfectCount,
      bestCombo: s.combo.best,
      grade,
      prevBest: prev ? { stars: prev.bestStars, rqi: prev.bestRQI, time: prev.bestTime } : undefined,
      nextJobName: this.suggestNextJob()?.name,
      profiles: s.profilesBefore.map((before, i) => ({
        before, after: g.track.getProfile(s.middleSegmentOf(i), 'left').points.map((p) => ({ x: p.x, y: p.y })),
      })),
      target: g.targetProfile.points.map((p) => ({ x: p.x, y: p.y })),
      nextGoal: currentGoal(),
      starReasons,
      extraHTML: goalsResultHTML(goals.results),
      onShare: async () => {
        const blob = await makeShareCard({
          route: g.currentJob?.name ?? 'Rail grinding', grade, gradeColor: GRADE_COLORS[grade], stars,
          pay: formatMoney(pay), time: formatTime(elapsed), rqi: rqiAfter.toFixed(0),
          crew: selectedLivery().id === 'custom'
            ? `GRINDER ${loadCustomPaint().number}${loadCustomPaint().crew ? ' · ' + loadCustomPaint().crew.toUpperCase() : ''}` : 'GRINDER 42',
          code: g.currentJob?.code,
        }, this.resultFrame);
        return blob ? shareBlob(blob) : 'downloaded';
      },
      // "Watch best run" (#49): replay the stored ghost with the director camera
      onWatchGhost: jobId && loadGhost(jobId) ? () => g.ghostReplay.watchFromResults() : undefined,
      boardRank: rank,
      onInitials: rank >= 0 ? (initials) => addBoardEntry(jobId, {
        initials, score: pay, grade, stars, time: elapsed, date: todayKey(),
      }) : undefined,
    }).then((action) => {
      // The Grand Contract's last shift: roll the credits first (ui/Credits.ts)
      if (rollCredits) {
        void openCredits({ ending: true, audio: g.audioReady ? g.audio : null }).then(() => g.startJobSelect());
        return;
      }
      if (action === 'replay' && g.currentJob) g.loadJob(g.currentJob); // (with a fade)
      else g.startJobSelect(); // next contract
    });
  }

  /**
   * Career bookkeeping after a job: stats, daily streak, route condition, best
   * grade & medal, the ghost of a new best run, achievements and new paint
   * schemes (announced with toasts).
   */
  private afterJobProgress(stars: number, grade: Grade, rqiAfter: number, elapsed: number, pay: number): void {
    const g = this.game;
    const ses = g.session;
    const job = g.currentJob;
    if (!job) return;
    const isDaily = job.id.startsWith('daily-');
    const isRandom = job.id.startsWith('random-');
    const liveriesBefore = new Set(LIVERIES.filter((l) => l.unlocked(liveryProgress())).map((l) => l.id));

    const s = loadStats();
    s.jobs++;
    s.sections += ses.completedCount;
    s.perfects += ses.perfectCount;
    s.metalMm += ses.totalMetalRemoved;
    s.feetRestored += ses.trackRestoredFt;
    s.bestCombo = Math.max(s.bestCombo, ses.combo.best);
    s.overgrinds += ses.overgrindCount;
    s.totalEarned += pay;
    if (grade === 'S') s.sGrades++;
    const night = g.dayNight.darkness > 0.6;
    const snow = g.weather.snowCover > 0.5 || g.weather.isSnowing;
    if (night) s.nightJobs++;
    if (snow) s.snowJobs++;
    if (isRandom) s.randoms++;
    if (isDaily) {
      const today = todayKey();
      s.dailyStreak = nextDailyStreak(s, today);
      if (s.lastDaily !== today) s.dailies++;
      s.lastDaily = today;
    }
    saveStats(s);

    if (!isDaily && !isRandom) updateRouteConditions(job.id, rqiAfter);
    recordGradeAndMedal(job.id, grade, timeMedal(elapsed, g.sectionCount));

    // New best time on this contract: keep this run as the ghost to race
    const prevGhost = loadGhost(job.id);
    // (with when the stones were down, for "Watch best run")
    if (!prevGhost || ses.ghostSamples.length < prevGhost.length) saveGhost(job.id, ses.ghostSamples, g.ghostReplay.recordedGrinding);

    const fresh = checkAchievements({
      jobId: job.id, stars, grade, sections: g.sectionCount, perfects: ses.perfectCount,
      bestCombo: ses.combo.best, overgrinds: ses.overgrindCount, missedWindows: g.deadline.missedWindows,
      night, snow, deadlineSpare: this.trainSpare, daily: isDaily, random: isRandom,
    }, s);
    fresh.forEach((a, i) => setTimeout(() => g.toast.show('🏆', 'ACHIEVEMENT: ' + a.name, a.description), 900 + i * 700));
    let delay = 900 + fresh.length * 700;
    const later = (icon: string, title: string, text: string) => { setTimeout(() => g.toast.show(icon, title, text), delay); delay += 700; };
    const builtIn = JOBS.some((j) => j.id === job.id);
    if (builtIn) {
      // Route mastery: every finish adds its stars to this route's level
      const m = addMastery(job.id, stars);
      if (m.after > m.before) later('▲', `ROUTE MASTERY ${m.after}`, `${job.name.split(' — ')[0]}: ${MASTERY_UNLOCKS[m.after - 1]} unlocked`);
      // Mastery badges: each one is a career star
      for (const b of awardBadges(job.id, {
        stars, night, usedFastTravel: ses.usedFastTravel,
        gold: timeMedal(elapsed, g.sectionCount) === 'gold',
      })) later('★', `BADGE: ${BADGES[b].name.toUpperCase()} (+1 CAREER STAR)`, job.name.split(' — ')[0]);
      // Weekly ladder: beat your own best pay on this week's routes
      const unlocked = JOBS.filter((j) => isUnlocked(j.starsToUnlock, totalBestStars(loadRecords()))).map((j) => j.id);
      const ladder = loadLadder(weekKey(), unlocked);
      const prevTop = loadBoard(job.id)[0]?.score ?? 0;
      if (ladder.routes.includes(job.id) && !ladder.done.includes(job.id) && pay > prevTop) {
        ladder.done.push(job.id);
        saveLadder(ladder);
        const c = loadCareer();
        const all = ladder.done.length >= ladder.routes.length;
        c.money += LADDER_RUNG_PAY + (all ? LADDER_TOP_PAY : 0);
        saveCareer(c);
        if (all) { ses.savers = earnSaver({ ...ses.savers, progress: 99 }); saveJSON('savers-v1', ses.savers); }
        later('▲', all ? 'WEEKLY LADDER COMPLETE!' : `LADDER RUNG ${ladder.done.length}/3`,
          `+$${LADDER_RUNG_PAY + (all ? LADDER_TOP_PAY : 0)}${all ? ' and a streak saver' : ' — beat your best'}`);
      }
    }
    // Seasonal event route: 3★ earns the event paint and museum find
    if (job.id.startsWith('event-') && stars >= 3) {
      const ev = currentEvent();
      if (grantEventRewards(ev)) later('🎨', `EVENT PAINT: ${ev.livery.name.toUpperCase()}`, `And a museum find: ${ev.find.name}`);
    }
    const hired = Object.entries(ses.crew).filter(([, on]) => on).map(([id]) => id);
    if (hired.length) addCrewJob(hired);
    session.jobs++;
    session.earned += pay;
    session.achievements += fresh.length;
    const liveriesNow = LIVERIES.filter((l) => l.unlocked(liveryProgress()) && !liveriesBefore.has(l.id));
    liveriesNow.forEach((l, i) => setTimeout(() => g.toast.show('🎨', 'NEW PAINT: ' + l.name, 'Choose it on the Career page'),
      900 + (fresh.length + i) * 700));
    void unlockedAchievements;
  }

  /** The contract to suggest next: the next one in the list after this one */
  private suggestNextJob(): JobDefinition | undefined {
    const i = JOBS.findIndex((j) => j.id === this.game.currentJob?.id);
    return i >= 0 ? JOBS[(i + 1) % JOBS.length] : undefined;
  }
}
