/**
 * InspectionReport - Pre-job and post-job report screens.
 *
 * Pre-job: Shows the VISTA inspection results — defect locations,
 * severity breakdown, RQI (Rail Quality Index), and required work.
 * Displayed before grinding begins so the operator knows what to expect.
 *
 * Post-job: Shows work performed — segments completed, accuracy per
 * segment, final RQI, track restored, time, metal removed, and a grade.
 *
 * RQI = Rail Quality Index (0-100). Computed from average profile
 * deviation across all sections. 100 = perfect profile match.
 */

import { STONE_GRADES, type StoneGrade } from '../game/depth';
import { uiSound } from '../audio/uiSound';
import { jargonize } from './glossary';

/** What the player chose before a job */
export interface JobPlan { stone: StoneGrade; plan: number }
/** Extra lines for the pre-job report */
export interface PlanOptions { estimate: number; profileName: string; profileTip: string; notes: string[] }

import type { TargetProfile, ProfileDeviation } from '../types/rail';
import type { RailTrack } from '../rail/RailTrack';

export interface SectionReport {
  index: number;
  defectType: string;
  severity: string;
  severityValue: number;
  deviation: ProfileDeviation;
  rqi: number;
  rqiLeft: number;
  rqiRight: number;
}

export interface JobReport {
  sections: SectionReport[];
  overallRQI: number;
  totalSections: number;
  criticalCount: number;
  moderateCount: number;
  lightCount: number;
  trackLengthFt: number;
}

export interface CompletionReport extends JobReport {
  sectionsCompleted: number;
  trackRestoredFt: number; // repurposed as track restored (ft)
  elapsedTime: number;    // seconds
  metalRemoved: number;   // mm
  stars: number;          // 1-5
  rqiBefore: number;
  rqiAfter: number;
  missedWindows: number;  // revenue trains that arrived with no sections cleared
  newBest: boolean;       // beat the saved personal best for this job
  pay: number;            // contract pay earned (career mode)
  contractPay?: number;   // the contract part of `pay`
  bonusPay?: number;      // perfect-pass / combo bonuses part of `pay`
  perfects?: number;      // sections finished with a perfect pass
  bestCombo?: number;     // longest 3-star streak
  grade?: string;         // S / A / B / C / D
  /** Personal best before this run (for the comparison line), if any */
  prevBest?: { stars: number; rqi: number; time: number };
  /** Name of the contract suggested next (shown on the NEXT button) */
  nextJobName?: string;
  /** Place this run takes on the contract's leaderboard (0 = top), or -1 */
  boardRank?: number;
  /** Called with the initials typed for the leaderboard */
  onInitials?: (initials: string) => void;
  /** One left-rail profile per section, before and after (for the scrubber) */
  profiles?: { before: { x: number; y: number }[]; after: { x: number; y: number }[] }[];
  /** The target profile, drawn behind the scrubber */
  target?: { x: number; y: number }[];
  /** The closest unlock, shown under the buttons */
  nextGoal?: string;
  /** Make and share the result card; resolves with what happened */
  onShare?: () => Promise<string>;
  /** "Watch best run" (#49): plays the stored best run; resolves when the player exits it */
  onWatchGhost?: () => Promise<void>;
  /** Extra panel under the pay (goal progress, unlocks): trusted HTML */
  extraHTML?: string;
  /** Why stars were lost, and one tip for next time (session/starReasons.ts) */
  starReasons?: { lines: string[]; tip: string };
}

/** What the player chose on the results screen */
export type ReportAction = 'next' | 'replay';

const DEFECT_NAMES = [
  'Gauge Corner Wear',
  'Running Surface Fatigue',
  'Corrugation',
  'Field Side Wear',
];

/** Status colours: good / so-so / bad (the same ones as everywhere else) */
const GOOD = '#6ee07a', FAIR = '#ffb938', BAD = '#ff6a5c';
const SEVERITY: Record<string, string> = { CRITICAL: BAD, MODERATE: FAIR, LIGHT: '#d8cc68', GOOD };
/** Rail quality (0-100) as a number with a little bar */
const rqiHTML = (value: number, good = 70, fair = 40): string =>
  `<span class="rqi" style="--c: ${value > good ? GOOD : value > fair ? FAIR : BAD}; --v: ${value.toFixed(0)}%;">${value.toFixed(0)}</span>`;
/** One figure with its name above it */
const stat = (name: string, value: string, color = '#fff'): string =>
  `<div class="stat"><span>${name}</span><b style="color: ${color};">${value}</b></div>`;

export class InspectionReport {
  private overlay: HTMLElement;

  constructor() {
    this.overlay = document.createElement('div');
    this.overlay.id = 'report-overlay';
    // (its look is in index.html, under "Before / after job reports")
    document.body.appendChild(this.overlay);
  }

  /** Compute section reports from track data — analyzes BOTH rails */
  computeJobReport(track: RailTrack, target: TargetProfile): JobReport {
    const sections: SectionReport[] = [];
    let totalRQI = 0;
    let critical = 0, moderate = 0, light = 0;

    for (let sec = 0; sec < track.sectionCount; sec++) {
      const visSegs = track.getSegmentsForSection(sec);
      if (visSegs.length === 0) continue;

      // Analyze both rails independently
      let totalDevLeft = 0, totalDevRight = 0;
      let devCount = 0;
      let worstDev: ProfileDeviation | null = null;

      for (const vi of visSegs) {
        for (const rail of ['left', 'right'] as const) {
          const profile = track.getProfile(vi, rail);
          const dev = profile.compare(target);
          if (rail === 'left') totalDevLeft += dev.averageDeviation;
          else totalDevRight += dev.averageDeviation;
          if (!worstDev || dev.averageDeviation > worstDev.averageDeviation) {
            worstDev = dev;
          }
        }
        devCount++;
      }

      const avgDevLeft = devCount > 0 ? totalDevLeft / devCount : 0;
      const avgDevRight = devCount > 0 ? totalDevRight / devCount : 0;
      const avgDev = Math.max(avgDevLeft, avgDevRight); // worst of the two rails
      const rqiLeft = Math.max(0, Math.min(100, 100 - avgDevLeft * 500));
      const rqiRight = Math.max(0, Math.min(100, 100 - avgDevRight * 500));
      const rqi = Math.min(rqiLeft, rqiRight); // section RQI = worst rail

      const pattern = sec % 4;
      const defectType = DEFECT_NAMES[pattern];
      const severityValue = avgDev;

      let severity: string;
      if (avgDev > 0.15) { severity = 'CRITICAL'; critical++; }
      else if (avgDev > 0.08) { severity = 'MODERATE'; moderate++; }
      else if (avgDev > 0.02) { severity = 'LIGHT'; light++; }
      else { severity = 'GOOD'; }

      totalRQI += rqi;

      sections.push({
        index: sec,
        defectType,
        severity,
        severityValue,
        deviation: worstDev!,
        rqi,
        rqiLeft,
        rqiRight,
      });
    }

    return {
      sections,
      overallRQI: totalRQI / Math.max(1, sections.length),
      totalSections: track.sectionCount,
      criticalCount: critical,
      moderateCount: moderate,
      lightCount: light,
      trackLengthFt: Math.round(track.totalLength * 3.281),
    };
  }

  /**
   * Show the pre-job inspection report, with the stone-grade choice and the
   * grind plan. Resolves with the player's choices when they click START.
   */
  showPreJobReport(report: JobReport, opts: PlanOptions = { estimate: 0, profileName: '', profileTip: '', notes: [] }): Promise<JobPlan> {
    return new Promise((resolve) => {
      let stone: StoneGrade = 'standard';
      let plan = opts.estimate;
      const rqiColor = report.overallRQI > 70 ? GOOD : report.overallRQI > 40 ? FAIR : BAD;

      const sectionRows = report.sections.map((sec) => `
          <tr>
            <td>${sec.index + 1}</td>
            <td style="color: #fff; font-weight: 600;">${sec.defectType}</td>
            <td><span class="sev" style="--c: ${SEVERITY[sec.severity]};">${sec.severity}</span></td>
            <td>${rqiHTML(sec.rqiLeft)}</td>
            <td>${rqiHTML(sec.rqiRight)}</td>
            <td>${sec.deviation.averageDeviation.toFixed(3)} mm</td>
          </tr>`).join('');

      this.overlay.innerHTML = jargonize(`
        <div class="report">
          <div class="kicker">VISTA INSPECTION SYSTEM</div>
          <h2>Pre-grind report</h2>
          <div class="report-cols">
            <div>
              <h4>SECTION BY SECTION</h4>
              <table>
                <thead><tr><th>Sec</th><th>Damage</th><th>Severity</th><th>RQI left</th><th>RQI right</th><th>Deviation</th></tr></thead>
                <tbody>${sectionRows}</tbody>
              </table>
            </div>
            <div>
              <div class="stats">
                ${stat('Rail Quality Index', `${report.overallRQI.toFixed(0)} <small>/ 100</small>`, rqiColor)}
                ${stat('Track length', `${report.trackLengthFt} <small>ft</small>`)}
                ${stat('Sections', String(report.totalSections))}
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 18px;">
                <span class="sev" style="--c: ${BAD};">${report.criticalCount} critical</span>
                <span class="sev" style="--c: ${FAIR};">${report.moderateCount} moderate</span>
                <span class="sev" style="--c: ${SEVERITY.LIGHT};">${report.lightCount} light</span>
              </div>
              <div class="report-note">OBJECTIVE: Grind all sections to RQI > 80</div>
              ${opts.profileName ? `<div class="report-note" style="color: #9cd4ff;">TARGET PROFILE: ${opts.profileName.toUpperCase()} — ${opts.profileTip}</div>` : ''}
              ${opts.notes.map((n) => `<div class="report-note" style="color: #ffd482;">${n}</div>`).join('')}
              <div style="display: flex; flex-wrap: wrap; gap: 18px 26px; margin: 18px 0 20px;">
                <div>
                  <h4>STONE GRADE</h4>
                  <div id="stone-grades" style="display: flex; gap: 6px;">
                    ${(['coarse', 'standard', 'fine'] as StoneGrade[]).map((g) => `<button data-grade="${g}" title="${STONE_GRADES[g].desc}"
                      class="btn${g === 'standard' ? ' on' : ''}">${STONE_GRADES[g].name.toUpperCase()}</button>`).join('')}
                  </div>
                  <div id="stone-desc" style="margin-top: 7px; font-size: 12px; color: #9aa2c0;">${STONE_GRADES.standard.desc}</div>
                </div>
                ${opts.estimate > 0 ? `<div style="flex: 1 1 150px;">
                  <h4>GRIND PLAN</h4>
                  <div style="display: flex; gap: 8px; align-items: center;">
                    <button data-plan="-1" class="btn" aria-label="Fewer passes">−</button>
                    <span id="plan-value" style="font-size: 20px; font-weight: 800; color: #fff; min-width: 34px; text-align: center;">${plan}</span>
                    <button data-plan="1" class="btn" aria-label="More passes">+</button>
                  </div>
                  <div style="margin-top: 7px; font-size: 12px; color: #9aa2c0;">Passes for the whole job (estimate ${opts.estimate}). Stay within it for a bonus — tighter plans pay more.</div>
                </div>` : ''}
              </div>
              <button id="report-start-btn" class="btn btn-primary" style="width: 100%;">BEGIN GRINDING</button>
            </div>
          </div>
        </div>
      `);

      this.overlay.style.display = 'flex';
      this.overlay.scrollTop = 0;
      this.addButtonSounds();

      this.overlay.querySelectorAll<HTMLButtonElement>('[data-grade]').forEach((b) => b.addEventListener('click', () => {
        stone = b.dataset.grade as StoneGrade;
        this.overlay.querySelectorAll<HTMLButtonElement>('[data-grade]').forEach((o) => {
          o.classList.toggle('on', o === b);
        });
        document.getElementById('stone-desc')!.textContent = STONE_GRADES[stone].desc;
      }));
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-plan]').forEach((b) => b.addEventListener('click', () => {
        plan = Math.max(Math.ceil(opts.estimate * 0.5), Math.min(opts.estimate * 2, plan + Number(b.dataset.plan)));
        document.getElementById('plan-value')!.textContent = String(plan);
      }));
      document.getElementById('report-start-btn')!.addEventListener('click', () => {
        this.overlay.style.display = 'none';
        resolve({ stone, plan: opts.estimate > 0 ? plan : 0 });
      }, { once: true });
    });
  }

  /**
   * Before/after scrubber: drag from the damaged profile to the finished one
   * (the curve is blended between the two), against the green target.
   */
  private bindScrubber(report: CompletionReport): void {
    const canvas = document.getElementById('scrub-canvas') as HTMLCanvasElement | null;
    const sel = document.getElementById('scrub-section') as HTMLSelectElement | null;
    const range = document.getElementById('scrub-t') as HTMLInputElement | null;
    if (!canvas || !sel || !range || !report.profiles) return;
    const ctx = canvas.getContext('2d')!;
    const draw = () => {
      const p = report.profiles![Number(sel.value)];
      const t = Number(range.value) / 100;
      const W = canvas.width, H = canvas.height;
      ctx.fillStyle = '#0c1024';
      ctx.fillRect(0, 0, W, H);
      const all = [...p.before, ...p.after, ...(report.target ?? [])];
      const minX = Math.min(...all.map((q) => q.x)), maxX = Math.max(...all.map((q) => q.x));
      // Only the top of the rail head matters: zoom on the y range near the crown
      const ys = all.filter((q) => Math.abs(q.x) < 32).map((q) => q.y);
      const minY = Math.min(...ys) - 0.1, maxY = Math.min(Math.max(...ys), minY + 3) + 0.1;
      const sx = (x: number) => ((x - minX) / (maxX - minX)) * (W - 20) + 10;
      const sy = (y: number) => ((y - minY) / (maxY - minY)) * (H - 20) + 10;
      const line = (pts: { x: number; y: number }[], color: string, w: number) => {
        ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath();
        pts.forEach((q, i) => (i ? ctx.lineTo(sx(q.x), sy(q.y)) : ctx.moveTo(sx(q.x), sy(q.y))));
        ctx.stroke();
      };
      if (report.target) line(report.target, 'rgba(68,255,68,0.6)', 1);
      line(p.before, 'rgba(255,80,60,0.35)', 1);
      line(p.before.map((q, i) => ({ x: q.x, y: q.y + ((p.after[i]?.y ?? q.y) - q.y) * t })), '#ffcc55', 2);
    };
    sel.addEventListener('change', draw);
    range.addEventListener('input', draw);
    draw();
  }

  /** Show the post-job completion report */
  showCompletionReport(report: CompletionReport): Promise<ReportAction> {
    return new Promise((resolve) => {
      const minutes = Math.floor(report.elapsedTime / 60);
      const seconds = Math.floor(report.elapsedTime % 60);

      const rqiImprovement = report.rqiAfter - report.rqiBefore;
      const tone = (rqi: number) => (rqi > 70 ? GOOD : rqi > 40 ? FAIR : BAD);

      const starStr = '\u2605'.repeat(report.stars) + '\u2606'.repeat(5 - report.stars);

      // Grade: the skill grade (game/scoring.ts) if we have one, else from RQI
      const grade = report.grade ?? (report.rqiAfter >= 95 ? 'A+' :
                    report.rqiAfter >= 90 ? 'A' :
                    report.rqiAfter >= 80 ? 'B' :
                    report.rqiAfter >= 70 ? 'C' :
                    report.rqiAfter >= 60 ? 'D' : 'F');
      const gradeColor = grade === 'S' ? '#ffd84a' : grade.startsWith('A') ? GOOD :
                         grade === 'B' ? '#b4d858' :
                         grade === 'C' ? FAIR : BAD;

      const sectionRows = report.sections.map((sec) => `
          <tr>
            <td>${sec.index + 1}</td>
            <td style="color: #fff; font-weight: 600;">${sec.defectType}</td>
            <td>${rqiHTML(sec.rqiLeft, 80, 60)}</td>
            <td>${rqiHTML(sec.rqiRight, 80, 60)}</td>
            <td>${sec.deviation.averageDeviation.toFixed(3)} mm</td>
          </tr>`).join('');

      // jargonize: RQI and other railroad words get a hover definition (glossary.ts)
      this.overlay.innerHTML = jargonize(`
        <div class="report narrow">
          <div class="kicker">GRINDING OPERATION COMPLETE</div>
          <h2>Post-grind report</h2>
          <div style="display: flex; align-items: center; gap: 22px; margin: 16px 0 18px;">
            <div id="report-grade" style="flex: none; width: 96px; height: 96px; display: flex; align-items: center; justify-content: center;
              font-size: 58px; font-weight: 800; line-height: 1; color: ${gradeColor}; border: 5px solid ${gradeColor}; border-radius: 50%;
              background: ${gradeColor}1c; opacity: 0;">${grade}</div>
            <div>
              <div id="report-stars" style="font-size: 38px; line-height: 1.1; color: #ffd22e; letter-spacing: 3px;">${[...starStr].map((c) => `<span style="opacity:0; display: inline-block;">${c}</span>`).join('')}</div>
              ${report.newBest ? `<div style="font-size: 13px; font-weight: 700; color: ${GOOD}; margin-top: 4px;">&#9733; New personal best</div>` : ''}
              ${report.prevBest && !report.newBest ? `<div style="font-size: 13px; color: #9aa2c0; margin-top: 4px;">Best: ${'&#9733;'.repeat(report.prevBest.stars)} · RQI ${report.prevBest.rqi.toFixed(0)}</div>` : ''}
              ${report.perfects !== undefined ? `<div style="font-size: 13px; color: #c8cde0; margin-top: 4px;">
                <b style="color:#ffd84a;">${report.perfects}</b> perfect pass${report.perfects === 1 ? '' : 'es'}
                · best combo <b style="color:#ffd84a;">${report.bestCombo ?? 0}</b></div>` : ''}
            </div>
          </div>
          ${report.starReasons ? `<div id="report-reasons" class="report-reasons">
            ${report.starReasons.lines.map((l) => `<div class="reason-line">${l}</div>`).join('')}
            <div class="reason-tip"><b>Next time:</b> ${report.starReasons.tip}</div>
          </div>` : ''}
          <div class="report-pair"><div class="pay">
            <span>Contract</span><span data-count="${report.contractPay ?? report.pay}" style="color: #fff; text-align: right;">$0</span>
            <span>Bonuses</span><span data-count="${report.bonusPay ?? 0}" style="color: #ffd84a; text-align: right;">$0</span>
            <div class="line"></div>
            <b style="color: #fff; align-self: center;">Total</b><span class="total" data-count="${report.pay}">$0</span>
          </div>
          ${report.extraHTML ?? ''}</div>
          ${report.boardRank !== undefined && report.boardRank >= 0 ? `
            <div style="margin-top: 14px; font-size: 13px; font-weight: 600; color: #ffd84a;">#${report.boardRank + 1} on this route's leaderboard. Your initials:
              <input id="report-initials" maxlength="3" value="${(localStorage.getItem('last-initials') || 'AAA').replace(/[^A-Z]/gi, '').slice(0, 3)}"
                style="width: 64px; text-transform: uppercase; font: 800 15px var(--ui-font); letter-spacing: 2px; background: rgba(8,11,28,0.7);
                color: #ffd84a; border: 1px solid #ffd84a; border-radius: 6px; padding: 5px; text-align: center; margin-left: 6px;"></div>` : ''}
          <div style="display: flex; flex-wrap: wrap; gap: 10px; margin-top: 20px;">
            <button id="report-done-btn" class="btn btn-primary" style="flex: 1 1 260px;">${report.nextJobName ? 'NEXT: ' + report.nextJobName.split(' — ')[0].toUpperCase().slice(0, 26) : 'NEXT CONTRACT'} ▶</button>
            <button id="report-replay-btn" class="btn">REPLAY</button>
          </div>
          <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 14px;">
            <button id="report-details-btn" class="btn">DETAILS ▾</button>
            ${report.onShare ? '<button id="report-share-btn" class="btn">📋 SHARE CARD</button>' : ''}
            ${report.onWatchGhost ? '<button id="report-ghost-btn" class="btn">▶ WATCH BEST RUN</button>' : ''}
            <span style="margin-left: auto; font-size: 12px; color: #8088a8;">Enter = next · R = replay</span>
          </div>
          ${report.nextGoal ? `<div style="color: #ffcc77; font-size: 13px; margin-top: 14px;">Next goal: ${report.nextGoal}</div>` : ''}

          <div id="report-details" style="display: none; margin-top: 20px; border-top: 1px solid rgba(255,255,255,0.12); padding-top: 18px;">
            <div class="stats">
              ${stat('RQI before', report.rqiBefore.toFixed(0), tone(report.rqiBefore))}
              ${stat('RQI after', report.rqiAfter.toFixed(0), tone(report.rqiAfter))}
              ${stat('Improvement', `${rqiImprovement >= 0.5 ? '+' : ''}${rqiImprovement.toFixed(0)}`, rqiImprovement > 0 ? GOOD : BAD)}
              ${stat('Sections', `${report.sectionsCompleted} <small>/ ${report.totalSections}</small>`)}
              ${stat('Track restored', `${report.trackRestoredFt} <small>ft</small>`)}
              ${stat('Time', `${minutes}:${seconds.toString().padStart(2, '0')}`)}
              ${stat('Metal removed', `${report.metalRemoved.toFixed(2)} <small>mm</small>`)}
              ${stat('Trains delayed', `${report.missedWindows}${report.missedWindows > 0 ? ` <small>(-${report.missedWindows}&#9733;)</small>` : ''}`, report.missedWindows > 0 ? BAD : GOOD)}
            </div>
            <h4 style="margin-top: 20px;">SECTION BY SECTION</h4>
            <table>
              <thead><tr><th>Sec</th><th>Damage</th><th>RQI left</th><th>RQI right</th><th>Deviation</th></tr></thead>
              <tbody>${sectionRows}</tbody>
            </table>

            ${report.profiles && report.profiles.length ? `
            <h4 style="margin-top: 20px;">BEFORE AND AFTER, LEFT RAIL</h4>
            <canvas id="scrub-canvas" width="600" height="190" style="display: block; width: 100%; background: #0c1024; border-radius: 10px;"></canvas>
            <div style="display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 10px;">
              Section <select id="scrub-section" style="font: 700 13px var(--ui-font); background: #0c1024; color: #ffcc55; border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; padding: 4px;">
                ${report.profiles.map((_, i) => `<option value="${i}">${i + 1}</option>`).join('')}</select>
              <span style="margin-left: auto;">Before</span> <input id="scrub-t" type="range" min="0" max="100" value="100" style="width: 200px; accent-color: #ffb21e;"> After
            </div>` : ''}
          </div>
        </div>
      `);

      this.overlay.style.display = 'flex';
      document.body.classList.add('results-open'); // (moves the toasts out of the way on phones)
      this.overlay.scrollTop = 0; // (it remembers how far the briefing was scrolled)
      this.animateResults();
      this.addButtonSounds();

      const details = document.getElementById('report-details')!;
      const detailsBtn = document.getElementById('report-details-btn')!;
      detailsBtn.addEventListener('click', () => {
        const open = details.style.display === 'none';
        details.style.display = open ? 'block' : 'none';
        detailsBtn.textContent = open ? 'DETAILS ▴' : 'DETAILS ▾';
        if (open && report.profiles && report.profiles.length) this.bindScrubber(report);
      });
      // Keyboard: ENTER = next, R = replay (not while typing initials)
      const onKey = (e: KeyboardEvent) => {
        if (e.repeat) return; // (still holding ENTER from skipping the inspection pass)
        if ((e.target as HTMLElement)?.id === 'report-initials') { if (e.key === 'Enter') finish('next'); return; }
        if (e.key === 'Enter') finish('next');
        else if (e.key === 'r' || e.key === 'R') finish('replay');
      };
      window.addEventListener('keydown', onKey);
      let finished = false;
      const finish = (action: ReportAction) => {
        if (finished) return;
        finished = true;
        document.body.classList.remove('results-open');
        window.removeEventListener('keydown', onKey);
        const input = document.getElementById('report-initials') as HTMLInputElement | null;
        if (input && report.onInitials) {
          const initials = (input.value.toUpperCase().replace(/[^A-Z]/g, '') + 'AAA').slice(0, 3);
          try { localStorage.setItem('last-initials', initials); } catch { /* private mode */ }
          report.onInitials(initials);
        }
        this.overlay.style.display = 'none';
        resolve(action);
      };
      document.getElementById('report-done-btn')!.addEventListener('click', () => finish('next'), { once: true });
      document.getElementById('report-replay-btn')!.addEventListener('click', () => finish('replay'), { once: true });
      // Watch best run (#49): hide the report while the replay plays, then
      // bring it back exactly as it was (ENTER / R are ignored meanwhile)
      document.getElementById('report-ghost-btn')?.addEventListener('click', () => {
        if (finished || !report.onWatchGhost) return;
        window.removeEventListener('keydown', onKey);
        this.overlay.style.display = 'none';
        void report.onWatchGhost().then(() => {
          if (finished) return;
          this.overlay.style.display = 'flex';
          window.addEventListener('keydown', onKey);
        });
      });
      const share = document.getElementById('report-share-btn');
      share?.addEventListener('click', async () => {
        share.textContent = '…';
        const what = await report.onShare!();
        share.textContent = what === 'copied' ? '✓ COPIED — PASTE IT ANYWHERE' : '✓ SAVED AS PNG';
      });
    });
  }

  /**
   * Results reveal: the stars pop in one by one, the pay counts up, then the
   * grade stamps down. (Transform / opacity only, so it's cheap.)
   */
  private animateResults(): void {
    const stars = Array.from(this.overlay.querySelectorAll<HTMLElement>('#report-stars span'));
    stars.forEach((s, i) => {
      if (s.textContent !== '\u2605') { s.style.opacity = '0.35'; return; }
      s.animate([{ opacity: 0, transform: 'scale(2.2)' }, { opacity: 1, transform: 'scale(1)' }],
        { duration: 260, delay: 250 + i * 180, fill: 'forwards', easing: 'cubic-bezier(.2,1.6,.4,1)' });
      // A chime as each star lands (later stars ring higher)
      setTimeout(() => { if (this.overlay.style.display !== 'none') uiSound('star', i); }, 250 + i * 180);
    });
    // The reasons for lost stars fade in after the stars
    this.overlay.querySelector<HTMLElement>('#report-reasons')?.animate(
      [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 400, delay: 250 + stars.length * 180, fill: 'backwards', easing: 'ease-out' });
    const counters = Array.from(this.overlay.querySelectorAll<HTMLElement>('[data-count]'));
    const start = performance.now() + 300;
    const DURATION = 1100;
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / DURATION));
      const ease = 1 - Math.pow(1 - t, 3);
      for (const el of counters) el.textContent = '$' + Math.round(Number(el.dataset.count) * ease).toLocaleString('en-US');
      if (t < 1 && this.overlay.style.display !== 'none') requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const grade = this.overlay.querySelector<HTMLElement>('#report-grade');
    grade?.animate([{ opacity: 0, transform: 'scale(3) rotate(-12deg)' }, { opacity: 1, transform: 'scale(1) rotate(0deg)' }],
      { duration: 320, delay: 1500, fill: 'forwards', easing: 'cubic-bezier(.3,1.5,.5,1)' });
  }

  /** Quiet hover / click sounds on every button of the report */
  private addButtonSounds(): void {
    this.overlay.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      b.addEventListener('mouseenter', () => uiSound('hover'));
      b.addEventListener('click', () => uiSound('click'));
    });
  }

  hide(): void {
    this.overlay.style.display = 'none';
  }

  dispose(): void {
    this.overlay.remove();
  }
}
