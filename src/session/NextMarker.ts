/**
 * NextMarker - A small floating flag in the 3D world at the start of the
 * section the track map's NEXT arrow points at (IMPROVEMENTS.md #39), so
 * "where do I go?" has the same answer on the map and in the world.
 *
 * Cheap on purpose: ONE sprite (one draw call) with a tiny canvas texture,
 * made once and moved around. It always faces the camera and keeps the same
 * size on screen (sizeAttenuation off), so it reads from any distance. It's
 * drawn on top of everything (no depth test) so trees can't hide it.
 *
 * HudController creates it and calls update() every frame of play.
 */

import * as THREE from 'three';
import type { RailTrack } from '../rail/RailTrack';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';

/** Height of the flag above the rail head (m) */
const HEIGHT = 3.2;
/** Same orange as the NEXT arrow on the track map, so the two clearly match */
export const NEXT_COLOR = '#ff8800';
/** Hide the flag once the grinder is this close to the section start (m) */
const HIDE_WITHIN = 8;

export class NextMarker {
  private sprite: THREE.Sprite;
  private canvas: HTMLCanvasElement;
  private texture: THREE.CanvasTexture;
  private color = '';
  private time = 0;
  private base = new THREE.Vector3();
  private section = -1;
  private label = '';

  constructor(scene: THREE.Scene) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 96;
    this.canvas.height = 128;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    // depthTest off: nothing hides it. depthWrite ON: the screen's distance
    // haze (done after drawing, from the depth buffer) then treats it as near,
    // instead of fading it to sky colour.
    const material = new THREE.SpriteMaterial({
      map: this.texture, transparent: true, alphaTest: 0.5, depthTest: false, depthWrite: true,
      sizeAttenuation: false, fog: false,
    });
    this.sprite = new THREE.Sprite(material);
    // Anchor at the bottom (the arrow's tip sits over the rail)
    this.sprite.center.set(0.5, 0);
    // Screen size: about 8% of the screen height
    this.sprite.scale.set(0.075, 0.1, 1);
    this.sprite.renderOrder = 999;
    this.sprite.visible = false;
    this.sprite.name = 'next-marker';
    scene.add(this.sprite);
    this.draw(NEXT_COLOR, '');
  }

  /** Paint the flag: a pole, a pennant in the route colour and an arrow down */
  private draw(color: string, label: string): void {
    if (color === this.color && label === this.label) return;
    this.color = color;
    this.label = label;
    const c = this.canvas.getContext('2d')!;
    const w = this.canvas.width, h = this.canvas.height;
    c.clearRect(0, 0, w, h);
    c.lineJoin = 'round';
    // Pennant with "NEXT" and the section number
    c.fillStyle = color;
    c.strokeStyle = 'rgba(0,0,0,0.75)';
    c.lineWidth = 4;
    c.beginPath();
    c.moveTo(18, 8); c.lineTo(88, 8); c.lineTo(76, 30); c.lineTo(88, 52); c.lineTo(18, 52); c.closePath();
    c.stroke(); c.fill();
    c.fillStyle = '#10131a';
    c.font = '700 17px Inter, sans-serif';
    c.textAlign = 'center';
    c.fillText('NEXT', 47, 28);
    c.font = '700 14px Inter, sans-serif';
    c.fillText(label, 47, 46);
    // Pole
    c.fillStyle = '#f2f2f2';
    c.strokeStyle = 'rgba(0,0,0,0.75)';
    c.lineWidth = 3;
    c.strokeRect(14, 6, 5, 92);
    c.fillRect(14, 6, 5, 92);
    // Arrow pointing down at the rail
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(16.5, h - 2); c.lineTo(4, h - 28); c.lineTo(29, h - 28); c.closePath();
    c.lineWidth = 4;
    c.stroke(); c.fill();
    this.texture.needsUpdate = true;
  }

  /**
   * @param track - the current track
   * @param section - the NEXT section (-1 = none)
   * @param grinderPos - where the grinder is (m along the track)
   * @param show - false during cinematics, photo mode, menus
   * @param color - the flag colour (CSS colour; the track map's NEXT orange)
   */
  update(dt: number, track: RailTrack, section: number, grinderPos: number, show: boolean, color: string): void {
    const start = section >= 0 ? track.sectionOffset + section * GAME_SECTION_LENGTH : 0;
    // Hidden when there's nothing to point at, or you're already there
    const there = grinderPos > start - HIDE_WITHIN && grinderPos < start + GAME_SECTION_LENGTH;
    const visible = show && section >= 0 && !there;
    this.sprite.visible = visible;
    if (!visible) return;
    if (section !== this.section) {
      this.section = section;
      const tp = track.getTrackPoint(start);
      this.base.copy(tp.position).addScaledVector(tp.up, HEIGHT);
    }
    this.draw(color, `SEC ${section + 1}`);
    // A gentle bob, so it catches the eye
    this.time += dt;
    this.sprite.position.copy(this.base);
    this.sprite.position.y += Math.sin(this.time * 2.4) * 0.25;
  }

  /** New job: forget the old track's position */
  reset(): void {
    this.section = -1;
    this.sprite.visible = false;
  }
}
