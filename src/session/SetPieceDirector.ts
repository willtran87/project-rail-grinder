/**
 * SetPieceDirector - Plays each route's hand-made moments (IMPROVEMENTS.md #45).
 *
 * The set pieces themselves are data in game/setPieces.ts. When a job
 * starts, this places them on the track (on the tunnel, the bridge, the
 * platform, or a spot like the coast lighthouse). When the front of the
 * consist reaches one:
 *   - a one-line radio call sets the scene
 *   - the sky moves on to the set piece's time of day, if it has one
 *     (only forward: dusk for a sunset bridge)
 *   - camera 6 (the director) cuts to a fresh shot
 *   - a small banner says what it is and what 3 stars there pays
 *   - random events go quiet while you're there (EventDirector.calm)
 * Finish that section with 3 stars and you get the set piece's bonus.
 */

import type { Game } from '../Game';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import { placeSetPieces, type PlacedSetPiece } from '../game/setPieces';
import type { JobDefinition } from '../ui/JobSelect';

/** It starts when the consist's front is this far (m) from the section start */
const TRIGGER_AHEAD = 40;
/** Events stay calm until the grinder is this far past the section's end (m) */
const CALM_AFTER = 30;

export class SetPieceDirector {
  /** This job's set pieces, in track order */
  pieces: PlacedSetPiece[] = [];
  /** Sections whose set piece has started */
  private started = new Set<number>();
  /** Sections whose bonus has been settled (won or not) */
  private settled = new Set<number>();

  constructor(private game: Game) {}

  /**
   * A job's world was just built: place its set pieces.
   * (Needs the world: the tunnel / bridge / platform positions.)
   */
  startJob(job: JobDefinition): void {
    const g = this.game;
    const w = g.world;
    const firstOf = (kinds: string[]): [number, number] | null => {
      const s = w.structures?.list.find((x) => kinds.includes(x.kind));
      return s ? [s.from, s.to] : null;
    };
    const plat = w.bystanders?.platform ?? null;
    this.pieces = placeSetPieces(job.id, {
      trackLength: g.trackLength,
      sectionOffset: g.track.sectionOffset,
      sectionLength: GAME_SECTION_LENGTH,
      sectionCount: g.sectionCount,
      tunnel: firstOf(['tunnel']),
      bridge: firstOf(['truss', 'girder']),
      platform: plat ? [plat.from, plat.to] : null,
    });
    this.started.clear();
    this.settled.clear();
    g.events.calm = false;
  }

  /** The set piece on this section, if any */
  at(section: number): PlacedSetPiece | undefined {
    return this.pieces.find((p) => p.section === section);
  }

  /** Every frame of play */
  update(): void {
    const g = this.game;
    if (!this.pieces.length) { g.events.calm = false; return; }
    const front = g.grinderPosition + 20; // the leading grinding car
    let calm = false;
    for (const p of this.pieces) {
      const start = g.track.sectionOffset + p.section * GAME_SECTION_LENGTH;
      const end = start + GAME_SECTION_LENGTH;
      const near = front > start - TRIGGER_AHEAD && g.grinderPosition < end + CALM_AFTER;
      if (near && !g.session.segmentCompleted[p.section]) calm = true;
      if (near && !this.started.has(p.section) && !g.session.segmentCompleted[p.section]) {
        this.started.add(p.section);
        this.play(p);
      }
    }
    g.events.calm = calm;
  }

  /** The set piece starts */
  private play(p: PlacedSetPiece): void {
    const g = this.game;
    g.radioDispatch.say(p.radio.from, p.radio.text);
    if (p.time) g.dayNight.nudgeTo(p.time);
    g.camera.directorCut();
    // A short line under the action: what this is, and what 3 stars pays
    const money = g.hud.layers.money ? `  ·  3★ HERE: +$${p.bonus}` : '';
    g.floatingScore.show(`★ ${p.title}${money}`, '#ffd84a');
  }

  /**
   * A section was finished (Celebrations calls this). 3 stars on a set
   * piece's section pays its bonus.
   * @returns the banner text for the bonus, or '' if none
   */
  sectionDone(section: number, stars: number, practiced: boolean): string {
    const p = this.at(section);
    if (!p || this.settled.has(section)) return '';
    this.settled.add(section);
    if (stars < 3 || practiced) return '';
    this.game.session.jobBonus += p.bonus;
    return `${p.title}  +$${p.bonus}`;
  }
}
