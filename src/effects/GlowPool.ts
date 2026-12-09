/**
 * GlowPool - The warm pool of spark-light on the ballast under each
 * grinding car.
 *
 * A real light per car would cost something on every lit pixel of the whole
 * scene, so this fakes it: a soft round gradient lying flat on the ballast,
 * drawn with additive blending (it only ever brightens what's under it).
 * All four pools are ONE InstancedMesh = one draw call, and it's hidden
 * completely when nobody is grinding.
 */

import * as THREE from 'three';

/** Pool size on the ground (m): across the track × along it */
const POOL_WIDTH = 5.2;
const POOL_LENGTH = 10.5;
/** Just above the tie tops, so the rails still cover it */
const POOL_Y = -0.2;

/** A soft round white-to-black gradient (no canvas needed) */
function createRadialTexture(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size * 2 - 1, dy = (y + 0.5) / size * 2 - 1;
      const d = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      // bright core, long soft falloff
      const v = Math.pow(1 - d, 2.2);
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = Math.round(v * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export class GlowPool {
  readonly mesh: THREE.InstancedMesh;
  private count: number;
  /** Current brightness of each pool (smoothed) */
  private level: Float32Array;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _s = new THREE.Vector3(POOL_WIDTH, 1, POOL_LENGTH);
  private _p = new THREE.Vector3();
  private _c = new THREE.Color();
  private _basis = new THREE.Matrix4();
  private _up = new THREE.Vector3();
  /** Warm spark colour; the pool brightness multiplies it */
  private warm = new THREE.Color(1.0, 0.45, 0.12);

  constructor(count: number) {
    this.count = count;
    this.level = new Float32Array(count);
    // A 1×1 square lying flat (facing up); each instance is scaled to size
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: createRadialTexture(),
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    // instanceColor carries each pool's brightness
    for (let i = 0; i < count; i++) this.mesh.setColorAt(i, this._c.setRGB(0, 0, 0));
    this.mesh.visible = false;
  }

  /**
   * Place pool `i` under a grinding car and set how bright it should be.
   * @param position - track centre under the car (rail-top height)
   * @param forward  - track direction there
   * @param target   - 0 (off) .. ~2 (very bright)
   */
  set(i: number, position: THREE.Vector3, forward: THREE.Vector3, target: number, dt: number): void {
    // brighten fast, fade a little slower (sparks die out over ~0.5 s)
    const k = Math.min(1, dt * (target > this.level[i] ? 14 : 5));
    this.level[i] += (target - this.level[i]) * k;
    // turn the flat square to follow the track: x = across, z = along
    this._up.set(0, 1, 0);
    this._basis.makeBasis(this._p.crossVectors(this._up, forward).normalize(), this._up, forward);
    this._q.setFromRotationMatrix(this._basis);
    this._p.copy(position); this._p.y += POOL_Y;
    this._m.compose(this._p, this._q, this._s);
    this.mesh.setMatrixAt(i, this._m);
    this.mesh.setColorAt(i, this._c.copy(this.warm).multiplyScalar(this.level[i]));
  }

  /** Fade every pool toward off (not grinding) */
  fade(dt: number): void {
    const k = Math.min(1, dt * 5);
    for (let i = 0; i < this.count; i++) {
      this.level[i] -= this.level[i] * k;
      this.mesh.setColorAt(i, this._c.copy(this.warm).multiplyScalar(this.level[i]));
    }
  }

  /** Upload this frame's changes (and hide the mesh when all pools are dark) */
  commit(): void {
    let on = false;
    for (let i = 0; i < this.count; i++) if (this.level[i] > 0.01) on = true;
    this.mesh.visible = on;
    if (!on) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
