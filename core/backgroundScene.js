/**
 * BEST WEATHER — Bewegter Hintergrund: Regen, Schnee und Sterne
 *
 * Zeichnet im Worker wie auf der Seite dasselbe. Ohne Regen und Schnee entsteht nur ein stehendes Bild, danach ruht alles.
 */

const FRAME_MS = 1000 / 30;
const STAR_COUNT = 45;
/** Auf hellem Grund braucht es dunklere Tropfen und Flocken. */
const COLORS = {
  dark: { rain: 'rgba(180, 225, 255, 0.5)', snow: 'rgba(255, 255, 255, 0.75)' },
  light: { rain: 'rgba(45, 95, 150, 0.32)', snow: 'rgba(110, 150, 195, 0.6)' }
};

const isFalling = (mode) => mode === 'rain' || mode === 'thunder' || mode === 'snow';

export class BackgroundScene {
  /** @param {HTMLCanvasElement | OffscreenCanvas} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */ (canvas.getContext('2d', { alpha: true }));
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.mode = 'calm';
    this.isPaused = false;
    /** Ruhig: kein fallender Regen und Schnee, auch bei „Bewegung reduzieren“ */
    this.isCalm = false;
    this.isLight = false;
    this.particles = [];
    this.stars = [];
    this.request = 0;
    this.lastFrameAt = 0;
    this.step = this.step.bind(this);
  }

  resize(width, height, dpr) {
    const isBarToggle = this.stars.length > 0 && Math.abs(width - this.width) <= 2 && Math.abs(height - this.height) <= 120;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Math.max(1, Math.min(2, dpr || 1));
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    // Blendet der Browser seine Leiste ein oder aus, bleiben Tropfen und Sterne, wo sie sind
    if (!isBarToggle) {
      this.stars = Array.from({ length: STAR_COUNT }, () => ({
        x: Math.random() * this.width, y: Math.random() * this.height * 0.6, radius: 0.8 + Math.random() * 1.4, alpha: 0.35 + Math.random() * 0.45
      }));
      this.fillSky();
    }
    this.update();
  }

  setMode(mode) {
    this.mode = mode;
    this.fillSky();
    this.update();
  }

  setCalm(isCalm) {
    this.isCalm = Boolean(isCalm);
    this.update();
  }

  setPaused(isPaused) {
    this.isPaused = Boolean(isPaused);
    this.update();
  }

  /** Helles Design der App: andere Farben und keine Sterne */
  setLight(isLight) {
    this.isLight = Boolean(isLight);
    this.update();
  }

  fillSky() {
    const { width, height } = this;
    const scatter = (count, extra) => Array.from({ length: Math.floor(count) }, () => ({ x: Math.random() * width, y: Math.random() * height, ...extra() }));
    if (this.mode === 'snow') {
      this.particles = scatter(Math.min(35, width / 28), () => ({ radius: 1.2 + Math.random() * 2, speed: 1.8 + Math.random() * 2.4, sway: Math.random() * Math.PI * 2 }));
    } else if (isFalling(this.mode)) {
      this.particles = scatter(Math.min(45, width / 24), () => ({ length: 12 + Math.random() * 12, speed: 24 + Math.random() * 12 }));
    } else {
      this.particles = [];
    }
  }

  /** Startet oder beendet die Bewegung; ohne Bewegung bleibt ein stehendes Bild. */
  update() {
    const isMoving = isFalling(this.mode) && !this.isCalm && !this.isPaused;
    if (isMoving && !this.request) this.request = requestAnimationFrame(this.step);
    if (isMoving) return;
    cancelAnimationFrame(this.request);
    this.request = 0;
    if (!this.isPaused) this.drawStill();
  }

  clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  drawStill() {
    if (!this.ctx) return;
    this.clear();
    if (this.mode !== 'clear-night' || this.isLight) return;
    for (const star of this.stars) this.drawDot(star, `rgba(255, 255, 255, ${star.alpha})`);
  }

  drawDot({ x, y, radius }, color) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.arc(x, y, radius, 0, Math.PI * 2);
    this.ctx.fill();
  }

  step(now) {
    this.request = requestAnimationFrame(this.step);
    if (!this.ctx || now - this.lastFrameAt < FRAME_MS - 1.5) return;
    this.lastFrameAt = now;
    this.clear();
    if (this.mode === 'snow') this.drawSnow();
    else this.drawRain();
  }

  drawRain() {
    this.ctx.strokeStyle = COLORS[this.isLight ? 'light' : 'dark'].rain;
    this.ctx.lineWidth = 1.1;
    this.ctx.beginPath();
    for (const drop of this.particles) {
      drop.y += drop.speed;
      drop.x -= 3;
      if (drop.y > this.height) {
        drop.y = -drop.length;
        drop.x = Math.random() * (this.width + 100);
      }
      this.ctx.moveTo(drop.x, drop.y);
      this.ctx.lineTo(drop.x - 1.5, drop.y + drop.length);
    }
    this.ctx.stroke();
  }

  drawSnow() {
    const color = COLORS[this.isLight ? 'light' : 'dark'].snow;
    for (const flake of this.particles) {
      flake.sway += 0.04;
      flake.y += flake.speed;
      flake.x += Math.sin(flake.sway) * 1.6;
      if (flake.y > this.height) {
        flake.y = -5;
        flake.x = Math.random() * this.width;
      }
      this.drawDot(flake, color);
    }
  }
}
