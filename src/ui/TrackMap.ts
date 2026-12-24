/**
 * TrackMap - A horizontal strip at the top of the screen showing:
 * - The full track layout
 * - Grinder position (moving indicator)
 * - Defect severity per segment (color-coded)
 * - Completion status per segment (green checkmarks)
 *
 * This tells the player WHERE on the track they are, WHERE defects are,
 * and WHAT still needs work — the "inspection report" before grinding.
 */
import { getPalette, isColorblindMode } from './palette';
import { backCanvas } from './backCanvas';

/** Size of the map (px), and the space left at both ends of the track */
const MAP_W = 720, MAP_H = 62, PAD = 18;
/** One font for the whole interface (see index.html --ui-font) */
const FONT = 'Inter, sans-serif';

export interface SegmentStatus {
  defectSeverity: number;
  grindProgress: number;
  accuracy: number;
  completed: boolean;
  slowOrder?: boolean;     // true = speed restriction active
  /** One-letter damage kind code (W/C/H/G/F), shown on unfinished sections */
  kindCode?: string;
  /** Stars earned (finished sections) */
  stars?: number;
}

export class TrackMap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  /** Copy the finished drawing onto the page (see backCanvas.ts) */
  private show: () => void;
  private segments: SegmentStatus[] = [];
  private grinderT: number = 0; // 0-1 position along track

  constructor() {
    // Create the canvas element
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'track-map';
    this.canvas.className = 'ui-panel';
    this.canvas.width = MAP_W;
    this.canvas.height = MAP_H;
    this.canvas.style.cssText = `
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      pointer-events: auto; cursor: pointer;
    `;
    document.body.appendChild(this.canvas);
    // Planning (#44): click / tap a section to make it your NEXT target
    // (session/Moments.ts decides what that means and says so on screen)
    this.canvas.addEventListener('click', (e) => {
      const i = this.sectionAt(e.clientX);
      if (i >= 0) this.onChoose?.(i);
    });

    // Hover a section for details (damage kind, estimated passes, accuracy)
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'ui-panel';
    this.tooltip.style.cssText = `position: absolute; z-index: 41; pointer-events: none; display: none;
      padding: 8px 12px; font-size: 12px; line-height: 1.5; white-space: nowrap;`;
    document.body.appendChild(this.tooltip);
    this.canvas.addEventListener('mousemove', (e) => {
      const r = this.canvas.getBoundingClientRect();
      const i = this.sectionAt(e.clientX);
      const html = i >= 0 && this.describe
        ? this.describe(i) + `<div style="color:#8ad0ff; margin-top:3px;">${i === this.chosenTarget ? 'click: clear the plan' : 'click: do this one NEXT'}</div>`
        : '';
      if (!html) { this.tooltip.style.display = 'none'; return; }
      this.tooltip.innerHTML = html;
      this.tooltip.style.display = 'block';
      this.tooltip.style.left = `${e.clientX + 12}px`;
      this.tooltip.style.top = `${r.bottom + 6}px`;
    });
    this.canvas.addEventListener('mouseleave', () => { this.tooltip.style.display = 'none'; });
    ({ ctx: this.ctx, show: this.show } = backCanvas(this.canvas));
  }

  // Redraw-on-change (see draw)
  private dirty = true;
  private lastKey = '';

  private tooltip: HTMLElement;
  /** Game fills this in: HTML describing section i (for the hover tooltip) */
  describe: ((i: number) => string) | null = null;

  // ---- Planning (#44) ----
  /** Called when the player clicks / taps section i (session/Moments.ts) */
  onChoose: ((i: number) => void) | null = null;
  /**
   * The section the player chose to do next (-1 = none: NEXT is simply the
   * nearest unfinished section). Game.update, the NEXT flag, the prompt bar
   * and the cruise autopilot all follow it.
   */
  private _chosen = -1;
  get chosenTarget(): number { return this._chosen; }
  set chosenTarget(i: number) {
    if (i !== this._chosen) this.dirty = true;
    this._chosen = i;
  }
  /** Per section: true = could be finished before the train, false = not, null = done / no mark */
  private planFits: (boolean | null)[] | null = null;
  /**
   * Planning marks (null = no train coming: no marks)
   */
  setPlanFits(fits: (boolean | null)[] | null): void {
    const key = fits ? fits.map((f) => (f === null ? '-' : f ? '1' : '0')).join('') : '';
    const old = this.planFits ? this.planFits.map((f) => (f === null ? '-' : f ? '1' : '0')).join('') : '';
    if (key !== old) this.dirty = true;
    this.planFits = fits;
  }

  /** Which section is under this screen x (clientX), or -1 */
  private sectionAt(clientX: number): number {
    const r = this.canvas.getBoundingClientRect();
    const x = (clientX - r.left) * (this.canvas.width / Math.max(1, r.width));
    const count = this.segments.length;
    const i = Math.floor((x - PAD) / ((this.canvas.width - PAD * 2) / Math.max(1, count)));
    return i >= 0 && i < count ? i : -1;
  }

  /** Initialize with segment count */
  init(segmentCount: number): void {
    this.dirty = true;
    this.segments = [];
    for (let i = 0; i < segmentCount; i++) {
      this.segments.push({
        defectSeverity: 0,
        grindProgress: 0,
        accuracy: 0,
        completed: false,
      });
    }
  }

  /** Update a segment's status */
  updateSegment(index: number, status: Partial<SegmentStatus>): void {
    if (index < 0 || index >= this.segments.length) return;
    const seg = this.segments[index];
    const before = this.visualKey(seg);
    Object.assign(seg, status);
    // While grinding this is called every frame with tiny progress changes;
    // only redraw when the bar would actually look different
    if (this.visualKey(seg) !== before) this.dirty = true;
  }

  /** Everything about a section's bar that shows on screen, as one string */
  private visualKey(seg: SegmentStatus): string {
    const segW = (this.canvas.width - PAD * 2) / Math.max(1, this.segments.length);
    const progressPx = Math.round((segW - 2) * seg.grindProgress);
    const colorBand = (seg.kindCode ?? '') + (seg.completed ? 'done'
      : seg.grindProgress > 0.01 ? (seg.accuracy > 0.8 ? 'g' : seg.accuracy > 0.5 ? 'm' : 'p')
      : (seg.defectSeverity > 0.7 ? 's' : seg.defectSeverity > 0.4 ? 'o' : seg.defectSeverity > 0.1 ? 'l' : 'n'));
    const accPx = Math.round((segW - 2) * Math.min(1, seg.accuracy / 0.8));
    return `${colorBand}|${progressPx}|${seg.completed}|${seg.slowOrder}|${accPx}|${seg.stars ?? 0}`;
  }

  /** Update grinder position (0-1 along track) */
  setGrinderPosition(t: number): void {
    this.grinderT = Math.max(0, Math.min(1, t));
  }

  /** Index of nearest unfinished section (-1 if all done) */
  private nextTarget: number = -1;
  setNextTarget(index: number): void { this.nextTarget = index; }

  /** Revenue train position (0-1 along track, -1 if not active) */
  private revenueTrainT: number = -1;
  setRevenueTrainPosition(t: number): void { this.revenueTrainT = t; }

  /**
   * The NEXT train, before its countdown starts: seconds until it's
   * scheduled (-1 = none). Drawn as a dim marker at the far end of the map,
   * so the player sees it coming before the countdown matters.
   */
  private scheduledTrainIn = -1;
  setScheduledTrain(seconds: number): void {
    if (Math.ceil(seconds) !== Math.ceil(this.scheduledTrainIn)) this.dirty = true;
    this.scheduledTrainIn = seconds;
  }
  /** Seconds until the scheduled (not yet counting down) train, or null if none */
  get scheduledSeconds(): number | null {
    return this.scheduledTrainIn >= 0 ? this.scheduledTrainIn : null;
  }

  /** Your best run's position (0..1), or -1 for none — drawn as a pale marker to race */
  private ghostT = -1;
  setGhostPosition(t: number): void {
    if (Math.abs(t - this.ghostT) > 0.001) this.dirty = true;
    this.ghostT = t;
  }

  /**
   * Redraw the map — only when something visible changed: a section's state,
   * the grinder marker moving a pixel, the NEXT arrow blinking, or (while the
   * revenue train is shown) its pulse at 30 fps. Called every frame by Game.
   */
  draw(): void {
    const { width, height } = this.canvas;
    const ctx = this.ctx;
    const count = this.segments.length;
    if (count === 0) return;

    const now = Date.now();
    const trainShown = this.revenueTrainT >= 0 && this.revenueTrainT <= 1;
    const key = `${Math.round(this.grinderT * (width - PAD * 2) * 2)}|${this.nextTarget}|`
      + `${Math.sin(now * 0.006) > 0}|${trainShown ? Math.round(this.revenueTrainT * 1000) + ':' + Math.floor(now / 33) : -1}|`
      + `${isColorblindMode()}`;
    if (!this.dirty && key === this.lastKey) return;
    this.dirty = false;
    this.lastKey = key;

    ctx.clearRect(0, 0, width, height);

    const trackW = width - PAD * 2;
    const segW = trackW / count;
    const barH = 20;
    const top = 20, bottom = top + barH;
    const pal = getPalette(); // normal or colour-blind colours (key C)
    const clock = (s: number) => `${Math.floor(Math.ceil(s) / 60)}:${String(Math.ceil(s) % 60).padStart(2, '0')}`;
    ctx.textAlign = 'center';

    // The rail that joins the sections
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(PAD - 8, top + barH / 2 - 2, trackW + 16, 4);

    for (let i = 0; i < count; i++) {
      const seg = this.segments[i];
      const x = PAD + i * segW + 1.5, w = segW - 3, mid = x + w / 2;

      // The bar's colour: how bad the damage is, how well the work is going, or done
      let color: string;
      if (seg.completed) color = pal.mapDone;
      else if (seg.grindProgress > 0.01) color = seg.accuracy > 0.8 ? pal.mapWorkGood : seg.accuracy > 0.5 ? pal.mapWorkMid : pal.mapWorkPoor;
      else {
        const sev = seg.defectSeverity;
        color = sev > 0.7 ? pal.mapSevere : sev > 0.4 ? pal.mapModerate : sev > 0.1 ? pal.mapLight : pal.mapNone;
      }
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.roundRect(x, top, w, barH, 4); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.22)'; // light along the top edge
      ctx.fillRect(x + 3, top + 1, w - 6, 1.5);

      if (seg.completed) {
        // Finished: one gold star per star earned, or a tick
        ctx.fillStyle = seg.stars ? '#fff3b0' : '#ffffff';
        ctx.font = `700 ${seg.stars ? Math.min(11, w / 3.2) : 12}px ${FONT}`;
        ctx.fillText(seg.stars ? '★'.repeat(seg.stars) : '✓', mid, top + 14);
      } else {
        if (seg.grindProgress > 0.01) {
          // Quality so far: fills toward the 80% finish line while you work on it
          const q = Math.min(1, seg.accuracy / 0.8);
          ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(x + 3, bottom - 6, w - 6, 3);
          ctx.fillStyle = '#ffffff'; ctx.fillRect(x + 3, bottom - 6, (w - 6) * q, 3);
        }
        // Damage kind (one letter); a dark ring means trains must go slow here
        if (seg.kindCode) {
          ctx.fillStyle = 'rgba(20,14,10,0.85)';
          ctx.font = `800 11px ${FONT}`;
          ctx.fillText(seg.kindCode, mid, top + (seg.grindProgress > 0.01 ? 12 : 14));
        }
        if (seg.slowOrder) {
          ctx.strokeStyle = 'rgba(30,8,4,0.6)'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.roundRect(x + 2, top + 2, w - 4, barH - 4, 3); ctx.stroke();
        }
      }

      // The section to do next: orange frame (blue if you picked it yourself, #44)
      const planned = i === this._chosen && !seg.completed;
      const next = i === this.nextTarget && !seg.completed;
      if (planned || next) {
        ctx.strokeStyle = planned ? '#8ad0ff' : '#ff9a2e'; ctx.lineWidth = 2;
        ctx.globalAlpha = planned || Math.sin(now * 0.006) > 0 ? 1 : 0.35;
        ctx.beginPath(); ctx.roundRect(x - 1.5, top - 1.5, w + 3, barH + 3, 5); ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Number underneath: green = could be finished before the next revenue
      // train arrives (from here), red = probably not (only while a train is due)
      const fit = this.planFits?.[i];
      ctx.fillStyle = planned ? '#8ad0ff' : next ? '#ff9a2e' : fit === true ? '#6fdc7a' : fit === false ? '#ff7a6a' : '#98a0b8';
      ctx.font = `${planned || next ? 800 : 600} 10px ${FONT}`;
      const word = planned ? 'PLAN' : next ? 'NEXT' : '';
      ctx.fillText(word && w > 26 ? word : `${i + 1}`, mid, bottom + 13);
    }

    // Ghost: where your best run was at this point in time
    if (this.ghostT >= 0 && this.ghostT <= 1) {
      const gx = PAD + this.ghostT * trackW;
      ctx.fillStyle = 'rgba(200,230,255,0.75)';
      ctx.beginPath(); ctx.moveTo(gx, bottom + 1); ctx.lineTo(gx - 5, bottom + 8); ctx.lineTo(gx + 5, bottom + 8); ctx.closePath(); ctx.fill();
      ctx.font = `600 9px ${FONT}`;
      ctx.fillText('BEST', gx, bottom + 18);
    }

    // The next revenue train: a red arrow coming down the line, with its
    // arrival time, so "fix 3 and 7 before the 2:40 train" is a plan you can read
    const trainMarker = (t: number, color: string, text: string) => {
      const rx = PAD + t * trackW;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(rx - 7, top + barH / 2); ctx.lineTo(rx + 5, top + 2); ctx.lineTo(rx + 5, bottom - 2); ctx.closePath(); ctx.fill();
      ctx.font = `700 10px ${FONT}`;
      const half = ctx.measureText(text).width / 2;
      ctx.fillText(text, Math.min(rx, width - half - 8), 13);
    };
    if (trainShown) {
      const rx = PAD + this.revenueTrainT * trackW;
      ctx.fillStyle = 'rgba(255,40,40,0.16)';
      ctx.fillRect(rx, top - 1, PAD + trackW - rx, barH + 2);
      const pulse = 0.75 + Math.sin(now * 0.008) * 0.25;
      trainMarker(this.revenueTrainT, `rgba(255,90,76,${pulse})`, 'TRAIN'); // (its countdown is right below the map)
    } else if (this.scheduledTrainIn >= 0) {
      // Scheduled but not on its way yet: dimmer, at the far end
      trainMarker(1, 'rgba(255,150,130,0.7)', `NEXT TRAIN ${clock(this.scheduledTrainIn)}`);
    }

    // You are here: a little grinding car standing on the line
    const gx = PAD + this.grinderT * trackW;
    ctx.fillStyle = '#161822';
    ctx.beginPath(); ctx.roundRect(gx - 12, 3, 24, 12, 3); ctx.fill();
    ctx.beginPath(); ctx.moveTo(gx - 5, 14); ctx.lineTo(gx + 5, 14); ctx.lineTo(gx, 20); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffcc10';
    ctx.beginPath(); ctx.roundRect(gx - 10.5, 4.5, 21, 6, 1.5); ctx.fill();
    ctx.beginPath(); ctx.moveTo(gx - 3.5, 13); ctx.lineTo(gx + 3.5, 13); ctx.lineTo(gx, 18); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#d83a2c'; ctx.fillRect(gx - 9, 6.5, 18, 1);
    this.show();
  }

  dispose(): void {
    this.canvas.remove();
    this.tooltip.remove();
  }
}
