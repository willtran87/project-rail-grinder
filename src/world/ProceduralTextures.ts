/**
 * ProceduralTextures - Generates canvas-based textures at runtime.
 *
 * No external image files needed. Creates the fine detail of the ground:
 * grass and pebbles, or snow. (The train's paint is a shader: see
 * RailGrinder's addPaint.)
 */

import * as THREE from 'three';

/**
 * Create the ground's fine detail: little tufts and pebbles, nearly white.
 * It has no colour of its own. The colour comes from the route
 * (DayNightCycle's REGION_GROUND) and the terrain shader (world/Terrain.ts),
 * and this is multiplied on top, so it only makes spots lighter or darker.
 * Kept low in contrast, so you don't see it repeat.
 */
export function createGroundTexture(width = 512, height = 512): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#dcdcd4';
  ctx.fillRect(0, 0, width, height);

  // Grass, painted as small upright dabs: a dark root with a light tip above it
  for (let i = 0; i < 5200; i++) {
    const x = Math.floor(Math.random() * width);
    const y = Math.floor(Math.random() * height);
    const tall = 1 + Math.floor(Math.random() * 3);
    ctx.fillStyle = `rgba(120,132,96,${0.2 + Math.random() * 0.3})`;
    ctx.fillRect(x, y, 2, 1);
    ctx.fillStyle = `rgba(255,255,236,${0.25 + Math.random() * 0.4})`;
    ctx.fillRect(x, y - tall, 1, tall);
  }
  // A few darker tussocks and pale pebbles
  for (let i = 0; i < 420; i++) {
    const x = Math.floor(Math.random() * width);
    const y = Math.floor(Math.random() * height);
    ctx.fillStyle = i % 4 ? 'rgba(104,118,82,0.35)' : 'rgba(255,250,240,0.6)';
    ctx.fillRect(x, y, i % 4 ? 3 : 2, i % 4 ? 2 : 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter; // crisp dabs up close, like the rest of the pixel art
  tex.anisotropy = 4;                  // and not a smear at a low angle
  tex.repeat.set(32, 32);              // one tile = 25 m
  return tex;
}

/** Snowy ground: soft white drifts with a few tufts of grass poking through */
export function createSnowGroundTexture(width = 512, height = 512): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#e4e9ef';
  ctx.fillRect(0, 0, width, height);

  // Drifts: soft lighter and bluish-shadow blobs
  for (let i = 0; i < 120; i++) {
    const x = Math.random() * width;
    const y = Math.random() * height;
    const r = 10 + Math.random() * 40;
    const shadow = Math.random() < 0.5;
    ctx.fillStyle = shadow ? 'rgba(170,185,210,0.18)' : 'rgba(255,255,255,0.35)';
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.6, Math.random() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // Grass tufts and dirt showing through
  for (let i = 0; i < 240; i++) {
    const x = Math.random() * width;
    const y = Math.random() * height;
    ctx.fillStyle = Math.random() < 0.7 ? 'rgba(150,158,150,0.5)' : 'rgba(160,150,140,0.45)';
    ctx.fillRect(x, y, 1 + Math.random() * 2, 1 + Math.random() * 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.repeat.set(32, 32);
  return tex;
}
