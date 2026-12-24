/**
 * GhostReplay - "Watch best run" (IMPROVEMENTS.md #49).
 *
 * Your fastest run on each contract is saved as a "ghost" (game/meta.ts):
 * where the grinder was along the line every half second, and (newer saves)
 * whether the stones were down. This plays it back: the consist drives
 * itself along the stored positions, the director camera (view 6) cuts
 * between cinematic shots, and the sparks fly where you were grinding.
 * Nothing is scored. ESC (or the EXIT button) ends it; SHIFT plays it 4×.
 *
 * Two ways in:
 *   watchFromResults()  the results screen's "WATCH BEST RUN" button (the
 *                       job's world is still there; the report comes back after)
 *   watchFromMenu(job)  a contract card's "WATCH BEST RUN" (builds that
 *                       route's world first, then goes back to the menu)
 *
 * Game.update hands the whole frame to update() while `active` is true.
 * It also records the "stones down" flags of the run being played
 * (recordSample), which JobResults saves with a new best ghost.
 */

import * as THREE from 'three';
import type { Game } from '../Game';
import type { CameraAngle } from '../core/CameraController';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import { loadGhost, loadGhostGrinding, ghostAt, GHOST_STEP } from '../game/meta';
import type { JobDefinition } from '../ui/JobSelect';
import { fadeOut, fadeIn, showLoading, setLoadingProgress } from '../ui/ScreenFade';
import { clock } from '../ui/format';

/** Hold SHIFT to watch this many times faster */
const FAST = 4;

export class GhostReplay {
  /** True while a replay is playing (Game.update hands it every frame) */
  active = false;

  private samples: number[] = [];
  private grinding: string | null = null;
  private t = 0;
  private lastPos = 0;
  private prevAngle: CameraAngle = 'chase';
  private done: (() => void) | null = null;
  private bar: HTMLElement | null = null;
  private barText: HTMLElement | null = null;
  /** "Stones down" flags of the run being played right now ('1'/'0' per ghost sample) */
  private recording: string[] = [];

  // Scratch vectors for placing the cars (no garbage each frame)
  private _fwd = new THREE.Vector3();
  private _right = new THREE.Vector3();
  private _up = new THREE.Vector3();
  private _m = new THREE.Matrix4();
  private static readonly WORLD_UP = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {}

  // ---- Recording (while a job is played) ----

  /** A new run starts */
  resetRecording(): void { this.recording = []; }
  /** One ghost sample was taken (every GHOST_STEP s): were the stones down? */
  recordSample(grinding: boolean): void { this.recording.push(grinding ? '1' : '0'); }
  /** This run's flags, to save alongside its ghost */
  get recordedGrinding(): string { return this.recording.join(''); }

  // ---- Watching ----

  /** From the results screen: the job's world is still built. Resolves when it ends. */
  watchFromResults(): Promise<void> {
    const job = this.game.currentJob;
    if (!job || !this.begin(job.id)) return Promise.resolve();
    return new Promise((resolve) => { this.done = resolve; });
  }

  /** From a contract card: build that route, replay, then back to the menu */
  watchFromMenu(job: JobDefinition): void {
    const g = this.game;
    if (!loadGhost(job.id)) { g.startJobSelect(); return; }
    g.loading = true; // the game waits while the world is built
    void fadeOut(200).then(() => {
      showLoading(`Best run · ${job.name}`);
      setLoadingProgress(0.1);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        g.currentJob = job;
        g.world.buildWorld(job);
        g.hud.startJob(job);
        g.moments.startJob(job);
        g.engine.prewarm();
        const started = performance.now();
        const wait = () => {
          const t = performance.now() - started;
          setLoadingProgress(0.3 + 0.6 * Math.min(1, t / 1500));
          if ((g.engine.isCompiling || !g.hudReady) && t < 20000) { requestAnimationFrame(wait); return; }
          setLoadingProgress(1);
          g.loading = false;
          this.done = () => g.startJobSelect();
          if (!this.begin(job.id)) this.finish();
          void fadeIn(400);
        };
        requestAnimationFrame(wait);
      }));
    });
  }

  /** Start playing the stored ghost of this job. @returns false if there isn't one */
  private begin(jobId: string): boolean {
    const g = this.game;
    const samples = loadGhost(jobId);
    if (!samples || samples.length < 2 || !g.world.track) return false;
    this.samples = samples;
    this.grinding = loadGhostGrinding(jobId);
    this.t = 0;
    this.lastPos = this.positionAt(0);
    this.prevAngle = g.camera.angle;
    g.camera.angle = 'director';
    g.camera.directorCut();
    g.hud.setCinematic(true); // hide the gameplay HUD
    this.showBar(true);
    this.active = true;
    return true;
  }

  /** Track distance (m) of the ghost at `t` seconds */
  private positionAt(t: number): number {
    const g = this.game;
    const from = g.track.sectionOffset;
    const to = from + g.sectionCount * GAME_SECTION_LENGTH;
    return from + ghostAt(this.samples, t) * (to - from);
  }

  /** Every frame while watching */
  update(dt: number): void {
    const g = this.game;
    if (g.input.wasKeyPressed('escape')) { this.finish(); return; }
    const rate = g.input.isKeyDown('shift') ? FAST : 1;
    this.t += dt * rate;
    const total = (this.samples.length - 1) * GHOST_STEP;
    if (this.t > total + 1.5) { this.finish(); return; }

    // Drive the consist along the stored positions
    const pos = this.positionAt(this.t);
    const speed = (pos - this.lastPos) / Math.max(1e-4, dt);
    this.lastPos = pos;
    g.grinderPosition = pos;
    g.grinderSpeed = speed;
    this.placeCars(pos);
    // Stones down where you were grinding (if this ghost stored it)
    const i = Math.min(this.samples.length - 1, Math.floor(this.t / GHOST_STEP));
    const grinding = this.grinding?.[i] === '1' && Math.abs(speed) < 4;
    g.isGrinding = grinding;
    g.grinder.setGrinding(grinding);
    g.grindEffects.setState(g.track, pos, grinding, grinding ? 60 : 0, speed < 0 ? -1 : 1);
    if (g.audioReady) {
      if (grinding) g.audio.startGrinding(0.6, 0.4, false); else g.audio.stopGrinding();
    }

    // The world around it
    g.world.trackDetail?.update(pos);
    g.world.bystanders?.update(dt, pos - 50, pos + 76);
    g.camera.update(dt, g.track, pos, speed);
    g.world.updateAtmosphere(dt);
    g.grindEffects.update(dt);
    g.grinder.update(dt, g.dayNight.darkness);
    g.track.updateSegments(dt);

    if (this.barText) {
      this.barText.textContent = `BEST RUN · ${clock(this.t)} / ${clock(total)}${rate > 1 ? '  ·  ×4' : ''}`;
    }
  }

  /** Stop watching and put things back */
  private finish(): void {
    const g = this.game;
    this.active = false;
    g.isGrinding = false;
    g.grinderSpeed = 0;
    g.grinder.setGrinding(false);
    g.grindEffects.stop();
    if (g.audioReady) g.audio.stopGrinding();
    g.camera.angle = this.prevAngle;
    this.showBar(false);
    const done = this.done;
    this.done = null;
    done?.();
  }

  /** Each grinding car sits on the track between its two bogies */
  private placeCars(pos: number): void {
    const g = this.game;
    const clamp = (d: number) => Math.max(0.1, Math.min(g.trackLength - 0.1, d));
    g.grinder.group.position.set(0, 0, 0);
    g.grinder.group.quaternion.identity();
    for (const car of g.grinder.cars) {
      const front = g.track.getTrackPoint(clamp(pos + car.offset + car.halfLength));
      const rear = g.track.getTrackPoint(clamp(pos + car.offset - car.halfLength));
      car.group.position.lerpVectors(rear.position, front.position, 0.5);
      const fwd = this._fwd.subVectors(front.position, rear.position).normalize();
      const right = this._right.crossVectors(GhostReplay.WORLD_UP, fwd).normalize();
      const up = this._up.crossVectors(fwd, right).normalize();
      car.group.quaternion.setFromRotationMatrix(this._m.makeBasis(right, up, fwd));
    }
  }

  /** The strip at the bottom: what this is, the time, how to leave */
  private showBar(on: boolean): void {
    if (!this.bar) {
      const bar = document.createElement('div');
      bar.id = 'ghost-replay-bar';
      bar.className = 'ui-panel';
      bar.style.cssText = `position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 60;
        display: none; gap: 14px; align-items: center; padding: 8px 14px; font-family: var(--ui-font);
        font-size: 12px; color: #cfe8ff; letter-spacing: 1px; white-space: nowrap;`;
      this.barText = document.createElement('span');
      const hint = document.createElement('span');
      hint.style.color = '#888';
      hint.textContent = 'HOLD SHIFT ×4 · ESC TO EXIT';
      const exit = document.createElement('button');
      exit.textContent = '✕ EXIT';
      exit.style.cssText = `background: transparent; color: #cfe8ff; border: 1px solid #cfe8ff;
        font-family: inherit; font-size: 11px; padding: 4px 10px; cursor: pointer;`;
      exit.addEventListener('click', () => { if (this.active) this.finish(); });
      bar.append(this.barText, hint, exit);
      document.body.appendChild(bar);
      this.bar = bar;
    }
    this.bar.style.display = on ? 'flex' : 'none';
  }
}
