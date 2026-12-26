/**
 * Engine - Sets up the Three.js renderer, scene, camera, lighting,
 * and the main animation loop.
 *
 * Uses a pixel art rendering pipeline: the scene is rendered to a
 * low-resolution render target, then upscaled to the screen with
 * nearest-neighbor filtering for crisp, chunky pixels.
 */

import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { castShadowLayer, separateShadowMaterials } from './shadowDepth';
import { ViewFitter } from './inView';
import { drawOnce, warmUpShaders } from './shaderWarmUp';
import { FramePacer } from './framePacing';
import { VIEW_DISTANCE } from './viewDistance';

/** How many times to divide the screen resolution for the pixel look.
 *  3 = each "pixel" is 3x3 screen pixels. Adjust for more/less chunky. */
/**
 * How many screen pixels make one game pixel. At least 2 (mild pixelation,
 * detail readable but stylized); on big screens it grows in whole steps so the
 * game always renders about TARGET_ROWS rows: 1080p → 2, 1440p → 3, 4K → 4.
 * That keeps the same chunky look on every screen and stops a 4K monitor
 * costing four times as much to draw. (Whole numbers only: an uneven scale
 * would make some pixels wider than others.)
 */
const TARGET_ROWS = 540;
export function pixelScaleFor(screenHeight: number): number {
  return Math.max(2, Math.round(screenHeight / TARGET_ROWS));
}

/** Half the width of the sun's shadow box (metres) */
const SHADOW_HALF_SIZE = 35;

/**
 * Bloom blur levels. three.js uses 5; at our half-resolution pixel-art target
 * the two widest levels are only a few pixels across, so 3 look the same and
 * save four render passes. Their strength is folded into the levels we keep.
 */
const BLOOM_LEVELS = 3;

/**
 * Final full-screen shader: takes the low-res HDR scene (with bloom already
 * added) and turns it into the finished picture.
 *
 * Edges (the hand-drawn look): the depth of each game pixel is compared with
 * its four neighbours. In the depth buffer a flat surface is a perfectly even
 * ramp, whatever its angle, so any break in the ramp is an edge:
 *   big step       something stands in front of something else → dark outline
 *   ridge          two faces meet pointing at you → catches the light
 *   crease         two faces meet in a corner → a little shade
 * No extra drawing is needed; it is worked out from the finished scene.
 *
 * Then tone mapping + sRGB output, and a simple colour grade:
 *   lift  = colour added to the shadows   (e.g. cool blue at night)
 *   gain  = colour multiplied into highlights (e.g. warm gold at dusk)
 *   saturation / contrast = overall punch
 * DayNightCycle changes these per time of day.
 *
 * Then the pixel-art "palette" step (one art direction for every route):
 *   split tone  shadows lean toward one hue, highlights toward another, per
 *               route (cool blue shade + wheat gold on the prairie, …)
 *   palette     each colour channel is snapped to PALETTE_LEVELS steps, with
 *               ordered (Bayer 4×4) dithering between steps. Gradients like
 *               the sky become the classic dithered pixel-art bands. The dither
 *               pattern is fixed to the game pixels, so it never flickers.
 *
 * Livery lock: the grinder's safety-yellow paint must look the same on every
 * route at every time of day. Cool sky light + a teal coast palette turned it
 * olive green (yellow + a bit of blue-green = khaki). So before grading we
 * note which pixels are strongly saturated yellow (see liveryMask), and after
 * grading we put those pixels back onto the safety-yellow hue, keeping only
 * the brightness the grade gave them (night still darkens the paint).
 */
const PALETTE_LEVELS = 40;
const OUTPUT_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const OUTPUT_FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform float uEdges;      // strength of outlines and edge light, 0 = off
  uniform vec2 uNearFar;     // camera near / far (m)
  uniform float uExposure;
  uniform float uVignette;   // how much the corners darken
  uniform vec3 uLift;
  uniform vec3 uGain;
  uniform float uSaturation;
  uniform float uContrast;
  uniform vec3 uShadowTint;  // hue offset for shadows (per route)
  uniform vec3 uHighTint;    // hue offset for highlights
  uniform float uDither;     // 0 = off, 1 = palette + dithering
  uniform float uLiveryLift; // 0..1: brighten the yellow paint's shaded side (1 by day, 0 at night)
  uniform vec2 uLowRes;      // size of the low-res scene in game pixels
  // Screen effects (see ScreenFx): heat haze, lightning, sun shafts
  uniform float uTime;
  uniform float uAspect;
  uniform vec4 uHaze;        // xy: centre (uv), z: strength, w: radius
  uniform float uFlash;      // lightning: 0..1
  uniform vec3 uShaft;       // xy: sun (uv), z: strength
  uniform vec3 uShaftColor;
  varying vec2 vUv;
  // 4×4 ordered-dither threshold for a game pixel (0..1)
  float bayer4(vec2 p) {
    int x = int(mod(p.x, 4.0));
    int y = int(mod(p.y, 4.0));
    int i = x + y * 4;
    float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
    return (m[i] + 0.5) / 16.0;
  }
  // Hue (0..1), saturation, value of an RGB colour (standard compact version)
  vec3 rgb2hsv(vec3 c) {
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    float e = 1.0e-10;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
  }
  // 0..1: how much this pixel looks like the yellow livery. Hue between
  // ~42° (amber) and ~78° (olive, what the paint drifts to in blue shade),
  // strongly saturated (so sand, wheat and dry grass are left alone).
  float liveryMask(vec3 c) {
    vec3 h = rgb2hsv(c);
    float deg = h.x * 360.0;
    return smoothstep(40.0, 46.0, deg) * (1.0 - smoothstep(74.0, 82.0, deg))
         * smoothstep(0.62, 0.8, h.y) * smoothstep(0.04, 0.12, h.z);
  }
  // One over the distance (1/m) of a game pixel: even steps across any flat surface
  float nearness(ivec2 p) {
    p = clamp(p, ivec2(0), ivec2(uLowRes) - 1);
    float d = texelFetch(tDepth, p, 0).r;
    return mix(1.0 / uNearFar.x, 1.0 / uNearFar.y, d);
  }
  // Outlines and edge light (see "Edges" above)
  vec3 drawEdges(vec3 col, vec2 uv) {
    ivec2 p = ivec2(uv * uLowRes);
    float c = nearness(p);
    float bendX = (2.0 * c - nearness(p + ivec2(1, 0)) - nearness(p - ivec2(1, 0))) / c;
    float bendY = (2.0 * c - nearness(p + ivec2(0, 1)) - nearness(p - ivec2(0, 1))) / c;
    float out1 = max(bendX, bendY);
    float bend = bendX + bendY;
    // Edges fade out in the distance, where they would only be noise
    float near = smoothstep(1.0 / 120.0, 1.0 / 35.0, c);
    float outline = smoothstep(0.035, 0.11, out1);
    float ridge = smoothstep(0.0012, 0.0045, bend) * (1.0 - smoothstep(0.02, 0.05, out1));
    float crease = smoothstep(0.0015, 0.006, -bend) * (1.0 - smoothstep(0.02, 0.06, -min(bendX, bendY)));
    // Things that glow (sparks, lamps) keep their edges clean
    float glow = smoothstep(1.0, 2.0, max(col.r, max(col.g, col.b)));
    float k = uEdges * near * (1.0 - glow);
    vec3 dark = col * vec3(0.36, 0.34, 0.44);       // outlines lean violet, never plain black
    col = mix(col, dark, outline * k * 0.8);
    col *= 1.0 + ridge * k * 0.3;
    col *= 1.0 - crease * k * 0.22;
    return col;
  }
  // Tone mapping: colours stay exactly as painted up to 0.72, and only what
  // is brighter rolls off toward white (so the sun and sparks don't clip)
  vec3 toneMap(vec3 c) {
    c *= uExposure;
    // Hot metal: as red light gets stronger it turns orange, then yellow, then
    // white (without this, glowing steel and sparks wash out to pink)
    float hot = max(0.0, c.r - max(0.85, c.b * 0.85));
    c.g += 0.34 * hot;
    c.b = max(0.0, c.b - 0.2 * hot); // never below zero: a negative colour comes out pure black
    float peak = max(c.r, max(c.g, c.b));
    const float START = 0.72;
    if (peak < START) return c;
    const float D = 1.0 - START;
    float np = 1.0 - D * D / (peak + D - START);
    c *= np / peak;
    return mix(vec3(np), c, 1.0 / (0.12 * (peak - np) + 1.0));
  }
  void main() {
    vec2 uv = vUv;
    // Heat haze: wobble the picture just above the hot stones
    if (uHaze.z > 0.001) {
      vec2 d = (uv - uHaze.xy) * vec2(uAspect, 1.0);
      float m = uHaze.z * smoothstep(uHaze.w, 0.0, length(d * vec2(0.6, 1.0))) * smoothstep(-0.2, 0.3, (uv.y - uHaze.y) / uHaze.w);
      uv += vec2(sin(uv.y * 160.0 + uTime * 9.0), cos(uv.x * 120.0 + uTime * 6.0) * 0.5) * 0.0035 * m;
    }
    vec3 col = texture2D(tDiffuse, uv).rgb;
    if (uEdges > 0.0) col = drawEdges(col, uv);
    // Sun shafts: smear the brightest sky toward the sun; trees and the
    // consist block it, so beams break around them
    if (uShaft.z > 0.001) {
      vec2 step = (uShaft.xy - uv) / 20.0;
      vec2 p = uv;
      float acc = 0.0;
      float w = 1.0;
      for (int i = 0; i < 20; i++) {
        p += step;
        vec3 s = texture2D(tDiffuse, p).rgb;
        acc += max(0.0, dot(s, vec3(0.333)) - 0.9) * w;
        w *= 0.94;
      }
      float fall = smoothstep(0.9, 0.0, length((uv - uShaft.xy) * vec2(uAspect, 1.0)));
      col += uShaftColor * acc * 0.06 * uShaft.z * fall;
    }
    col += vec3(0.75, 0.8, 1.0) * uFlash * 1.6;
    // Darker corners, in the picture itself so the palette step covers them too
    vec2 corner = (vUv - 0.5) * vec2(1.0, 0.9);
    col *= 1.0 - uVignette * smoothstep(0.18, 0.62, dot(corner, corner) * 1.6);
    gl_FragColor = vec4(toneMap(col), 1.0);
    #include <colorspace_fragment>
    vec3 c = gl_FragColor.rgb;
    float livery = liveryMask(clamp(c, 0.0, 1.0)); // measured before grading
    c = c * uGain + uLift * (1.0 - c);
    float luma = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(luma), c, uSaturation);
    c = (c - 0.5) * uContrast + 0.5;
    // Split tone: tint shadows and highlights toward the route's palette
    float l = clamp(dot(c, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
    c += uShadowTint * (1.0 - l) * (1.0 - l) * 0.3 + uHighTint * l * l * 0.12;
    c = clamp(c, 0.0, 1.0);
    // Livery lock (see the note above PALETTE_LEVELS): rebuild yellow paint
    // as clean safety yellow at the graded brightness. By day the shaded
    // side is brightened with a soft curve (0.2 → 0.5, 0.5 → 0.8, 1 stays 1)
    // so it reads as yellow, not mustard; at night it is left dark.
    if (livery > 0.0) {
      float v = max(c.r, max(c.g, c.b));
      v = mix(v, v / (v + 0.3) * 1.3, uLiveryLift);
      vec3 safety = vec3(1.0, 0.84, 0.06) * v;
      c = mix(c, safety, livery);
    }
    // Limited palette with ordered dithering (in game pixels)
    if (uDither > 0.0) {
      float levels = ${PALETTE_LEVELS}.0;
      float t = bayer4(floor(vUv * uLowRes)) - 0.5;
      c = mix(c, floor(c * levels + 0.5 + t) / levels, uDither);
    }
    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }
`;

/** Colour-grade controls (see OUTPUT_FRAGMENT) */
export interface GradeUniforms {
  uLift: { value: THREE.Color };
  uGain: { value: THREE.Color };
  uSaturation: { value: number };
  uContrast: { value: number };
  /** Per-route palette: hue offsets for shadows / highlights (set by DayNightCycle) */
  uShadowTint: { value: THREE.Color };
  uHighTint: { value: THREE.Color };
  /** Palette snapping + ordered dithering strength, 0..1 */
  uDither: { value: number };
  /** 0..1: how much to brighten the shaded side of the yellow livery (DayNightCycle: 1 by day) */
  uLiveryLift: { value: number };
}

/** Screen-space effects in the output pass (set each frame by Game) */
export interface ScreenFx {
  uTime: { value: number };
  uAspect: { value: number };
  uHaze: { value: THREE.Vector4 };
  uFlash: { value: number };
  uShaft: { value: THREE.Vector3 };
  uShaftColor: { value: THREE.Color };
}

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  // Lighting references so other systems can adjust them
  readonly directionalLight: THREE.DirectionalLight;
  readonly ambientLight: THREE.HemisphereLight;

  // Pixel art rendering pipeline
  private renderTarget: THREE.WebGLRenderTarget;
  private pixelQuadScene: THREE.Scene;
  private pixelQuadCamera: THREE.OrthographicCamera;

  /** Glow around anything brighter than white (sparks, sun, lights). Tuned per time of day. */
  readonly bloom: UnrealBloomPass;
  /** Heat haze, lightning flash and sun shafts (output pass uniforms) */
  readonly fx: ScreenFx = {
    uTime: { value: 0 },
    uAspect: { value: window.innerWidth / window.innerHeight },
    uHaze: { value: new THREE.Vector4() },
    uFlash: { value: 0 },
    uShaft: { value: new THREE.Vector3() },
    uShaftColor: { value: new THREE.Color(1, 0.85, 0.6) },
  };
  /** Height of the low-res render target in pixels (for point-sprite sizing) */
  get renderHeight(): number { return this.renderTarget.height; }

  private pendingCapture: ((blob: Blob | null) => void) | null = null;

  /**
   * Grab the next finished frame as a PNG. (WebGL clears the canvas after
   * each frame, so we read it immediately after drawing, inside animate().)
   */
  captureFrame(): Promise<Blob | null> {
    return new Promise((resolve) => { this.pendingCapture = resolve; });
  }

  /**
   * About how many frames per second to run (0 = as many as the screen shows).
   * Fitted to the screen, so frames stay evenly spaced: see framePacing.ts.
   * Set from the graphics quality preset.
   */
  fpsCap = 0;
  /** Which refreshes to draw on, and how long each frame stands for (framePacing.ts) */
  private readonly pacer = new FramePacer();

  /**
   * Sun shadows: a map of `mapSize` pixels, or 0 for none.
   *
   * Whether the sun casts shadows is part of every lit material's shader, so
   * really switching it means compiling ~50 shaders again. Doing that mid-job
   * froze the picture for a moment, on exactly the slow machines where
   * automatic quality turns shadows off. So while a job is being played
   * (`live`) they are turned off without touching the shaders: the shadow map
   * is no longer drawn (that's the CPU saving) and its darkness is set to 0.
   * The lighter shaders come with the next job, behind its loading screen.
   * @returns true if shaders have to be compiled now (see prewarm)
   */
  setShadows(mapSize: number, live: boolean): boolean {
    const sun = this.directionalLight;
    const on = mapSize > 0;
    const before = sun.castShadow;
    this.renderer.shadowMap.autoUpdate = on;
    sun.shadow.intensity = on ? 1 : 0;
    if (on || !live) sun.castShadow = on;
    if (on && sun.shadow.mapSize.x !== mapSize) {
      sun.shadow.mapSize.set(mapSize, mapSize);
      sun.shadow.map?.dispose(); // three.js re-creates it at the new size
      sun.shadow.map = null;
    }
    return sun.castShadow !== before;
  }

  /** Outlines and edge light, 0 = off (graphics quality; see OUTPUT_FRAGMENT) */
  readonly edges = { value: 1 };
  /** How much the corners of the picture darken */
  readonly vignette = { value: 0.3 };
  private readonly exposure = { value: 1 };
  /** Bloom on / off (graphics quality) */
  bloomEnabled = true;
  /** Colour grade uniforms. Tuned per time of day by DayNightCycle. */
  readonly grade: GradeUniforms;

  private updateCallbacks: Array<(dt: number) => void> = [];
  /** Size of the low-res target, for the dither pattern (kept in step on resize) */
  private readonly lowRes = { value: new THREE.Vector2(1, 1) };
  private resizeHandler: () => void;

  constructor(canvas: HTMLCanvasElement) {
    // Renderer setup - NO antialiasing for pixel art
    // (No logarithmic depth buffer: with near 0.5 m / far 800 m a normal depth
    // buffer has plenty of precision, and the log version writes depth from the
    // fragment shader, which stops the GPU skipping hidden pixels early.)
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
    });
    // Asking every shader "did you compile without errors?" makes the browser
    // wait for the graphics card, once per shader: 0.4 s of every job's loading.
    // While developing we want to know; in the finished game they always do.
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    // Three.js asks this the first time it needs it (and then remembers): in the
    // middle of loading a job, when the answer has to wait for everything the
    // graphics card is doing. Ask now, while it has nothing to do.
    this.renderer.capabilities.getMaxAnisotropy();
    this.renderer.setPixelRatio(1); // fixed at 1 for pixel art
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Tone mapping happens in our own output shader (see toneMap), which reads
    // renderer.toneMappingExposure (DayNightCycle sets it)
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.autoClear = false;
    // Count draw calls for the whole frame (scene + bloom + output), not per
    // render() call — the FPS overlay shows them
    this.renderer.info.autoReset = false;

    // Scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1a2e);
    this.scene.fog = new THREE.Fog(0x1a1a2e, 50, 200);

    // Camera
    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.5,  // higher near plane prevents z-fighting
      VIEW_DISTANCE
    );
    this.camera.position.set(0, 5, 10);
    this.camera.lookAt(0, 0, 0);

    // --- Pixel art render target ---
    // Render at 1/scale resolution, then stretch to fill screen
    const scale0 = pixelScaleFor(window.innerHeight);
    const lowW = Math.floor(window.innerWidth / scale0);
    const lowH = Math.floor(window.innerHeight / scale0);

    // HalfFloat (not 8-bit) so colours brighter than white survive until tone
    // mapping — that's what lets sparks and the sun glow instead of clipping.
    this.renderTarget = new THREE.WebGLRenderTarget(lowW, lowH, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      // Keep the depth as a texture: the output shader finds edges in it
      depthTexture: new THREE.DepthTexture(lowW, lowH, THREE.UnsignedIntType),
    });

    // Bloom runs at the same low resolution, so the glow stays pixel-art chunky.
    // threshold: only linear brightness above ~0.9 glows (sparks, sun, lamps)
    this.lowRes.value.set(lowW, lowH);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(lowW, lowH), 0.4, 0.5, 0.9);
    this.trimBloomLevels();

    // Fullscreen quad to display the pixelated render (tone map + colour grade)
    this.pixelQuadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.pixelQuadScene = new THREE.Scene();
    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.grade = {
      uLift: { value: new THREE.Color(0, 0, 0) },
      uGain: { value: new THREE.Color(1, 1, 1) },
      uSaturation: { value: 1 },
      uContrast: { value: 1 },
      uShadowTint: { value: new THREE.Color(0, 0, 0) },
      uHighTint: { value: new THREE.Color(0, 0, 0) },
      uDither: { value: 1 },
      uLiveryLift: { value: 1 },
    };
    const quadMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: this.renderTarget.texture }, tDepth: { value: this.renderTarget.depthTexture },
        uNearFar: { value: this.nearFar.set(this.camera.near, this.camera.far) },
        uLowRes: this.lowRes, uEdges: this.edges, uExposure: this.exposure, uVignette: this.vignette,
        ...this.grade, ...this.fx,
      },
      vertexShader: OUTPUT_VERTEX,
      fragmentShader: OUTPUT_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(quadGeo, quadMat);
    this.pixelQuadScene.add(quad);

    // --- Lighting ---
    // Hemisphere light: sky color (blue-ish) and ground color (warm)
    this.ambientLight = new THREE.HemisphereLight(0x4466aa, 0x443322, 0.5);
    this.scene.add(this.ambientLight);

    // Directional light (moon/sun) - lower shadow resolution for pixel look
    this.directionalLight = new THREE.DirectionalLight(0xffffff, 1.0);
    this.directionalLight.position.set(10, 20, 10);
    this.directionalLight.castShadow = true;
    // 1024 is plenty: the scene renders at half resolution, and the shadow box
    // sits just ahead of the camera (DayNightCycle), so 70 m covers everything
    // close enough for a shadow to be more than a pixel or two
    this.directionalLight.shadow.mapSize.set(1024, 1024);
    this.directionalLight.shadow.camera.near = 1;
    this.directionalLight.shadow.camera.far = 200;
    this.directionalLight.shadow.camera.left = -SHADOW_HALF_SIZE;
    this.directionalLight.shadow.camera.right = SHADOW_HALF_SIZE;
    this.directionalLight.shadow.camera.top = SHADOW_HALF_SIZE;
    this.directionalLight.shadow.camera.bottom = -SHADOW_HALF_SIZE;
    // How far shadows are pushed away from what casts them, to avoid speckles.
    // Small on purpose: at -0.002 (40 cm) everyone seemed to float above the ground
    this.directionalLight.shadow.bias = -0.0006;
    this.directionalLight.shadow.normalBias = 0.06;
    // The shadow map also draws the shadow-only meshes (see bakeStatic and movingParts)
    castShadowLayer(this.renderer.shadowMap as unknown as Parameters<typeof castShadowLayer>[0]);
    this.scene.add(this.directionalLight);
    this.viewFitter = new ViewFitter(this.scene, this.directionalLight);

    // Handle window resize
    this.resizeHandler = this.onResize.bind(this);
    window.addEventListener('resize', this.resizeHandler);

    // Start the animation loop
    this.renderer.setAnimationLoop(this.animate.bind(this));
  }

  /**
   * Run bloom with fewer blur levels (see BLOOM_LEVELS). The pass loops over
   * `nMips`; the composite shader still reads all five textures, so the unused
   * ones get a weight of 0 and their share goes to the widest level we keep.
   */
  private trimBloomLevels(): void {
    const bloom = this.bloom as unknown as {
      nMips: number;
      bloomTintColors: THREE.Vector3[];
      compositeMaterial: THREE.ShaderMaterial;
    };
    const factors = bloom.compositeMaterial.uniforms.bloomFactors.value as number[];
    let dropped = 0;
    for (let i = BLOOM_LEVELS; i < factors.length; i++) { dropped += factors[i]; factors[i] = 0; }
    factors[BLOOM_LEVELS - 1] += dropped;
    bloom.nMips = BLOOM_LEVELS;
  }

  /**
   * Return true when nothing on screen can change (pause menu, job select,
   * reports): the 3D scene is then not drawn at all and the browser keeps
   * showing the last frame. Saves the whole GPU cost while in menus.
   */
  renderHold: () => boolean = () => false;
  /** Draw the next frame even if held (the canvas was cleared by a resize) */
  private forceFrame = true;

  /**
   * On while a job's world is being built a bit per frame
   * (Game.loadBehindCurtain): keep the last picture, never draw half a world.
   */
  holdPicture(on: boolean): void {
    this.unfinished = on;
    if (!on) return;
    // A warm-up that's still busy with the old world can stop
    this.warmUpRun++;
    this.compiling = false;
  }
  private unfinished = false;

  /** Leaves out the scenery that isn't in the picture (see inView.ts) */
  private readonly viewFitter: ViewFitter;

  /** True while shaders are being compiled in the background (see prewarm) */
  private compiling = false;

  /**
   * Compile every material's shader for the current scene and lights now,
   * in the background where the browser supports it. Call after building a
   * job's world or changing anything that changes shaders (shadows on/off).
   * While it runs, the last frame stays on screen instead of the game
   * freezing for a second or more mid-play.
   */
  /**
   * @param drawHidden - also do the off-screen warm-up draw (see warmDraw).
   *   Worth it when a job loads; skipped for the G key, where it only made
   *   the held picture last longer (~40 → ~150 ms).
   */
  prewarm(drawHidden = true): void {
    this.compiling = true;
    // Shadow casters get their own shadow material first (see shadowDepth.ts):
    // stops Three.js re-checking shaders every frame
    separateShadowMaterials(this.scene);
    this.viewFitter.find();
    // Only the newest warm-up may end the wait (a second one can start first)
    const run = ++this.warmUpRun;
    const wanted = () => run === this.warmUpRun;
    void (async () => {
      try {
        await warmUpShaders(this.renderer, this.scene, this.camera, this.renderTarget, wanted, this.fullScreenDraws());
        if (wanted() && drawHidden) await this.warmDraw(wanted);
      } catch { /* fall back to compiling on first draw */ }
      if (!wanted()) return;
      this.keepShaders();
      await this.gpuFinished();
      if (wanted()) this.compiling = false;
    })();
  }
  private warmUpRun = 0;

  /**
   * Keep every compiled shader for the rest of the session.
   *
   * Three.js throws a shader away when the last material using it is disposed,
   * and each job disposes the previous job's whole world: 26 of the ~40 shaders
   * were compiled again for every new job although nothing about them had
   * changed. Counting one extra "user" per shader stops that. There are only so
   * many different ones (under 150 with every route and quality level seen),
   * so this can't grow without end.
   */
  private keepShaders(): void {
    for (const p of this.renderer.info.programs ?? []) {
      if (this.keptShaders.has(p)) continue;
      this.keptShaders.add(p);
      (p as unknown as { usedTimes: number }).usedTimes++;
    }
  }
  private readonly keptShaders = new WeakSet<object>();

  /** What's drawn over the whole picture each frame: the steps of the glow, then the output to the screen */
  private fullScreenDraws(): { object: THREE.Object3D; target: THREE.WebGLRenderTarget | null }[] {
    const b = this.bloom as unknown as {
      _fsQuad: { _mesh: THREE.Mesh }; materialHighPassFilter: THREE.Material; separableBlurMaterials: THREE.Material[];
      compositeMaterial: THREE.Material; blendMaterial: THREE.Material;
    };
    const glow = [b.materialHighPassFilter, ...b.separableBlurMaterials.slice(0, BLOOM_LEVELS), b.compositeMaterial, b.blendMaterial];
    return [
      ...this.pixelQuadScene.children.map((object) => ({ object, target: null })),
      ...glow.map((m) => ({ object: Object.create(b._fsQuad._mesh, { material: { value: m } }) as THREE.Mesh, target: this.renderTarget })),
    ];
  }

  /**
   * Wait until the graphics card has really finished everything sent so far.
   *
   * Draw calls only queue work: the warm-up draw returns at once while the card
   * is still building shaders and receiving models. Lifting the loading screen
   * then made the first frames of play wait for all of it (a ~80 ms freeze).
   * A "fence" is a marker in that queue we can ask about without blocking.
   */
  private gpuFinished(): Promise<void> {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const fence = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return Promise.resolve();
    gl.flush();
    const giveUpAt = performance.now() + 5000;
    return new Promise((resolve) => {
      const check = () => {
        const state = gl.clientWaitSync(fence, 0, 0);
        if (state === gl.TIMEOUT_EXPIRED && performance.now() < giveUpAt) { setTimeout(check, 8); return; }
        gl.deleteSync(fence);
        resolve();
      };
      check();
    });
  }

  /**
   * Draw the whole scene once, off screen, with everything that is normally
   * hidden switched on (sparks, dust, trail markers, the freight, rain, snow).
   *
   * Compiling a shader isn't the whole story: on Windows the browser's
   * graphics layer finishes preparing it the first time it is actually drawn
   * (and for each new way it's drawn: lines, instanced, …). Without this the
   * first sparks or the first freight train caused a ~200 ms stall on the GPU.
   * The screen keeps showing the last frame while this happens.
   *
   * Off-screen culling is switched off for this draw too. Three.js sends a
   * model's vertices and textures to the graphics card the first time it is
   * actually drawn, and normally skips anything outside the camera's view, so
   * every landmark, bridge and tunnel further down the line used to be
   * uploaded mid-play, just as it came into view: a freeze each time
   * (100+ ms on a slower machine). Drawing everything once here does all those
   * uploads behind the loading screen instead.
   */
  private async warmDraw(wanted: () => boolean): Promise<void> {
    await drawOnce(this.scene, () => {
      this.viewFitter.enabled = false; // (really everything, also what's out of view)
      this.renderer.shadowMap.needsUpdate = true;
      this.renderer.setRenderTarget(this.renderTarget);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.setRenderTarget(null);
      this.viewFitter.enabled = true;
    }, wanted);
    if (!wanted()) return;
    // (bloom too, even if this preset has it off: G can switch it on mid-job)
    this.bloom.render(this.renderer, null as unknown as THREE.WebGLRenderTarget, this.renderTarget, 0, false);
    this.renderer.setRenderTarget(null);
    this.forceFrame = true; // draw the real scene on the next frame
  }

  /**
   * Hit-stop: time almost freezes for `ms` milliseconds (the world runs at 3%
   * speed), so a big moment like finishing a section lands with a jolt.
   */
  /** Slow motion for a dramatic moment: `scale` speed for `ms` of real time */
  slowMo(ms: number, scale: number): void {
    if (!this.hitStopEnabled) return;
    this.slowUntil = performance.now() + ms;
    this.slowScale = scale;
  }
  private slowUntil = 0;
  private slowScale = 1;

  hitStop(ms: number): void {
    if (!this.hitStopEnabled) return;
    this.hitStopUntil = Math.max(this.hitStopUntil, performance.now() + ms);
  }
  /** Off with "reduced motion" */
  hitStopEnabled = true;
  /** Game speed (accessibility): 1 = normal, 0.7 = slow. Scales every update's dt. */
  timeScale = 1;
  /** True while shaders compile after a job loads (the loading tip shows meanwhile) */
  get isCompiling(): boolean { return this.compiling; }
  private hitStopUntil = 0;

  /** Register a callback to be called every frame with delta time */
  onUpdate(callback: (dt: number) => void): void {
    this.updateCallbacks.push(callback);
  }

  /** Remove an update callback */
  offUpdate(callback: (dt: number) => void): void {
    const idx = this.updateCallbacks.indexOf(callback);
    if (idx !== -1) this.updateCallbacks.splice(idx, 1);
  }

  /**
   * Real milliseconds since the last frame (capped at 100), not changed by
   * game speed or slow motion: how fast the machine is really running
   */
  frameMs = 0;

  /** When separateShadowMaterials last walked the scene (ms) */
  private lastShadowWalk = 0;

  private animate(time: number): void {
    // `time` is when this screen refresh happens. The step is measured between
    // refreshes, not "since the code last ran", so motion is even on screen.
    const step = this.pacer.next(time, this.fpsCap);
    if (step === null) return; // frame cap: not this refresh
    let dt = step;
    this.frameMs = dt * 1000; // real time, before game speed / slow motion
    dt *= this.timeScale;
    if (performance.now() < this.hitStopUntil) dt *= 0.03;
    else if (performance.now() < this.slowUntil) dt *= this.slowScale;

    // Call all registered update functions
    for (const cb of this.updateCallbacks) {
      cb(dt);
    }

    // Once a second, catch instanced meshes added since the job loaded (see shadowDepth.ts)
    if (time - this.lastShadowWalk > 1000) { this.lastShadowWalk = time; separateShadowMaterials(this.scene); }

    // Nothing can change (menus, pause): keep the last frame, draw nothing
    if (this.renderHold() && !this.forceFrame && !this.pendingCapture) return;

    // World half built, or shaders still compiling: draw nothing. The browser
    // keeps the last frame on screen by itself. (A forced frame waits until
    // they're ready, then draws the real scene)
    if (this.compiling || this.unfinished) return;
    this.forceFrame = false;

    // Step 1: Render the scene to the low-res render target
    this.renderer.info.reset(); // stats (draw calls etc.) cover the whole frame
    this.renderer.setRenderTarget(this.renderTarget);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);

    // Step 1b: Add bloom (glow) on top of the low-res image, in place
    if (this.bloomEnabled) {
      this.bloom.render(this.renderer, null as unknown as THREE.WebGLRenderTarget, this.renderTarget, dt, false);
    }

    this.exposure.value = this.renderer.toneMappingExposure;
    // Step 2: Draw the low-res texture to the screen (upscaled with nearest filter)
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.pixelQuadScene, this.pixelQuadCamera);

    // Screenshot requested? Read the canvas now, while this frame is still in it
    if (this.pendingCapture) {
      const resolve = this.pendingCapture;
      this.pendingCapture = null;
      this.renderer.domElement.toBlob(resolve, 'image/png');
    }
  }

  /**
   * Extra chunkiness for the Low graphics preset: game pixels one step bigger
   * (e.g. 3×3 screen pixels instead of 2×2 at 1080p, about 44% as many pixels
   * to shade). On a weak GPU the pixel count is what costs the most.
   */
  setPixelBoost(boost: number): void {
    if (boost === this.pixelBoost) return;
    this.pixelBoost = boost;
    this.onResize();
  }
  private pixelBoost = 0;

  /** How far the camera sees (m): the usual distance, unless you say otherwise */
  setViewDistance(metres = VIEW_DISTANCE): void {
    if (this.camera.far === metres) return;
    this.camera.far = metres;
    this.camera.updateProjectionMatrix();
    this.nearFar.y = metres; // (the output shader works out depths from it)
  }
  private nearFar = new THREE.Vector2();

  private onResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;

    this.forceFrame = true; // resizing clears the canvas: draw one fresh frame
    this.camera.aspect = w / h;
    this.fx.uAspect.value = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);

    // Resize the low-res render target too
    const scale = pixelScaleFor(h) + this.pixelBoost;
    const lowW = Math.floor(w / scale);
    const lowH = Math.floor(h / scale);
    this.renderTarget.setSize(lowW, lowH);
    this.bloom.setSize(lowW, lowH);
    this.lowRes.value.set(lowW, lowH);
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.renderer.dispose();
    this.renderTarget.dispose();
    window.removeEventListener('resize', this.resizeHandler);
  }
}
