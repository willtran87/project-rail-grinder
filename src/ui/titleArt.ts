/**
 * titleArt - The moving picture on the title screen: the grinding train
 * working its way across the plains at sunset, throwing sparks.
 *
 * The scenery is painted once, in layers (see sceneArt.ts). Each frame only
 * slides those layers along and moves the sparks, on a canvas about 270
 * pixels high that CSS blows up to fill the screen. That's far less work
 * than drawing at full size, and gives the same chunky pixels as the game.
 */

import { CAR_LENGTH, STONES_AT, paintLayers, paintTrain, type Layer } from './sceneArt';

/** How many (big) pixels high the picture is, roughly */
const ART_HEIGHT = 270;
/** Redraws per second: plenty for a slow glide, and light on a laptop's battery */
const FPS = 30;
/** Speed of the ground under the train (big pixels a second) */
const SPEED = 26;
const DUSK = 2;

interface Spark { x: number; y: number; vx: number; vy: number; age: number; life: number }

/**
 * Start the title picture. It stops by itself, and frees its canvas, once the
 * title screen is hidden.
 */
export function startTitleArt(canvas: HTMLCanvasElement, title: HTMLElement): void {
  const g = canvas.getContext('2d')!;
  // Some people get dizzy from moving backgrounds and tell their computer so:
  // they get the same picture, standing still
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let layers: Layer[] = [];
  let w = 0, h = 0, trackY = 0, u = 1, nose = 0;
  let train: HTMLCanvasElement | null = null;

  /** Paint everything for the current window size */
  const setUp = () => {
    const scale = Math.max(2, Math.round(window.innerHeight / ART_HEIGHT));
    w = canvas.width = Math.ceil(window.innerWidth / scale);
    h = canvas.height = Math.ceil(window.innerHeight / scale);
    trackY = Math.round(h * 0.86);
    u = Math.max(1, Math.round(Math.min(h / 110, w / 130))); // (smaller on a tall phone, so whole cars fit)
    nose = Math.round(w * 0.86);
    layers = paintLayers('prairie', DUSK, w, h, trackY, 3);
    // (enough cars to reach off the left edge)
    train = document.createElement('canvas');
    train.width = w; train.height = h;
    paintTrain(train.getContext('2d')!, nose, trackY, u, Math.ceil(nose / (CAR_LENGTH * u)) + 1, DUSK);
  };
  setUp();
  let resizeTimer = 0;
  const onResize = () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(setUp, 120); };
  window.addEventListener('resize', onResize);

  const sparks: Spark[] = Array.from({ length: 170 }, () => ({ x: 0, y: 0, vx: 0, vy: 0, age: 1, life: 0 }));
  const launch = (s: Spark, i: number) => {
    s.x = nose - (STONES_AT[i % STONES_AT.length] + Math.random() * 11 - 5) * u;
    s.y = trackY - 1;
    s.vx = -(30 + Math.random() * 95) * (u / 2);
    s.vy = -(4 + Math.random() * Math.random() * 62) * (u / 2);
    s.age = 0;
    s.life = 0.18 + Math.random() * 0.65;
  };

  let last = performance.now(), travelled = 0;
  const draw = (now: number) => {
    if (title.style.display === 'none') { // the game has started: stop for good and free the canvas
      window.removeEventListener('resize', onResize);
      canvas.width = canvas.height = 0;
      return;
    }
    requestAnimationFrame(draw);
    if (now - last < 1000 / FPS - 4) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!still) travelled += dt * SPEED;

    for (const layer of layers) {
      const lw = layer.canvas.width;
      // The train heads right, so the world slides left. Drawn side by side
      // until the picture is full: each layer continues itself
      for (let x = -Math.floor((travelled * layer.speed) % lw); x < w; x += lw) g.drawImage(layer.canvas, x, 0);
    }

    // Warm light from the grinding, flickering on the track and the train
    const flicker = 0.75 + Math.sin(now * 0.021) * 0.13 + Math.sin(now * 0.037) * 0.12;
    if (train) g.drawImage(train, 0, 0);
    g.globalCompositeOperation = 'lighter';
    for (const s of STONES_AT) {
      const x = nose - s * u;
      for (const [r, a] of [[15, 0.1], [9, 0.16], [4, 0.4]]) {
        g.fillStyle = `rgba(255,${120 + (15 - r) * 7},40,${a * flicker})`;
        g.fillRect(Math.round(x - r * u * 1.3), trackY - Math.round(r * u * 0.4), Math.round(r * u * 2.6), Math.round(r * u * 0.62));
      }
    }
    g.globalCompositeOperation = 'source-over';

    sparks.forEach((s, i) => {
      s.age += dt;
      if (s.age > s.life) launch(s, i);
      s.vy += 150 * dt * (u / 2);
      s.x += s.vx * dt; s.y += s.vy * dt;
      if (s.y > trackY + u * 2) { s.y = trackY + u * 2; s.vy *= -0.4; } // bounce on the gravel
      const t = s.age / s.life;
      g.fillStyle = t < 0.3 ? '#fff4cc' : t < 0.6 ? '#ffc648' : t < 0.85 ? '#ff8428' : '#b8402c';
      g.fillRect(Math.round(s.x), Math.round(s.y), t < 0.25 ? 2 : 1, 1); // (a fresh spark is a short streak)
    });
  };
  requestAnimationFrame(draw);
}
