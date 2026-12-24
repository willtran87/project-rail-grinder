/**
 * HudController - everything drawn on top of the 3D view during a job.
 *
 * What it owns: the cached HUD elements, the event pill text, the card queue
 * (new damage kinds, lessons), the coach and its callouts, sound captions,
 * the loading tip, the combo pill / glow / vignette elements, and since
 * round 4:
 *   - the context PROMPT BAR (ui/PromptBar: only the keys that matter now)
 *   - the HUD LAYERS (hudLayers.ts: a new player sees a few readouts, more
 *     appear as each lesson introduces them)
 *   - the NEXT pill and the NEXT flag in the 3D world (NextMarker.ts)
 *   - the route's accent colour (ui/routeAccent.ts)
 *   - when each revenue train was delayed (for the results screen's reasons)
 *
 * What it does:
 *   - updateHUD / updateStonePanel: section count, accuracy, stone angle,
 *     pressure, speed and heat readouts, bonus money
 *   - angleTick: the small mark that blinks beside ANGLE on each degree click
 *   - updateComboHud, flashVignette, updateFeel (music intensity, combo glow,
 *     controller heat pulse, close-call letterbox)
 *   - setEvent (the event pill), showCard, caption, coachMistake,
 *     showFailureTip, showDefectHint, updateHints
 *   - startJob (layers, accent, reset), setNextTarget
 *   - the loading tip, the pause menu stats, and the cinematic (HUD-free) look
 *
 * setText / setStyle only touch the DOM when a value really changes (writing
 * the same text every frame still makes the browser redo layout work).
 *
 * Note: other modules call game.setEvent() and game.showCard() (not these
 * directly), because the play-test bot wraps the Game's versions to log them.
 */

import type { Game } from '../Game';
import type { RailProfile } from '../rail/RailProfile';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import type { JobDefinition } from '../ui/JobSelect';
import { stoneGrindX, STONE_LIFT_PRESSURE } from '../game/rules';
import { getSettings, onSettingsChange } from '../core/settings';
import { Coach, type Mistake } from '../game/coach';
import { DEFECT_KINDS, CHATTER_PRESSURE } from '../game/defects';
import { jobGrade, OVERHEAT, HOT_CUT } from '../game/scoring';
import { loadStats } from '../game/meta';
import { RAILS } from './JobSession';
import { hudLayersFor, HUD_LAYER_NAMES, type HudLayers } from './hudLayers';
import { NextMarker, NEXT_COLOR } from './NextMarker';
import { PromptBar } from '../ui/PromptBar';
import { keyFor, rebindText } from '../ui/keyGlyphs';
import { leadingIcon } from '../ui/icons';
import { money, feet, clock } from '../ui/format';
import { jargonize, installJargonTooltips } from '../ui/glossary';
import { eventTone } from '../ui/eventTone';
import { applyRouteAccent, DEFAULT_ACCENT } from '../ui/routeAccent';
import { uiSound } from '../audio/uiSound';

/** HUD elements made bigger by Settings → UI size (Game.ts scales the rest) */
const SCALED_IDS = ['prompt-bar', 'tip-line', 'next-pill', 'section-banner', 'kind-card', 'event-pill',
  'toast-box', 'captions', 'goal-line', 'defect-hint'];

/** Show the revenue-train countdown even before its lesson once it's this close (s) */
const DEADLINE_ALWAYS_UNDER = 60;

/**
 * Readouts are written to the page about 15 times a second, all in the same
 * frame (see HudController.setText). Digits that change faster can't be read.
 */
const HUD_WRITE_MS = 64;

type HudStyle = 'color' | 'height' | 'background' | 'fontWeight' | 'display';

export class HudController {
  // Cached DOM elements (avoid per-frame getElementById)
  private angleValue: HTMLElement;
  private pressureValue: HTMLElement;
  private speedValue: HTMLElement;
  private heatValue: HTMLElement;
  private heatFill: HTMLElement;
  private grindDotEl: HTMLElement;
  private grindStatusEl: HTMLElement;
  private leftRailLabel: HTMLElement;
  private rightRailLabel: HTMLElement;
  private segmentsEl: HTMLElement;
  private accuracyEl: HTMLElement;
  private angleValueR: HTMLElement;
  private pressureValueR: HTMLElement;
  private moneyEl: HTMLElement | null;
  private nextPillEl: HTMLElement | null;
  private comboEl: HTMLElement | null = null;
  private vignetteEl: HTMLElement | null = null;
  private comboGlowEl: HTMLElement | null = null;
  private replayBarsEl: HTMLElement | null = null;

  /** Text in the event pill right now ('' = hidden) */
  eventText = '';
  /** Card at the top right: busy until this time (performance.now()), and cards waiting */
  cardBusyUntil = 0;
  private cardQueue: (() => void)[] = [];
  private kindCardTimer = 0;
  /** Live coaching that retires tips once learned (game/coach.ts) */
  coach = new Coach();
  private captionTimer = 0;
  private defectHintKey = '-';
  private heatPulse = 0;
  /** Seconds the loading tip has been up (-1 = hidden) */
  loadingTipTime = -1;

  /** The prompt bar: the 2-3 keys that matter right now */
  private promptBar = new PromptBar();
  /** The floating NEXT flag in the world */
  private nextMarker: NextMarker;
  /** The section the NEXT arrow points at (-1 = none), from Game.update */
  nextTarget = -1;
  /** Is the HOT CUT glow on? (only touch the DOM when it changes) */
  private hotCutShown = false;
  /** Which HUD readouts this player sees (see hudLayers.ts) */
  layers: HudLayers = hudLayersFor(99);
  /** This route's accent colour */
  accent = DEFAULT_ACCENT;
  /** Job time (s) at which each revenue train was delayed (results screen) */
  missedAt: number[] = [];
  private missedSeen = 0;

  constructor(private game: Game) {
    this.angleValue = document.getElementById('angle-value')!;
    this.pressureValue = document.getElementById('pressure-value')!;
    this.speedValue = document.getElementById('speed-display')!;
    this.heatValue = document.getElementById('heat-value')!;
    this.heatFill = document.getElementById('heat-fill')!;
    this.grindDotEl = document.getElementById('grind-dot')!;
    this.grindStatusEl = document.getElementById('grind-status')!;
    this.leftRailLabel = document.getElementById('left-rail-label')!;
    this.rightRailLabel = document.getElementById('right-rail-label')!;
    this.segmentsEl = document.getElementById('segments-display')!;
    this.accuracyEl = document.getElementById('accuracy-display')!;
    this.angleValueR = document.getElementById('angle-value-r')!;
    this.pressureValueR = document.getElementById('pressure-value-r')!;
    this.moneyEl = document.getElementById('money-display');
    this.nextPillEl = document.getElementById('next-pill');

    // The NEXT flag is made once and moved around (nothing new is added to
    // the scene mid-job, see "Shader Warm-up" in src/README.md)
    this.nextMarker = new NextMarker(game.engine.scene);
    // Runs every frame (also in photo mode and menus, to hide things there)
    game.engine.onUpdate((dt) => this.tick(dt));

    // Touch screens: prompt-bar buttons (SPRAY, CRUISE …) press virtual keys
    this.promptBar.onAction = (action, down) => game.input.setTouchKey(action, down);
    // Hover a railroad word anywhere for its meaning
    installJargonTooltips();
    // Settings → UI size also scales the HUD pieces made here
    onSettingsChange((s) => {
      for (const id of SCALED_IDS) {
        const el = document.getElementById(id);
        if (el) (el.style as CSSStyleDeclaration & { zoom: string }).zoom = String(s.uiScale);
      }
    });
    // Quiet UI sounds on the pause menu's buttons
    document.querySelectorAll<HTMLButtonElement>('#pause-menu button').forEach((b) => {
      b.addEventListener('mouseenter', () => uiSound('hover'));
      b.addEventListener('click', () => uiSound('click'));
    });
  }

  /**
   * Set a readout's text / style. Call it as often as you like: the newest
   * value is kept, and written to the page with all the others a few times a
   * second (writeReadouts), and only if it really changed.
   *
   * Why not straight away: any change to the page makes the browser redo
   * style, layout and painting for that frame, and first wait until the
   * previous frame has been handed over. With the speed or the distance
   * ticking over in nearly every frame, that cost 1-3 ms of each one.
   */
  setText(el: HTMLElement, text: string): void {
    this.newText.set(el, text);
  }
  setStyle(el: HTMLElement, prop: HudStyle, value: string): void {
    let styles = this.newStyle.get(el);
    if (!styles) this.newStyle.set(el, styles = {});
    styles[prop] = value;
  }
  private newText = new Map<HTMLElement, string>();
  private newStyle = new Map<HTMLElement, Partial<Record<HudStyle, string>>>();
  private lastWrite = 0;

  /** Every frame: put the waiting readouts on the page, if it's time to */
  private writeReadouts(): void {
    const now = performance.now();
    if (now - this.lastWrite < HUD_WRITE_MS) return;
    this.lastWrite = now;
    for (const [el, text] of this.newText) if (el.textContent !== text) el.textContent = text;
    for (const [el, styles] of this.newStyle) {
      for (const prop in styles) {
        const value = styles[prop as HudStyle]!;
        if (el.style[prop as HudStyle] !== value) el.style[prop as HudStyle] = value;
      }
    }
    this.newText.clear();
    this.newStyle.clear();
  }

  /**
   * A job is starting (Game.rebuildForJob): pick the HUD layers for this
   * player, set the route colour, and forget the last job's NEXT / trains.
   */
  startJob(job: JobDefinition): void {
    const practice = job.id === 'practice';
    this.layers = hudLayersFor(loadStats().jobs, practice);
    // <body class="hud-hide-heat …">: index.html hides those readouts
    for (const name of HUD_LAYER_NAMES) document.body.classList.toggle(`hud-hide-${name}`, !this.layers[name]);
    this.accent = applyRouteAccent(job.region);
    this.missedAt = [];
    this.missedSeen = 0;
    this.nextTarget = -1;
    this.nextMarker.reset();
    this.game.floatingScore.tips.clear();
  }

  /** The section the NEXT arrow points at (Game.update, every frame) */
  setNextTarget(section: number): void {
    this.nextTarget = section;
  }

  /** Is a job being played right now (not paused, menus, cinematics, photos)? */
  private get playing(): boolean {
    const g = this.game;
    return g.gameStarted && !g.jobComplete && !g.inspectionPass && !g.isPaused && !g.photoMode.active
      && !document.body.classList.contains('cinematic');
  }

  /** Every frame: the prompt bar and the NEXT flag (hidden when not playing) */
  private tick(dt: number): void {
    this.writeReadouts();
    const g = this.game;
    const playing = this.playing;
    if (!playing || !g.world.track) {
      this.promptBar.update({ playing: false, grinding: false, speed: 0, onUnfinished: false, nextAhead: Infinity,
        stoneLife: 100, wearOn: false, eventText: '', device: 'keyboard' });
      this.nextMarker.update(dt, g.world.track, -1, 0, false, NEXT_COLOR);
      return;
    }
    const s = g.session;
    const pos = g.grinderPosition;
    const sec = g.track.getSectionIndex(pos);
    const onUnfinished = sec >= 0 && !s.segmentCompleted[sec];
    // Distance to the start of the nearest unfinished section ahead…
    let nextAhead = Infinity;
    for (let i = Math.max(0, sec + 1); i < g.sectionCount; i++) {
      if (!s.segmentCompleted[i]) { nextAhead = g.track.sectionOffset + i * GAME_SECTION_LENGTH - pos; break; }
    }
    // …or to the one the player chose on the track map (#44; negative = behind)
    let nextBehind = false;
    if (g.trackMap.chosenTarget >= 0 && this.nextTarget === g.trackMap.chosenTarget && sec !== this.nextTarget) {
      nextAhead = g.track.sectionOffset + this.nextTarget * GAME_SECTION_LENGTH - pos;
      if (nextAhead < 0) { nextBehind = true; nextAhead = Math.abs(nextAhead); }
    }
    // "Turn around for another pass" (Backspace): GrindingController knows
    // when that leads somewhere useful
    const turnUseful = g.grinding.turnUseful;
    g.guidedTutorial.device = g.input.lastDevice;
    // A hint or the guided tutorial is already telling you what to press
    this.promptBar.hiddenBy = g.hints.showing || g.guidedTutorial.active;
    this.promptBar.update({
      // (while the train turns around the stones are up, but you're still grinding)
      playing, grinding: g.isGrinding || g.grinding.turning, speed: g.grinderSpeed, onUnfinished, nextAhead, nextBehind, turnUseful,
      stoneLife: g.stoneLife, wearOn: s.features.wearAndHold, eventText: this.eventText, device: g.input.lastDevice,
    });
    this.nextMarker.update(dt, g.track, this.nextTarget, pos, true, NEXT_COLOR);
  }

  /** Sections done, accuracy under the grinder, bonus money, NEXT pill, trains */
  updateHUD(): void {
    const g = this.game;
    const visIdx = g.track.getSegmentIndex(g.grinderPosition);
    const profL = g.track.getProfile(visIdx, 'left');
    const profR = g.track.getProfile(visIdx, 'right');
    const accL = profL.compare(g.targetProfile).withinTolerance;
    const accR = profR.compare(g.targetProfile).withinTolerance;
    const accuracy = (Math.min(accL, accR) * 100).toFixed(0);
    const completedSegs = g.session.completedCount;

    // Compact progress display (cached elements)
    this.setText(this.segmentsEl, `${completedSegs}/${g.sectionCount}`);
    this.setText(this.accuracyEl, `${accuracy}%`);
    this.setStyle(this.accuracyEl, 'color', Number(accuracy) > 80 ? 'var(--ui-green)' :
      Number(accuracy) > 50 ? 'var(--ui-accent)' : 'var(--ui-red)');
    // Bonus money earned so far this job (fines take it down)
    if (this.moneyEl) {
      const bonus = g.session.jobBonus;
      this.setText(this.moneyEl, bonus ? money(bonus, true) : '$0');
      this.setStyle(this.moneyEl, 'color', bonus < 0 ? 'var(--ui-red)' : '#ffd84a');
    }

    // Revenue trains: remember when each one was delayed (results screen
    // explains the lost stars), and show the countdown when it's close even
    // before the lesson that introduces it
    while (this.missedSeen < g.deadline.missedWindows) { this.missedSeen++; this.missedAt.push(g.playTime); }
    const left = g.deadline.secondsLeft;
    document.body.classList.toggle('hud-force-deadline', left !== null && left < DEADLINE_ALWAYS_UNDER);

    this.updateNextPill();
  }

  /** "NEXT ▶ SECTION 3 · 130 ft": where to go, while you're not on work */
  private updateNextPill(): void {
    const el = this.nextPillEl;
    if (!el) return;
    const g = this.game;
    const pos = g.grinderPosition;
    const n = this.nextTarget;
    const start = g.track.sectionOffset + n * GAME_SECTION_LENGTH;
    // Hidden when there's nowhere to go, or you're at / on that section
    const there = n >= 0 && pos >= start - 3 && pos < start + GAME_SECTION_LENGTH;
    if (n < 0 || there) { this.setStyle(el, 'display', 'none'); return; }
    const ahead = start - pos;
    const dist = feet(Math.abs(ahead));
    this.setText(el, `NEXT ${ahead >= 0 ? '▶' : '◀'} SECTION ${n + 1} of ${g.sectionCount} · ${dist}`);
    this.setStyle(el, 'display', 'block');
  }

  /** Stone angle / pressure for both rails, speed, heat and grinding status */
  updateStonePanel(): void {
    const g = this.game;
    // Always show both rails
    this.setText(this.angleValue, `${g.stoneAngle.left.toFixed(0)}°`);
    const psi = (p: number) => (p < STONE_LIFT_PRESSURE ? 'UP' : `${p.toFixed(0)}%`);
    this.setText(this.pressureValue, psi(g.stonePressure.left));
    this.setText(this.angleValueR, `${g.stoneAngle.right.toFixed(0)}°`);
    this.setText(this.pressureValueR, psi(g.stonePressure.right));

    const speedMph = Math.abs(g.grinderSpeed * 2.237);
    this.setText(this.speedValue, speedMph.toFixed(1));

    this.setText(this.heatValue, `${g.stoneHeat.toFixed(0)}%`);
    this.setStyle(this.heatFill, 'height', `${g.stoneHeat.toFixed(0)}%`); // (the gauge is 56 px tall: 1% is half a pixel)
    this.setStyle(this.heatFill, 'background', g.stoneHeat > 80 ? 'var(--ui-red)' :
      g.stoneHeat > 60 ? 'var(--ui-accent)' : 'var(--ui-green)');
    // Hot cut sweet spot (#50): the 60-80% band glows hard and "HOT CUT"
    // shows while you're grinding inside it (styles in index.html)
    const hotCut = g.isGrinding && g.stoneHeat >= HOT_CUT && g.stoneHeat < OVERHEAT;
    if (hotCut !== this.hotCutShown) {
      this.hotCutShown = hotCut;
      document.getElementById('heat-sweet')?.classList.toggle('hot', hotCut);
      document.getElementById('hot-cut-label')?.classList.toggle('on', hotCut);
    }

    // Grind status (cached elements)
    const still = Math.abs(g.grinderSpeed) < 0.1;
    const dotClass = g.isGrinding ? (g.overheatWarning ? 'dot red' : 'dot orange') : still ? 'dot' : 'dot green';
    if (this.grindDotEl.className !== dotClass) this.grindDotEl.className = dotClass;
    this.setText(this.grindStatusEl, g.isGrinding ? (g.overheatWarning ? 'OVERHEAT' : 'GRINDING')
      : g.grinding.turning ? 'TURNING' : g.grinding.cruising ? 'CRUISING' : still ? 'STOPPED' : g.grinderSpeed < 0 ? 'REVERSING' : 'DRIVING');

    // Both rails always active
    this.setStyle(this.leftRailLabel, 'color', 'var(--route-accent)');
    this.setStyle(this.rightRailLabel, 'color', 'var(--route-accent)');
    this.setStyle(this.leftRailLabel, 'fontWeight', '700');
    this.setStyle(this.rightRailLabel, 'fontWeight', '700');
  }

  /** The running blink of each rail's angle tick (cancelled when the next click comes) */
  private angleTickAnim: Partial<Record<'left' | 'right', Animation>> = {};

  /**
   * The angle just clicked over a whole degree (GrindingController, the same
   * moment as the audio tick): blink the little mark beside that rail's
   * ANGLE readout. Green and a bit longer when it lands on the target angle.
   */
  angleTick(rail: 'left' | 'right', onTarget: boolean): void {
    const el = document.getElementById(rail === 'left' ? 'angle-tick' : 'angle-tick-r');
    if (!el || !el.animate) return;
    // A fast sweep clicks every frame: restart the blink rather than stack them
    this.angleTickAnim[rail]?.cancel();
    el.style.background = onTarget ? 'var(--ui-green)' : '#fff';
    this.angleTickAnim[rail] = el.animate(
      [{ opacity: 1, transform: 'scaleY(1.2)' }, { opacity: 0, transform: 'scaleY(0.6)' }],
      { duration: onTarget ? 360 : 140, easing: 'ease-out' });
  }

  /** Combo pill in the HUD: hidden until there's a streak worth showing */
  updateComboHud(): void {
    const s = this.game.session;
    const el = this.comboEl ??= document.getElementById('combo-pill');
    if (!el) return;
    const n = s.combo.count;
    if (n < 2) { el.style.opacity = '0'; return; }
    el.style.opacity = '1';
    el.textContent = `COMBO ${n}  ×${s.combo.multiplier.toFixed(2).replace(/\.?0+$/, '')}${s.savers.savers ? `  · ${s.savers.savers} SAVER${s.savers.savers > 1 ? 'S' : ''}` : ''}`;
    el.dataset.text = el.textContent; // (for its "in the groove" glow: index.html)
    el.style.color = n >= 5 ? '#ff66ff' : '#ffaa00';
    // little pop (transform only: cheap)
    el.animate([{ transform: 'translateX(-50%) scale(1.25)' }, { transform: 'translateX(-50%) scale(1)' }], { duration: 220 });
  }

  /** Brief red flash around the screen edge: you cut below the target */
  flashVignette(): void {
    if (getSettings().reducedFlashing) return;
    const el = this.vignetteEl ??= document.getElementById('overgrind-vignette');
    if (!el) return;
    el.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 450, easing: 'ease-out' });
  }

  /**
   * Feel, every frame of play: the music follows what you're doing, the combo
   * shows in the sparks / grind sound / warm screen edges, and the controller
   * warns before the stones overheat.
   */
  updateFeel(dt: number): void {
    const g = this.game;
    const n = g.session.combo.count;
    // Letterbox while the close-call replay runs
    const bars = this.replayBarsEl ??= document.getElementById('replay-bars');
    const showBars = g.camera.replaying ? 'block' : 'none';
    if (bars && bars.style.display !== showBars) bars.style.display = showBars;
    const music = g.audio.music;
    if (music && g.audioReady) {
      music.setIntensity(!g.isGrinding && Math.abs(g.grinderSpeed) < 0.1 && n < 3 ? 1
        : !g.isGrinding ? (n >= 3 ? 2 : 1) : n >= 5 ? 4 : n >= 3 ? 3 : 2);
      music.update();
    }
    const boost = Math.min(1, Math.max(0, (n - 1) / 6));
    g.grindEffects.comboBoost = boost;
    g.audio.comboLift = boost;
    const glow = this.comboGlowEl ??= document.getElementById('combo-glow');
    const want = getSettings().reducedFlashing || !this.layers.combo ? 0 : boost * (g.isGrinding ? 0.85 : 0.4);
    if (glow && Math.abs(Number(glow.style.opacity || 0) - want) > 0.03) glow.style.opacity = want.toFixed(2);
    // Heat warning: a light pulse in the hands as the stones near the red
    if (g.isGrinding && g.stoneHeat > 72 && g.stoneHeat < OVERHEAT && getSettings().rumble) {
      this.heatPulse -= dt;
      if (this.heatPulse <= 0) { this.heatPulse = 0.55; g.input.rumble(0.25, 0.05, 90); }
    }
  }

  /**
   * The event pill (job events). Use game.setEvent(), which calls this.
   * The text keeps its default key letters in `eventText` (the prompt bar and
   * the play-test read it); on screen the keys follow the player's keymap and
   * the leading emoji becomes a line icon.
   */
  setEvent(text: string): void {
    if (text === this.eventText) return;
    this.eventText = text;
    const el = document.getElementById('event-pill');
    if (!el) return;
    if (text) {
      const { icon, text: rest } = leadingIcon(text);
      const esc = rebindText(rest, this.game.input.lastDevice)
        .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
      el.innerHTML = `${icon}<span>${jargonize(esc)}</span>`;
      el.className = eventTone(text); // red only when it's urgent
    }
    el.style.opacity = text ? '1' : '0';
  }

  /** The card at the top right: new damage kinds and staged-tutorial lessons. Use game.showCard(). */
  showCard(kicker: string, title: string, bodyHTML: string, seconds: number): void {
    // One at a time: if a card is up, wait for it to go (and come back through
    // game.showCard, as it always did, so the play-test bot sees it)
    if (this.cardBusyUntil > performance.now()) {
      this.cardQueue.push(() => this.game.showCard(kicker, title, bodyHTML, seconds));
      return;
    }
    this.cardBusyUntil = performance.now() + seconds * 1000 + 500;
    setTimeout(() => this.cardQueue.shift()?.(), seconds * 1000 + 600);
    // The radio shares this corner: it waits until the card has gone
    this.game.radioDispatch.holdFor(seconds * 1000 + 600);
    const card = document.getElementById('kind-card');
    if (!card) return;
    card.innerHTML = `<div class="card-kicker">${kicker}</div>
      <div class="card-title">${title}</div>
      <div class="card-body">${jargonize(rebindText(bodyHTML, this.game.input.lastDevice))}</div>`;
    card.style.opacity = '1';
    clearTimeout(this.kindCardTimer);
    this.kindCardTimer = window.setTimeout(() => { card.style.opacity = '0'; }, seconds * 1000);
  }

  /** After an over-grind: the coach says what went wrong (until you've learned it) */
  showFailureTip(rail: 'left' | 'right', grindX: number, profile: RailProfile): void {
    const g = this.game;
    const p = g.stonePressure[rail];
    const worst = g.worstZonesFor(profile)[0];
    this.coachMistake(p > 70 ? 'pressure' : worst && Math.abs(worst.centerX - grindX) > 4 ? 'offTarget' : g.stoneHeat > 60 ? 'heat' : 'pressure');
  }

  /** A coaching callout for a mistake (if that tip isn't retired): on the side tip line */
  coachMistake(m: Mistake): void {
    const line = this.coach.mistake(m, this.game.playTime);
    if (!line || !getSettings().hints) return;
    this.game.floatingScore.tips.show(rebindText(line, this.game.input.lastDevice), 'COACH', 4.5);
  }

  /** A sound caption (Settings → Sound captions) */
  caption(text: string): void {
    const el = document.getElementById('captions');
    if (!el) return;
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(this.captionTimer);
    this.captionTimer = window.setTimeout(() => { el.style.opacity = '0'; }, 2200);
  }

  /** One line above the profile panels: the kind of damage here and how to grind it */
  showDefectHint(sectionIndex: number): void {
    const s = this.game.session;
    const kind = sectionIndex >= 0 && !s.segmentCompleted[sectionIndex] ? s.sectionKinds[sectionIndex] : undefined;
    const key = kind ?? '';
    if (key === this.defectHintKey) return;
    this.defectHintKey = key;
    // (nothing to say: hide the pill itself too)
    const pill = document.getElementById('defect-hint');
    if (pill) pill.style.visibility = key ? 'visible' : 'hidden';
    const name = document.getElementById('defect-name');
    const tip = document.getElementById('defect-tip');
    if (!name || !tip) return;
    // The damage name is a glossary word: hover it for the definition
    name.innerHTML = kind ? `<span data-term="${kind}">${DEFECT_KINDS[kind].name}</span>` : '';
    tip.textContent = kind ? '— ' + DEFECT_KINDS[kind].tip : '';
  }

  /** Feed the hint system what's going on right now */
  updateHints(dt: number): void {
    const g = this.game;
    const s = g.session;
    const sec = g.track.getSectionIndex(g.grinderPosition);
    const needsWork = sec >= 0 && !s.segmentCompleted[sec];
    let offTarget = false, corrugationHeavy = false;
    if (needsWork) {
      const vi = g.track.getSegmentIndex(g.grinderPosition);
      for (const rail of RAILS) {
        const worst = g.worstZonesFor(g.track.getProfile(vi, rail))[0];
        if (worst && worst.severity > g.targetProfile.tolerance
            && Math.abs(worst.centerX - stoneGrindX(g.stoneAngle[rail])) > 5) offTarget = true;
        if (s.sectionKinds[sec] === 'corrugation' && g.stonePressure[rail] > CHATTER_PRESSURE) corrugationHeavy = true;
      }
    }
    // Long stretch of finished (or no) track before the next job: SHIFT helps
    let fastTravelUseful = false;
    if (!needsWork) {
      const next = s.segmentCompleted.findIndex((d, i) => !d && i > sec);
      const nextDist = next >= 0 ? g.track.sectionOffset + next * GAME_SECTION_LENGTH : Infinity;
      fastTravelUseful = nextDist - g.grinderPosition > 60 && next >= 0;
    }
    // One message at a time: control hints stay quiet while a job event or card is showing
    g.hints.update(dt, {
      playing: !this.eventText && this.cardBusyUntil < performance.now(), grinding: g.isGrinding, speed: g.grinderSpeed, heat: g.stoneHeat,
      offTarget, needsWork, corrugationHeavy, fastTravelUseful,
    }, g.input.lastDevice);
  }

  /** Route name + a tip while a job loads (shaders compiling); fades after */
  showLoadingTip(job: JobDefinition): void {
    const tips = [
      'Listen for the bright <i>tink</i>: your stone is right on the worst spot.',
      'Between 60% and 80% heat the stones cut faster (hot cut). Past 80% they glaze — and your combo is gone.',
      'Corrugation chatters under heavy pressure. Go light and wide.',
      'Head checks are deep and narrow: aim at the gauge corner and lean on it.',
      'Gauge-face wear sits on the very edge: tilt the stone all the way.',
      'Finish a section in one clean pass for a PERFECT PASS bonus.',
      'Three-star sections in a row build a combo that multiplies your bonus pay.',
      'Hover a section on the track map to see what it needs.',
      'Press V for the simple profile display, H for settings and help.',
      'Coarse stones cut fast but cost finish bonus; fine stones pay more for patience.',
      'On a curve the outer rail wears on its gauge face and the inner rail on its crown.',
      'Untouched sections keep wearing as traffic runs — do not leave the worst for last.',
      'Green fill on the profile means your stone is right on the hump. Red means it\'s on good metal.',
      'Follow the NEXT flag: it marks the start of the section to fix next.',
      `The stones cut both ways. Near the end of a section, press <b>${keyFor('backspace', this.game.input.lastDevice)}</b> to grind straight back.`,
    ];
    const route = document.getElementById('loading-route');
    const text = document.getElementById('loading-text');
    const box = document.getElementById('loading-tip');
    if (!route || !text || !box) return;
    route.textContent = job.name.toUpperCase();
    text.innerHTML = jargonize(tips[Math.floor(Math.random() * tips.length)]);
    box.style.opacity = '1';
    this.loadingTipTime = 0;
  }

  /** Fade the loading tip once shaders are compiled and it has been up long enough */
  updateLoadingTip(dt: number): void {
    if (this.loadingTipTime < 0) return;
    this.loadingTipTime += dt;
    // Keep it up while shaders compile, and at least ~2.5 s so it can be read
    if (this.loadingTipTime > 2.5 && !this.game.engine.isCompiling) {
      const box = document.getElementById('loading-tip');
      if (box) box.style.opacity = '0';
      this.loadingTipTime = -1;
    }
  }

  /** The report has its own reading time: hide the loading tip straight away */
  hideLoadingTip(): void {
    const tipBox = document.getElementById('loading-tip');
    if (tipBox) tipBox.style.opacity = '0';
    this.loadingTipTime = -1;
  }

  /** Pause menu: how the job is going */
  fillPauseStats(): void {
    const g = this.game;
    const s = g.session;
    const el = document.getElementById('pause-stats');
    if (!el) return;
    const done = s.completedCount;
    const stars = s.segmentStars.reduce((a, b) => a + (b || 0), 0);
    const est = jobGrade(Math.max(1, Math.round((stars / Math.max(1, done)) * 5 / 3)), s.perfectCount, s.combo.best, g.sectionCount);
    const cell = (k: string, v: string) => `<div><div class="stat-label">${k}</div><div class="stat-value">${v}</div></div>`;
    el.innerHTML = [
      cell('SECTIONS', `${done} / ${g.sectionCount}`),
      cell('TIME', clock(g.playTime)),
      cell('COMBO', `${s.combo.count} (best ${s.combo.best})`),
      cell('BONUS SO FAR', money(s.jobBonus)),
      cell('PERFECT PASSES', String(s.perfectCount)),
      cell('GRADE SO FAR', done ? est : '—'),
    ].join('');
  }

  /** Toggle the HUD-free cinematic look (CSS: body.cinematic in index.html) */
  setCinematic(on: boolean): void {
    this.game.hints?.hideNow();
    document.body.classList.toggle('cinematic', on);
  }
}
