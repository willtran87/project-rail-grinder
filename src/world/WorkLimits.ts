/**
 * WorkLimits - The boards that mark the two ends of your job.
 *
 * The railway goes on past your sections, so something has to say where your
 * bit of it stops. Real work crews are given "limits": a stretch of track
 * that is theirs until the job is done, with a board at each end. The consist
 * never passes them while you work.
 *
 * Posts and faces are one InstancedMesh each: two draw calls.
 */

import * as THREE from 'three';
import type { RailTrack } from '../rail/RailTrack';

/** Left of the track, like the slow-order boards (m from the centre) */
const SIDE = -3.9;
/** How far beyond the ends of the consist's travel the boards stand (m) */
const MARGIN = 4;

let faceTex: THREE.Texture | null = null;

function drawFace(): THREE.Texture {
  if (typeof document === 'undefined') return new THREE.Texture();
  const c = document.createElement('canvas');
  c.width = 160; c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#c4241c';
  ctx.fillRect(0, 0, 160, 128);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 144, 112);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = 'bold 40px sans-serif';
  ctx.fillText('WORK', 80, 58);
  ctx.fillText('LIMIT', 80, 100);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class WorkLimits {
  readonly group = new THREE.Group();

  constructor(track: RailTrack) {
    faceTex ??= drawFace();
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6),
      new THREE.MeshStandardMaterial({ color: 0x9a9a9a, metalness: 0.6, roughness: 0.5 }), 2);
    const faces = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.25, 1),
      new THREE.MeshStandardMaterial({ map: faceTex, emissiveMap: faceTex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.6 }), 4);
    const m = new THREE.Matrix4();
    const turn = new THREE.Matrix4();
    // The tail reaches 50 m behind the start; the nose stops at the far end
    [-50 - MARGIN, track.totalLength + MARGIN].forEach((d, i) => {
      const tp = track.getTrackPoint(d);
      const x = tp.position.x + tp.right.x * SIDE, z = tp.position.z + tp.right.z * SIDE;
      const yaw = Math.atan2(tp.forward.x, tp.forward.z);
      posts.setMatrixAt(i, m.makeTranslation(x, 0.6, z));
      for (const back of [0, 1]) { // readable from both sides
        turn.makeRotationY(yaw + back * Math.PI);
        faces.setMatrixAt(i * 2 + back, m.makeTranslation(0, 0, 0.06).premultiply(turn).premultiply(new THREE.Matrix4().makeTranslation(x, 1.55, z)));
      }
    });
    for (const mesh of [posts, faces]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
    posts.castShadow = true;
    faces.castShadow = true;
  }
}
