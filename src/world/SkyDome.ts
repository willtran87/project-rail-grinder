/**
 * SkyDome - The whole sky: gradient, sun or moon, stars and clouds.
 *
 * A huge inverted sphere drawn behind everything with one shader:
 *   - a three-colour gradient: horizon → middle → overhead. (Three, not two:
 *     a sunset is orange, then pink, then violet. Two colours can only make
 *     a muddy blend.)
 *   - a sun disc + soft glow in the sun's direction (brighter than white,
 *     so the bloom pass makes it glow)
 *   - twinkling stars that fade in at night
 *   - puffy, flat-bottomed clouds in two layers that drift with the wind, lit
 *     on top and shaded underneath in the colours of the time of day
 *   - a grey overcast lid that slides in with bad weather
 *
 * The clouds are painted once, in code, into a small texture (see
 * paintClouds). The shader only looks them up, so they cost next to nothing.
 *
 * DayNightCycle drives the colours; the dome follows the camera so it
 * always looks infinitely far away.
 */

import * as THREE from 'three';

const vertexShader = /* glsl */ `
  varying vec3 vDir;
  void main() {
    // Direction from the dome centre — position is already a unit-ish direction
    vDir = normalize(position);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_Position.z = gl_Position.w; // push to the far plane: always behind everything
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uMid;
  uniform vec3 uHorizon;
  uniform vec3 uGround;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunSize;    // angular size of the disc (cosine threshold)
  uniform float uSunGlow;    // strength of the halo around the sun
  uniform float uStars;      // 0 = no stars, 1 = full night sky
  uniform float uTime;
  uniform sampler2D tClouds; // r: thickness, g: light on it, b: soft noise
  uniform vec3 uCloudLit;    // sunny tops
  uniform vec3 uCloudShade;  // shaded undersides
  uniform float uCover;      // 0 = clear sky, 1 = lots of cloud
  uniform float uOvercast;   // 0..1: the grey lid of a rainy day
  varying vec3 vDir;

  // Cheap 3D hash for star placement
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  // One layer of clouds over the sky colour. q = position in the texture.
  vec3 cloudLayer(vec3 sky, vec2 q, float haze, float sunward) {
    if (q.y <= 0.0 || q.y >= 1.0) return sky;
    vec3 t = texture2D(tClouds, q).rgb;
    float edge = mix(0.8, 0.2, uCover);
    float a = smoothstep(edge, edge + 0.07, t.r);
    // Light in four clean steps, like paint, not a smooth airbrush
    float lit = floor(t.g * 4.0 + 0.5) / 4.0;
    vec3 c = mix(uCloudShade, uCloudLit, lit);
    // Thin edges facing the sun light up (the silver lining)
    c += uSunColor * sunward * (1.0 - smoothstep(edge, edge + 0.3, t.r)) * 0.55;
    c = mix(c, uHorizon, haze);
    return mix(sky, c, a * (1.0 - haze * 0.35));
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;
    float cosAng = dot(dir, normalize(uSunDir));
    float sunward = pow(max(cosAng, 0.0), 6.0) * uSunGlow;

    // Gradient: horizon → middle → overhead
    vec3 sky = mix(uHorizon, uMid, smoothstep(0.0, 0.2, h));
    sky = mix(sky, uZenith, smoothstep(0.1, 0.75, h));
    // The side away from the sun is a little cooler near the horizon
    sky = mix(sky, uMid, (0.5 - 0.5 * cosAng) * 0.3 * (1.0 - smoothstep(0.0, 0.25, abs(h))));

    // Stars: sparse bright cells, twinkling slowly; only above the horizon
    if (uStars > 0.0 && h > 0.0) {
      vec3 cell = floor(dir * 220.0);
      float r = hash(cell);
      if (r > 0.9965) {
        float twinkle = 0.6 + 0.4 * sin(uTime * (1.0 + r * 4.0) + r * 50.0);
        sky += vec3(0.9, 0.95, 1.0) * twinkle * uStars * smoothstep(0.0, 0.25, h) * 0.75; // (below the bloom threshold: crisp single-pixel stars)
      }
    }

    // Sun: hard-ish disc + wide soft halo, plus a warm horizon glow toward it
    float disc = smoothstep(uSunSize, uSunSize + 0.0006, cosAng);
    float halo = pow(max(cosAng, 0.0), 40.0) * 0.55 + pow(max(cosAng, 0.0), 8.0) * 0.3;
    float horizonGlow = pow(max(cosAng, 0.0), 3.0) * (1.0 - smoothstep(0.0, 0.45, abs(h))) * 0.45;
    sky += uSunColor * (halo + horizonGlow) * uSunGlow;
    sky = mix(sky, uSunColor * 3.0, disc * (1.0 - uOvercast)); // > 1.0 so bloom picks it up

    // Clouds: wrapped round the sky like a cylinder. A far layer, small and
    // hazy, low over the horizon; then a near layer, big and crisp
    float turn = atan(dir.x, dir.z) / 3.14159265;  // -1..1 all the way round
    float up = h / 0.62;
    if (h > 0.0) {
      sky = cloudLayer(sky, vec2(turn * 2.0 + uTime * 0.0004 + 0.31, up * 2.6 - 0.03), 0.45, sunward);
      sky = cloudLayer(sky, vec2(turn + uTime * 0.0009, up), 0.06 + 0.4 * (1.0 - smoothstep(0.0, 0.3, h)), sunward);
      // Overcast: a soft grey lid with darker bellies
      if (uOvercast > 0.001) {
        float belly = texture2D(tClouds, vec2(turn * 1.0 + uTime * 0.0015, up * 0.9)).b * 0.6
                    + texture2D(tClouds, vec2(turn * 3.0 - uTime * 0.002, up * 2.3 + 0.4)).b * 0.4;
        vec3 lid = mix(uCloudShade, uCloudLit, smoothstep(0.25, 0.8, belly));
        lid = mix(uHorizon, lid, smoothstep(0.0, 0.3, h));
        sky = mix(sky, lid, uOvercast);
      }
    }

    // Below the horizon (seen past the edge of the land): hazy ground colour
    sky = mix(sky, mix(uHorizon, uGround, 0.35), smoothstep(0.0, -0.12, h));

    gl_FragColor = vec4(sky, 1.0);
  }
`;

/** Cloud texture size. It wraps round half the sky, then repeats behind you. */
const CLOUD_W = 1024;
const CLOUD_H = 256;

/** Repeatable random numbers, so the sky looks the same every time you play */
function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Paint the clouds: each cloud is a heap of overlapping balls standing on a
 * flat base, biggest in the middle. Per pixel we keep the ball nearest to the
 * viewer and shade it like a real ball lit from above, which gives the lumpy
 * cauliflower look. Stored as three separate pictures in one texture:
 *   red    how solid the cloud is (soft edge, so the shader can cut it crisp)
 *   green  how much light falls on it
 *   blue   soft wavy noise, for the overcast sky
 */
function paintClouds(): THREE.DataTexture {
  const rnd = mulberry(20260);
  const W = CLOUD_W, H = CLOUD_H;
  const solid = new Float32Array(W * H);
  const light = new Float32Array(W * H);
  const front = new Float32Array(W * H).fill(-1e9);

  const ball = (cx: number, cy: number, r: number, base: number, top: number, thick: number) => {
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
      // Flat bottom: fade out within a few pixels of the base line
      const cut = Math.max(0, Math.min(1, (y - base) / 5));
      if (cut <= 0) continue;
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        const dx = (x - cx) / r, dy = (y - cy) / r;
        const d2 = dx * dx + dy * dy;
        if (d2 >= 1) continue;
        const nz = Math.sqrt(1 - d2);
        const k = y * W + ((x % W) + W) % W; // wraps round, so there is no seam
        solid[k] = Math.max(solid[k], Math.min(1, nz * 1.25) * cut * thick);
        const depth = nz * r;
        if (depth > front[k]) {
          front[k] = depth;
          // Lit from above and a little from the side, darker toward the base
          const ballLight = Math.max(0, dy * 0.72 + dx * 0.25 + nz * 0.42);
          const rise = Math.max(0, Math.min(1, (y - base) / Math.max(1, top - base)));
          light[k] = Math.min(1, ballLight * 0.7 + rise * 0.55);
        }
      }
    }
  };

  // Clouds from high (big) to low (small and flat, further away)
  const CLOUDS = 26;
  for (let i = 0; i < CLOUDS; i++) {
    const level = rnd();
    // Thin clouds only show up as the sky fills in (see uCover): on a clear
    // day you get the few thick ones
    const thick = i % 3 === 0 ? 1 : 0.3 + rnd() * 0.25;
    const size = 0.45 + level * 0.9 + rnd() * 0.35;
    const cx = (i + rnd() * 0.8) * (W / CLOUDS);
    const base = 14 + level * 150 + rnd() * 14;
    const half = 34 * size + rnd() * 26 * size;       // half the cloud's width
    const tall = 26 * size;
    const n = Math.round(9 + half * 0.3);
    for (let b = 0; b < n; b++) {
      const t = (b / (n - 1)) * 2 - 1;                // -1..1 across the cloud
      const hump = Math.pow(1 - t * t, 0.7);          // tall in the middle
      const r = (5 + 13 * hump * (0.6 + rnd() * 0.6)) * size;
      const lift = rnd() * tall * hump * 0.95;
      ball(cx + t * half + (rnd() - 0.5) * 8, base + r * 0.35 + lift, r, base, base + tall * 1.5, thick);
    }
  }

  // Soft noise that repeats sideways, in three sizes
  const noise = (x: number, y: number, cells: number, seed: number): number => {
    const h = (ix: number, iy: number) => {
      let v = Math.imul(((ix % cells) + cells) % cells, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2246822519);
      v = Math.imul(v ^ (v >>> 13), 1274126177);
      return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
    };
    const ix = Math.floor(x), iy = Math.floor(y);
    let fx = x - ix, fy = y - iy;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };

  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = y * W + x;
      const n = noise((x / W) * 8, (y / H) * 7, 8, 1) * 0.55 + noise((x / W) * 20, (y / H) * 16, 20, 2) * 0.3
        + noise((x / W) * 48, (y / H) * 34, 48, 3) * 0.15;
      data[k * 4] = solid[k] * 255;
      data[k * 4 + 1] = light[k] * 255;
      data[k * 4 + 2] = n * 255;
      data[k * 4 + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, W, H);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export class SkyDome {
  readonly mesh: THREE.Mesh;
  readonly uniforms: {
    uZenith: { value: THREE.Color };
    uMid: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uGround: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSunSize: { value: number };
    uSunGlow: { value: number };
    uStars: { value: number };
    uTime: { value: number };
    tClouds: { value: THREE.Texture };
    uCloudLit: { value: THREE.Color };
    uCloudShade: { value: THREE.Color };
    uCover: { value: number };
    uOvercast: { value: number };
  };

  constructor() {
    this.uniforms = {
      uZenith: { value: new THREE.Color(0x2a6ab8) },
      uMid: { value: new THREE.Color(0x6fb0e4) },
      uHorizon: { value: new THREE.Color(0xa8ddf0) },
      uGround: { value: new THREE.Color(0x40503a) },
      uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
      uSunColor: { value: new THREE.Color(0xfff2d8) },
      uSunSize: { value: 0.9992 },
      uSunGlow: { value: 0.5 },
      uStars: { value: 0 },
      uTime: { value: 0 },
      tClouds: { value: paintClouds() },
      uCloudLit: { value: new THREE.Color(0xffffff) },
      uCloudShade: { value: new THREE.Color(0x9fb4d0) },
      uCover: { value: 0.4 },
      uOvercast: { value: 0 },
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader,
      side: THREE.BackSide,   // we're inside the sphere
      depthWrite: false,
      fog: false,
    });

    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000; // draw first
  }

  /** Keep the dome centred on the camera so it never gets closer */
  update(dt: number, cameraPosition: THREE.Vector3): void {
    this.mesh.position.copy(cameraPosition);
    this.uniforms.uTime.value += dt;
  }
}
