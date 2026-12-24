/**
 * GrindContact - How brightly the point where grindstones meet rail would
 * light its surroundings.
 *
 * Not a real light: GrindEffects adds this into its one grind-area light
 * (every real light costs something on every lit pixel of the whole scene).
 * The glowing contact patches themselves are drawn per stone by
 * SparkSystem.setContactGlow, and the rail shows by itself where it has been
 * ground. (There used to be silver marker plates across the track for that:
 * at sunset they mirrored the sun as a ball of light under the train.)
 */

export class GrindContact {
  /** Brightness right now: flickers while grinding, then fades out */
  intensity = 0;
  private active = false;

  /** The stones are on the rail, pressed down this hard (0..100) */
  setActive(pressure: number): void {
    this.active = true;
    this.intensity = (pressure / 100) * 5 + Math.random() * 2; // flicker
  }

  /** The stones came up */
  setInactive(): void {
    if (!this.active) return;
    this.active = false;
    this.intensity *= 0.5;
  }

  /** Fade out when not grinding (every frame; same speed at any frame rate) */
  update(dt: number): void {
    if (!this.active) this.intensity *= Math.exp(-9.75 * dt);
  }
}
