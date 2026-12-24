/**
 * ProfileRenderer - Draws the 2D rail cross-section profile on a canvas overlay.
 *
 * Shows current profile vs target, color-coded deviations, AND the current
 * stone contact position so players can see exactly where they're grinding.
 *
 * Made to answer "am I on target?" at a glance (IMPROVEMENTS.md #35):
 *   - a big orange AIM MARKER above the plot shows where the stone is
 *   - the HUMP the stone is on is painted: green = right on its worst spot,
 *     amber = on its side, red = the stone is on good metal (you'd cut
 *     below the target there)
 *   - one MATCH bar per rail: how much of this stretch is within tolerance
 *     (80% finishes it; the white tick marks that line)
 * All three use the active palette, so the colour-blind palette (C) works,
 * and they stay in the simple display (V).
 */

import { RailProfile } from './RailProfile';
import type { TargetProfile, ProfileDeviation } from '../types/rail';
import { getPalette, isColorblindMode } from '../ui/palette';
import { COMPLETION_ACCURACY } from '../game/rules';
import { backCanvas } from '../ui/backCanvas';

const PADDING = 30;
/** Space on the right for the colour key, so it never sits on top of the curve */
const KEY_SPACE = 58;
const LABEL_COLOR = '#a4abc0';
/** One font for the whole interface (see index.html --ui-font) */
const FONT = 'Inter, -apple-system, sans-serif';
const GRID_COLOR = 'rgba(255, 255, 255, 0.08)';
const CONTACT_COLOR = '#ff8800';

/** Shortest time between two redraws (ms): at most ~30 a second */
const MIN_REDRAW_MS = 33;
/** When only the pulsing markers move: ~15 redraws a second */
const PULSE_REDRAW_MS = 66;

/** The plot's height range snaps to steps of this many mm (lets the grid be cached) */
const Y_SNAP = 0.5;

export class ProfileRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  /** Copy the finished drawing onto the page (see ui/backCanvas.ts) */
  private show: () => void;

  // Stone contact position
  private stoneX: number = 0;
  private stoneWidth: number = 20;
  private stoneVisible: boolean = false;
  private stoneGrinding: boolean = false; // true = actively grinding, false = just aiming
  private stonePressure: number = 50;

  // Worst zones to highlight
  private worstZones: Array<{ centerX: number; severity: number }> = [];
  private damageCount: number = 0;
  private passCount: number = 0;
  private pulsePhase: number = 0;
  // Redraw-on-change: what was drawn last time, and when
  private lastKey = '';
  private lastProfile: RailProfile | null = null;
  private lastDrawTime = 0;
  private lastVersion = -1;
  private borderFlash: boolean = false;

  // Preview and before/after
  private previewProfile: RailProfile | null = null;
  private ghostProfile: RailProfile | null = null;
  private ghostAlpha: number = 0;

  /** If true, the profile is drawn mirrored (for the right rail, viewed from the other side) */
  mirrored: boolean = false;

  constructor(canvasId: string) {
    this.canvas = document.getElementById(canvasId) as HTMLCanvasElement;
    ({ ctx: this.ctx, show: this.show } = backCanvas(this.canvas));
  }

  /** Simple display: no grid / legend, just the curves and the aim marker (key V) */
  simple = false;

  /**
   * The one thing a new player needs: where to aim, and what to do now.
   *   - stone off target: a yellow arrow over the worst spot ("AIM HERE"), and
   *     a row of small chevrons running from the stone's marker towards it
   *   - stone on target: the stone's own marker turns green and says so, or
   *     says what to do about the pressure while grinding: "PUSH HARDER" if a
   *     deep hump is barely being cut, "EASE OFF" if the rail is almost down to
   *     the target line
   * The labels keep out of each other's way: they sit beside their arrows, on
   * the side with room.
   */
  private drawGuidance(
    ctx: CanvasRenderingContext2D, current: RailProfile, target: TargetProfile,
    toCanvasX: (x: number) => number, toCanvasY: (y: number) => number, minY: number, width: number,
  ): void {
    const worst = this.worstZones[0];
    if (!worst || worst.severity <= target.tolerance * 0.5) return;
    const pal = getPalette();
    const wx = toCanvasX(worst.centerX), sx = toCanvasX(this.stoneX);
    const top = toCanvasY(minY);
    const onTarget = this.stoneVisible && Math.abs(this.stoneX - worst.centerX) <= 3;
    ctx.font = `800 10px ${FONT}`;

    if (onTarget) {
      let cue = 'ON TARGET', color = pal.good;
      if (this.stoneGrinding) {
        const dev = current.getDeviationAtX(this.stoneX, target);
        if (dev < target.tolerance * 1.5) { cue = 'EASE OFF'; color = '#ff9a6a'; }
        else if (dev > target.tolerance * 4 && this.stonePressure < 55) { cue = 'PUSH HARDER'; color = '#ffffff'; }
      }
      // The stone's marker again, in green
      ctx.fillStyle = pal.good;
      ctx.beginPath();
      ctx.moveTo(sx, top - 1); ctx.lineTo(sx - 9, top - 14); ctx.lineTo(sx + 9, top - 14);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = color;
      const right = sx < width * 0.42; // (the plot's middle: the colour key is on the right)
      ctx.textAlign = right ? 'left' : 'right';
      ctx.fillText(cue, sx + (right ? 13 : -13), top - 4);
      return;
    }

    // Arrow over the worst spot, label on the side away from the stone
    const y = top + 9;
    ctx.fillStyle = '#ffd84a';
    ctx.beginPath();
    ctx.moveTo(wx, y + 9); ctx.lineTo(wx - 7, y - 2); ctx.lineTo(wx + 7, y - 2);
    ctx.closePath(); ctx.fill();
    // (short on room between the arrow and the edge: just "AIM". The words sit
    // above the rail line, level with the arrow's top)
    const right = wx > sx;
    const space = right ? width - KEY_SPACE - wx : wx - 4;
    ctx.textAlign = right ? 'left' : 'right';
    ctx.fillText(space < 66 ? 'AIM' : 'AIM HERE', wx + (right ? 11 : -11), y + 2);

    // Chevrons from the stone's marker towards it
    if (!this.stoneVisible || Math.abs(wx - sx) < 24) return;
    const dir = Math.sign(wx - sx);
    ctx.strokeStyle = 'rgba(255, 216, 74, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = sx + dir * 17, k = 0; k < 3 && (wx - x) * dir > 4; x += dir * 8, k++) {
      ctx.moveTo(x - dir * 2.5, top - 12); ctx.lineTo(x + dir * 1.5, top - 8); ctx.lineTo(x - dir * 2.5, top - 4);
    }
    ctx.stroke();
  }

  /** Set the worst deviation zones for pulsing highlights */
  setWorstZones(zones: Array<{ centerX: number; severity: number }>): void {
    this.worstZones = zones;
  }

  /** Set damage and pass count for display */
  setSegmentInfo(damage: number, passes: number): void {
    this.damageCount = damage;
    this.passCount = passes;
  }

  /** Set a preview profile (what the result would look like after a pass) */
  setPreview(preview: RailProfile | null): void {
    this.previewProfile = preview;
  }

  /** Set the ghost (before) profile for before/after visualization */
  showBeforeAfter(oldProfile: RailProfile): void {
    this.ghostProfile = oldProfile;
    this.ghostAlpha = 0.6;
  }

  /** Flash the border red briefly (over-grind warning) */
  flashBorder(): void {
    this.borderFlash = true;
    setTimeout(() => { this.borderFlash = false; }, 400);
  }

  /** Update the stone contact visualization */
  setStoneContact(centerX: number, width: number, pressure: number, visible: boolean, grinding?: boolean): void {
    this.stoneX = centerX;
    this.stoneWidth = width;
    this.stonePressure = pressure;
    this.stoneVisible = visible;
    this.stoneGrinding = grinding ?? false;
  }

  /**
   * Redraw the display — but only when something on it has changed, or
   * (for the pulsing markers and the fading "before" line) at 30 fps.
   * Called every frame by Game; most calls return straight away.
   */
  draw(current: RailProfile, target?: TargetProfile): void {
    const now = performance.now();
    // Everything on the display except the rail curve itself
    const key = `${this.simple}|${this.stoneX}|${this.stoneWidth}|${this.stonePressure}|`
      + `${this.stoneVisible}|${this.stoneGrinding}|${this.damageCount}|${this.passCount}|`
      + `${this.borderFlash}|${this.mirrored}|${isColorblindMode()}|${this.worstZones.length}`;
    const animating = this.worstZones.length > 0 || (this.ghostProfile !== null && this.ghostAlpha > 0.01);
    const changed = key !== this.lastKey || current !== this.lastProfile || this.previewProfile !== null;
    // While grinding the curve changes every frame; redrawing it 30 times a
    // second is just as smooth to the eye and halves the cost (other changes —
    // aim, pressure, a new segment — still redraw at once)
    const curveChanged = current.version !== this.lastVersion;
    if (!changed && !curveChanged && !animating) return;
    // Never more than ~30 redraws a second, whatever changed: while grinding the
    // aim and pressure change a little every frame, and redrawing both panels
    // every frame was one of the bigger costs on slower machines. (A skipped
    // change is still drawn: lastKey only moves on when we actually draw.)
    const sinceLast = now - this.lastDrawTime;
    if (sinceLast < MIN_REDRAW_MS) return;
    // Only the pulsing markers moving: ~15 a second is plenty for a pulse
    if (!changed && !curveChanged && sinceLast < PULSE_REDRAW_MS) return;
    this.lastVersion = current.version;
    const elapsed = Math.min(0.1, (now - this.lastDrawTime) / 1000);
    this.lastKey = key;
    this.lastProfile = current;
    this.lastDrawTime = now;
    this.drawNow(current, target, now, elapsed);
    this.show();
  }

  private drawNow(current: RailProfile, target: TargetProfile | undefined, now: number, elapsed: number): void {
    const { width, height } = this.canvas;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, width, height);

    const bounds = current.getBounds();
    const rangeX = bounds.maxX - bounds.minX;

    let minY = bounds.minY;
    let maxY = bounds.maxY;
    if (target) {
      for (const p of target.points) {
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    const marginY = Math.max(0.5, (maxY - minY) * 0.2);
    // Snap the range outward to half-millimetre steps: the plot then only
    // rescales when the profile crosses a step, so the grid and its labels
    // can be drawn once and reused (see drawGridCached)
    minY = Math.floor((minY - marginY) / Y_SNAP) * Y_SNAP;
    maxY = Math.ceil((maxY + marginY) / Y_SNAP) * Y_SNAP;
    const rangeY = maxY - minY;

    const drawW = width - PADDING - KEY_SPACE;
    const drawH = height - PADDING * 2;
    const toCanvasX = this.mirrored
      ? (x: number) => PADDING + drawW - ((x - bounds.minX) / rangeX) * drawW
      : (x: number) => PADDING + ((x - bounds.minX) / rangeX) * drawW;
    const toCanvasY = (y: number) => PADDING + ((y - minY) / rangeY) * drawH;

    // Draw grid (from a cached image unless the plot's range changed);
    // the simple display leaves it out
    if (!this.simple) this.drawGridCached(ctx, bounds.minX, bounds.maxX, minY, maxY, toCanvasX, toCanvasY, !!target);

    // How this rail compares with the target (one shared result: read it now)
    const dev = target ? current.compare(target) : null;
    const match = dev ? dev.withinTolerance : 0;

    // The rail itself: shaded steel below the curve
    this.drawSteel(ctx, current, toCanvasX, toCanvasY, minY, height - PADDING);

    // The hump the stone is on, filled green / amber / red (under the curves)
    if (this.stoneVisible && target && dev) this.drawHumpFill(ctx, current, target, dev, toCanvasX, toCanvasY);

    // Draw stone contact zone (always visible when stone is shown)
    if (this.stoneVisible) {
      this.drawStoneContact(ctx, toCanvasX, toCanvasY, minY, maxY);
    }

    // Draw target profile
    if (target) {
      ctx.strokeStyle = getPalette().target;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      for (let i = 0; i < target.points.length; i++) {
        const cx = toCanvasX(target.points[i].x);
        const cy = toCanvasY(target.points[i].y);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draw ghost (before) profile fading out
    if (this.ghostProfile && this.ghostAlpha > 0.01) {
      ctx.strokeStyle = `rgba(150, 150, 150, ${this.ghostAlpha})`;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      for (let i = 0; i < this.ghostProfile.points.length; i++) {
        const cx = toCanvasX(this.ghostProfile.points[i].x);
        const cy = toCanvasY(this.ghostProfile.points[i].y);
        if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      this.ghostAlpha -= 0.48 * elapsed; // fades over ~1.2 s whatever the redraw rate
      if (this.ghostAlpha <= 0.01) this.ghostProfile = null;
    }

    // Draw preview profile (what the pass would produce)
    if (this.previewProfile && target) {
      // Shaded area between current and preview
      ctx.fillStyle = 'rgba(255, 170, 0, 0.15)';
      ctx.beginPath();
      for (let i = 0; i < current.points.length && i < this.previewProfile.points.length; i++) {
        const cx = toCanvasX(current.points[i].x);
        const cy = toCanvasY(current.points[i].y);
        if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
      }
      for (let i = this.previewProfile.points.length - 1; i >= 0; i--) {
        ctx.lineTo(
          toCanvasX(this.previewProfile.points[i].x),
          toCanvasY(this.previewProfile.points[i].y)
        );
      }
      ctx.closePath();
      ctx.fill();

      // Preview line (dashed orange)
      ctx.strokeStyle = 'rgba(255, 170, 0, 0.6)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < this.previewProfile.points.length; i++) {
        const cx = toCanvasX(this.previewProfile.points[i].x);
        const cy = toCanvasY(this.previewProfile.points[i].y);
        if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Check if preview would over-grind (any point past target)
      const prevDev = this.previewProfile.compare(target);
      let wouldOvergrind = false;
      for (const d of prevDev.pointDeviations) {
        if (d < -target.tolerance) { wouldOvergrind = true; break; }
      }
      if (wouldOvergrind) {
        ctx.fillStyle = 'rgba(255, 0, 60, 0.15)';
        ctx.font = `700 11px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText('WARNING: WILL OVER-GRIND', width / 2, height - 8);
      }
    }

    // Draw current profile
    if (target) {
      this.drawColorCodedProfile(ctx, current, target, toCanvasX, toCanvasY);
    } else {
      ctx.strokeStyle = getPalette().bad;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < current.points.length; i++) {
        const cx = toCanvasX(current.points[i].x);
        const cy = toCanvasY(current.points[i].y);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }

    // Draw pulsing highlights on worst deviation zones
    this.pulsePhase = now * 0.0048; // time-based, so the pulse speed doesn't depend on redraws
    for (let zi = 0; zi < this.worstZones.length; zi++) {
      const zone = this.worstZones[zi];
      const zx = toCanvasX(zone.centerX);
      const pulse = 0.3 + Math.sin(this.pulsePhase * 3) * 0.2;
      const isOverground = zone.severity < 0;
      ctx.fillStyle = isOverground
        ? `rgba(255, 0, 100, ${pulse})`
        : `rgba(255, 80, 0, ${pulse})`;
      ctx.beginPath();
      ctx.arc(zx, toCanvasY(0), 6, 0, Math.PI * 2);
      ctx.fill();
      // (the worst one also gets the big "AIM HERE" marker: see drawGuidance)
    }

    // Border flash on over-grind
    if (this.borderFlash) {
      ctx.strokeStyle = '#ff0044';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, width - 4, height - 4);
    }

    // Big "aim here" marker and what to do next
    if (target) this.drawGuidance(ctx, current, target, toCanvasX, toCanvasY, minY, width);

    // The MATCH bar (both displays)
    if (target) this.drawMatchBar(ctx, match);

    // Draw labels and legend (detailed display only)
    if (!this.simple) this.drawLabels(ctx, width, current, target);
  }

  /** Fill in the rail head under the curve, light at the top like polished steel */
  private drawSteel(
    ctx: CanvasRenderingContext2D, current: RailProfile, toCanvasX: (x: number) => number, toCanvasY: (y: number) => number,
    minY: number, bottom: number,
  ): void {
    const pts = current.points;
    const top = toCanvasY(minY);
    if (!this.steel || this.steelTop !== top) { // (made once: it only depends on where the plot starts)
      this.steel = ctx.createLinearGradient(0, top, 0, bottom);
      this.steel.addColorStop(0, 'rgba(176, 192, 222, 0.42)');
      this.steel.addColorStop(1, 'rgba(110, 124, 160, 0.10)');
      this.steelTop = top;
    }
    ctx.fillStyle = this.steel;
    ctx.beginPath();
    ctx.moveTo(toCanvasX(pts[0].x), bottom);
    for (const p of pts) ctx.lineTo(toCanvasX(p.x), Math.min(bottom, toCanvasY(p.y)));
    ctx.lineTo(toCanvasX(pts[pts.length - 1].x), bottom);
    ctx.closePath();
    ctx.fill();
  }
  private steel: CanvasGradient | null = null;
  private steelTop = -1;

  /**
   * MATCH bar at the top left: how much of this rail is within tolerance
   * right here. Fills toward the white tick at 80% (the finish line).
   */
  private drawMatchBar(ctx: CanvasRenderingContext2D, match: number): void {
    const pal = getPalette();
    const x = 8, y = 5, w = 84, h = 8;
    const pct = Math.round(match * 100);
    const color = match >= COMPLETION_ACCURACY ? pal.good : match >= 0.5 ? pal.close : pal.bad;
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * Math.max(0, Math.min(1, match)), h);
    // The finish line
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x + w * COMPLETION_ACCURACY - 1, y - 2, 2, h + 4);
    ctx.font = `700 10px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = color;
    ctx.fillText(`MATCH ${pct}%`, x + w + 6, y + h);
  }

  /**
   * Fill the hump under the stone (between the rail and the target line):
   *   green - the stone is centred on the hump's worst spot (the AIM HERE arrow)
   *   amber - it's on the hump, but off to one side
   *   red   - there's no hump under the stone: it's on metal that's already
   *           right (or over-ground), so cutting here goes below the target
   * Brighter while grinding, fainter while just aiming.
   */
  private drawHumpFill(
    ctx: CanvasRenderingContext2D, current: RailProfile, target: TargetProfile, dev: ProfileDeviation,
    toCanvasX: (x: number) => number, toCanvasY: (y: number) => number,
  ): void {
    const pts = current.points;
    const tpts = target.points;
    const d = dev.pointDeviations;
    const n = Math.min(d.length, pts.length, tpts.length);
    if (n < 2) return;
    const tol = target.tolerance;
    const pal = getPalette();
    const step = pts[1].x - pts[0].x || 0.5;
    const clampI = (i: number) => Math.max(0, Math.min(n - 1, i));
    const c = clampI(Math.round((this.stoneX - pts[0].x) / step));
    const half = Math.max(1, Math.round(this.stoneWidth / 2 / step));
    // The hump point nearest the stone's centre, within the stone's width
    let hit = -1;
    for (let k = 0; k <= half && hit < 0; k++) {
      if (c - k >= 0 && d[c - k] > tol) hit = c - k;
      else if (c + k < n && d[c + k] > tol) hit = c + k;
    }
    const alpha = this.stoneGrinding ? 0.55 : 0.3;
    ctx.globalAlpha = alpha;
    if (hit < 0) {
      // No hump here: a red band on the rail under the stone (only worth
      // showing while the stone is down, or the rail still needs work somewhere)
      if (!this.stoneGrinding && !this.worstZones.some((z) => z.severity > tol)) { ctx.globalAlpha = 1; return; }
      ctx.strokeStyle = pal.bad;
      ctx.lineWidth = 9;
      ctx.beginPath();
      for (let i = clampI(c - half); i <= clampI(c + half); i++) {
        const X = toCanvasX(pts[i].x), Y = toCanvasY(pts[i].y);
        if (i === clampI(c - half)) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }
    // That hump's extent and its peak
    let a = hit, b = hit;
    while (a > 0 && d[a - 1] > tol) a--;
    while (b < n - 1 && d[b + 1] > tol) b++;
    // Green when the stone is centred (within 3 mm) on a marked worst spot of
    // this hump: the same test as the "AIM ▶" cue in drawGuidance
    const xa = Math.min(pts[a].x, pts[b].x), xb = Math.max(pts[a].x, pts[b].x);
    const centred = this.worstZones.some((z) => z.severity > tol && z.centerX >= xa && z.centerX <= xb
      && Math.abs(z.centerX - this.stoneX) <= 3);
    const color = centred ? pal.good : pal.close;
    // Humps are fractions of a millimetre on a plot ~15 mm tall, so the space
    // between the rail and the target line is too thin to see: the hump is
    // painted as a thick band along the rail instead (plus that thin fill)
    ctx.strokeStyle = color;
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = a; i <= b; i++) {
      const X = toCanvasX(pts[i].x), Y = toCanvasY(pts[i].y);
      if (i === a) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
    }
    ctx.stroke();
    ctx.fillStyle = color;
    for (let i = b; i >= a; i--) ctx.lineTo(toCanvasX(tpts[i].x), toCanvasY(tpts[i].y));
    ctx.closePath();
    ctx.fill();
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /**
   * The stone: a band as wide as the stone's contact patch, a line down its
   * centre, and a big arrow above the plot (the aim marker). Solid and bright
   * while grinding, dashed and lighter while just aiming.
   */
  private drawStoneContact(
    ctx: CanvasRenderingContext2D,
    toCanvasX: (x: number) => number,
    toCanvasY: (y: number) => number,
    minY: number, maxY: number
  ): void {
    const left = toCanvasX(this.stoneX - this.stoneWidth / 2);
    const right = toCanvasX(this.stoneX + this.stoneWidth / 2);
    const top = toCanvasY(minY);
    const bottom = toCanvasY(maxY);
    const centerX = toCanvasX(this.stoneX);
    const grinding = this.stoneGrinding;
    const p = this.stonePressure / 100;

    // Contact patch
    ctx.fillStyle = grinding ? `rgba(255, 136, 0, ${0.08 + p * 0.12})` : 'rgba(255, 200, 100, 0.06)';
    ctx.fillRect(Math.min(left, right), top, Math.abs(right - left), bottom - top);

    // Centre line
    ctx.strokeStyle = grinding ? CONTACT_COLOR : 'rgba(255, 190, 90, 0.8)';
    ctx.lineWidth = grinding ? 2 : 1.5;
    ctx.setLineDash(grinding ? [] : [5, 3]);
    ctx.beginPath();
    ctx.moveTo(centerX, top);
    ctx.lineTo(centerX, bottom);
    ctx.stroke();
    ctx.setLineDash([]);

    // The big aim marker above the plot: an arrow pointing down at the rail
    ctx.fillStyle = grinding ? CONTACT_COLOR : '#ffb45a';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(centerX, top - 1);
    ctx.lineTo(centerX - 9, top - 14);
    ctx.lineTo(centerX + 9, top - 14);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();

    // Pressure arrow on the rail (bigger = more pressure)
    const arrowY = toCanvasY(0);
    const arrowSize = 3 + p * 5;
    ctx.beginPath();
    ctx.moveTo(centerX, arrowY);
    ctx.lineTo(centerX - arrowSize, arrowY - arrowSize * 1.5);
    ctx.lineTo(centerX + arrowSize, arrowY - arrowSize * 1.5);
    ctx.closePath();
    if (grinding) { ctx.fillStyle = CONTACT_COLOR; ctx.fill(); }
    else { ctx.strokeStyle = 'rgba(255, 180, 80, 0.6)'; ctx.lineWidth = 1; ctx.stroke(); }
  }

  /**
   * The grid lines and their ~20 text labels are the slowest part of the
   * display to draw (canvas text is expensive), and they only change when the
   * plot's range does. Draw them once into an off-screen canvas, then just
   * stamp that image each frame.
   */
  private drawGridCached(
    ctx: CanvasRenderingContext2D,
    minX: number, maxX: number,
    minY: number, maxY: number,
    toCanvasX: (x: number) => number,
    toCanvasY: (y: number) => number,
    hasTarget: boolean,
  ): void {
    const { width, height } = this.canvas;
    // (the legend is in this image too: it changes only with these flags)
    const key = `${minX}|${maxX}|${minY}|${maxY}|${this.mirrored}|${width}|${height}|`
      + `${hasTarget}|${this.stoneVisible}|${this.stoneGrinding}|${isColorblindMode()}`;
    if (!this.gridCanvas || this.gridKey !== key) {
      this.gridCanvas ??= document.createElement('canvas');
      this.gridCanvas.width = width;
      this.gridCanvas.height = height;
      const g = this.gridCanvas.getContext('2d')!;
      g.clearRect(0, 0, width, height);
      this.drawGrid(g, minX, maxX, minY, maxY, toCanvasX, toCanvasY);
      if (hasTarget) this.drawLegend(g, width);
      this.gridKey = key;
    }
    ctx.drawImage(this.gridCanvas, 0, 0);
  }
  private gridCanvas: HTMLCanvasElement | null = null;
  private gridKey = '';

  private drawGrid(
    ctx: CanvasRenderingContext2D,
    minX: number, maxX: number,
    minY: number, maxY: number,
    toCanvasX: (x: number) => number,
    toCanvasY: (y: number) => number
  ): void {
    ctx.strokeStyle = GRID_COLOR;
    ctx.lineWidth = 0.5;
    ctx.font = `9px ${FONT}`;
    ctx.fillStyle = LABEL_COLOR;

    // All grid lines in one path (one stroke), labels after
    ctx.beginPath();
    ctx.textAlign = 'center';
    for (let x = Math.ceil(minX / 10) * 10; x <= maxX; x += 10) {
      const cx = toCanvasX(x);
      ctx.moveTo(cx, PADDING);
      ctx.lineTo(cx, this.canvas.height - PADDING);
      ctx.fillText(`${x}`, cx, this.canvas.height - PADDING + 12);
    }

    // Pick the smallest "nice" step that keeps labels at least 16px apart,
    // so they never stack on top of each other on a short panel.
    const pxPerMm = Math.abs(toCanvasY(maxY) - toCanvasY(minY)) / (maxY - minY);
    const yStep = [0.5, 1, 2, 5, 10, 20].find(s => s * pxPerMm >= 16) ?? 20;
    ctx.textAlign = 'left';
    for (let y = Math.ceil(minY / yStep) * yStep; y <= maxY; y += yStep) {
      const cy = toCanvasY(y);
      ctx.moveTo(PADDING, cy);
      ctx.lineTo(this.canvas.width - KEY_SPACE, cy);
      ctx.fillText(y.toFixed(yStep < 1 ? 1 : 0), 2, cy + 3);
    }
    ctx.stroke();

    // Axis labels
    ctx.fillStyle = '#8890a8';
    ctx.font = `600 8px ${FONT}`;
    ctx.textAlign = 'center';
    const gaugeLabel = this.mirrored ? 'FIELD' : 'GAUGE';
    const fieldLabel = this.mirrored ? 'GAUGE' : 'FIELD';
    const gx = toCanvasX(minX + 5), fx = toCanvasX(maxX - 5);
    ctx.fillText(gaugeLabel, gx, this.canvas.height - 4);
    ctx.fillText(fieldLabel, fx, this.canvas.height - 4);
    // Remember the gap between the two labels: the bottom line (drawLabels) must fit in it
    const lw = ctx.measureText(gaugeLabel).width / 2, rw = ctx.measureText(fieldLabel).width / 2;
    const leftLabel = gx < fx ? [gx, lw] : [fx, rw], rightLabel = gx < fx ? [fx, rw] : [gx, lw];
    this.bottomGap = [leftLabel[0] + leftLabel[1] + 6, rightLabel[0] - rightLabel[1] - 6];
  }
  /**
   * The free space on the bottom row between the GAUGE and FIELD labels
   * (canvas x from / to). Set by drawGrid; a rough guess until it has run.
   */
  private bottomGap: [number, number] = [PADDING + 30, 270 - PADDING];

  private drawColorCodedProfile(
    ctx: CanvasRenderingContext2D,
    current: RailProfile,
    target: TargetProfile,
    toCanvasX: (x: number) => number,
    toCanvasY: (y: number) => number
  ): void {
    const deviation = current.compare(target);
    const pal = getPalette();
    // One path per colour, each line piece its own sub-path: the same pixels as
    // stroking the ~150 pieces one by one, but 4 strokes instead of ~150
    const colors = [pal.good, pal.close, pal.over, pal.bad];
    ctx.lineWidth = 2.5;
    for (let c = 0; c < colors.length; c++) {
      ctx.strokeStyle = colors[c];
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < current.points.length - 1; i++) {
        const d = deviation.pointDeviations[i];
        const dev = Math.abs(d);
        const band = dev <= target.tolerance ? 0 : dev <= target.tolerance * 3 ? 1 : d < 0 ? 2 : 3;
        if (band !== c) continue;
        ctx.moveTo(toCanvasX(current.points[i].x), toCanvasY(current.points[i].y));
        ctx.lineTo(toCanvasX(current.points[i + 1].x), toCanvasY(current.points[i + 1].y));
        any = true;
      }
      if (any) ctx.stroke();
    }
  }

  /** Bottom line of the detailed display (the legend lives in the cached grid image) */
  private drawLabels(ctx: CanvasRenderingContext2D, _width: number, current: RailProfile, _target?: TargetProfile): void {
    this.drawBottomLine(ctx, current);
  }

  /** Colour key, top right (drawn into the cached grid image: see drawGridCached) */
  private drawLegend(ctx: CanvasRenderingContext2D, width: number): void {
    ctx.font = `600 9px ${FONT}`;
    ctx.textAlign = 'left';
    let y = PADDING + 6;
    const x = width - KEY_SPACE + 9;
    const drawLegend = (color: string, label: string) => {
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.roundRect(x, y - 7, 7, 7, 2); ctx.fill();
      ctx.fillStyle = LABEL_COLOR;
      ctx.fillText(label, x + 11, y);
      y += 14;
    };

    drawLegend(getPalette().target, 'Target');
    drawLegend(getPalette().good, 'Good');
    drawLegend(getPalette().close, 'Close');
    drawLegend(getPalette().bad, 'Grind');
    drawLegend(getPalette().over, 'Over!');
    if (this.stoneVisible) {
      drawLegend(CONTACT_COLOR, this.stoneGrinding ? 'Active' : 'Aim');
    }
  }

  /**
   * The bottom line, between the GAUGE and FIELD labels: metal taken off,
   * passes and over-grinds. On a small panel the full wording runs into the
   * labels, so it tries shorter and shorter wordings (then a smaller font)
   * until one fits in the gap.
   */
  /** The bottom line as last laid out (text, colour, x), and what it said */
  private bottomLayout: [string, string, number][] = [];
  private bottomKey = '';
  private bottomFont = '';

  private drawBottomLine(ctx: CanvasRenderingContext2D, current: RailProfile): void {
    const mm = `${current.metalRemoved.toFixed(2)} mm`;
    const pass = this.passCount, over = this.damageCount;
    const sep = '  ·  ';
    // Each wording is a list of [text, colour] pieces (over-grinds in red)
    type Piece = [string, string];
    const grey = LABEL_COLOR, red = '#ff7d9c'; // (lighter than the curve's red: small text needs it)
    const wordings: Piece[][] = [
      [[`Metal ${mm}`, grey], ...(pass > 0 ? [[`${sep}Pass ${pass}`, grey] as Piece] : []), ...(over > 0 ? [[`${sep}Over-ground ${over}`, red] as Piece] : [])],
      [[mm, grey], ...(pass > 0 ? [[`${sep}Pass ${pass}`, grey] as Piece] : []), ...(over > 0 ? [[`${sep}Over ×${over}`, red] as Piece] : [])],
      [[mm, grey], ...(pass > 0 ? [[` · P${pass}`, grey] as Piece] : []), ...(over > 0 ? [[` · Over ×${over}`, red] as Piece] : [])],
      over > 0 ? [[mm, grey], [` · Over ×${over}`, red]] : [[mm, grey]],
    ];
    const [gapL, gapR] = this.bottomGap;
    const room = gapR - gapL;
    const y = this.canvas.height - 4;
    // Same text as last time: reuse the layout (measuring text is slow)
    const layoutKey = `${mm}|${pass}|${over}|${gapL}|${gapR}|${red}`;
    if (layoutKey === this.bottomKey) {
      ctx.font = this.bottomFont;
      ctx.textAlign = 'left';
      for (const [t, color, x] of this.bottomLayout) { ctx.fillStyle = color; ctx.fillText(t, x, y); }
      return;
    }
    for (const size of [9, 8, 7]) {
      ctx.font = `${size}px ${FONT}`;
      for (const pieces of wordings) {
        const widths = pieces.map(([t]) => ctx.measureText(t).width);
        const total = widths.reduce((a, b) => a + b, 0);
        if (total > room && !(size === 7 && pieces === wordings[wordings.length - 1])) continue;
        // Fits (or it's the last resort): centre it in the gap, piece by piece
        let x = (gapL + gapR) / 2 - total / 2;
        ctx.textAlign = 'left';
        this.bottomLayout = [];
        pieces.forEach(([t, color], i) => {
          ctx.fillStyle = color;
          ctx.fillText(t, x, y);
          this.bottomLayout.push([t, color, x]);
          x += widths[i];
        });
        this.bottomKey = layoutKey;
        this.bottomFont = ctx.font;
        return;
      }
    }
  }
}
