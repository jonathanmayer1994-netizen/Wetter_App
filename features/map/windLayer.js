/**
 * BEST WEATHER — Windebene der Karte
 * Wandernde Striche folgen dem Wind des Modells. Wer in den Systemeinstellungen Bewegung reduziert, sieht ruhende Pfeile.
 */

import { viewportPxToLatLon } from './mapMercator.js';
import { sampleLayer } from './pointGrid.js';

const COLS = 36;
const ROWS = 28;
const MAX_PARTICLES = 420;
const FRAME_MS = 32;

/** @type {Array<[number, string, string]>} ab km/h: Farbe auf dunkler und auf heller Karte */
export const WIND_COLORS = [
  [0, '#22c55e', '#0b4a75'], [20, '#38bdf8', '#0d47a1'], [35, '#f59e0b', '#b45309'], [55, '#ef4444', '#991b1b'], [75, '#c084fc', '#5b21b6']
];
export const windColor = (speed, isDark) => {
  const entry = WIND_COLORS.filter(([from]) => speed >= from).pop() || WIND_COLORS[0];
  return entry[isDark ? 1 : 2];
};

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const flow = { u: new Float32Array(COLS * ROWS), v: new Float32Array(COLS * ROWS), speed: new Float32Array(COLS * ROWS), hasData: false };
/** @type {Array<{ x: number, y: number, age: number, maxAge: number }>} */
let particles = [];
let animation = 0;

function updateFlow(vp, field) {
  let known = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const { lat, lon } = viewportPxToLatLon(vp, (c / (COLS - 1)) * vp.width, (r / (ROWS - 1)) * vp.height);
      const i = r * COLS + c;
      for (const name of ['u', 'v', 'speed']) flow[name][i] = field ? sampleLayer(field, name, lat, lon) : NaN;
      if (!Number.isNaN(flow.speed[i])) known++;
    }
  }
  flow.hasData = known > 0;
}

/** Wind an einer Bildstelle in km/h nach Osten und Norden; null, wo kein Wert vorliegt. */
function flowAt(px, py, vp) {
  const x = Math.max(0, Math.min(COLS - 1.001, (px / vp.width) * (COLS - 1)));
  const y = Math.max(0, Math.min(ROWS - 1.001, (py / vp.height) * (ROWS - 1)));
  const i = Math.floor(y) * COLS + Math.floor(x);
  const [fx, fy] = [x % 1, y % 1];
  const mean = (data) => (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + COLS] * (1 - fx) + data[i + COLS + 1] * fx) * fy;
  const speed = mean(flow.speed);
  return Number.isNaN(speed) ? null : { u: mean(flow.u), v: mean(flow.v), speed };
}

const newParticle = (vp) => ({ x: Math.random() * vp.width, y: Math.random() * vp.height, age: Math.floor(Math.random() * 40), maxAge: 34 + Math.floor(Math.random() * 30) });

export function stopWind() {
  cancelAnimationFrame(animation);
  animation = 0;
}

export const isWindRunning = () => animation !== 0;

/** Übernimmt neue Werte, ohne die laufende Bewegung zu unterbrechen. */
export const updateWind = (vp, field) => updateFlow(vp, field);

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {() => boolean} isActive false beendet die Bewegung
 */
export function startWind(ctx, vp, field, isDark, isActive) {
  stopWind();
  updateFlow(vp, field);
  ctx.clearRect(0, 0, vp.width, vp.height);
  if (!flow.hasData) return;
  if (prefersReducedMotion()) {
    drawWindArrows(ctx, vp, field, { spacing: 58, colorOf: (speed) => windColor(speed, isDark) });
    return;
  }
  const count = Math.min(MAX_PARTICLES, Math.round((vp.width * vp.height) / 1100));
  particles = Array.from({ length: count }, () => newParticle(vp));
  let last = 0;
  const tick = (now) => {
    if (!isActive()) {
      animation = 0;
      return;
    }
    animation = requestAnimationFrame(tick);
    if (now - last < FRAME_MS) return;
    last = now;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0, 0, 0, ${isDark ? 0.17 : 0.22})`;
    ctx.fillRect(0, 0, vp.width, vp.height);
    ctx.restore();
    ctx.save();
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    for (const p of particles) {
      const wind = flowAt(p.x, p.y, vp);
      const isOut = p.x < -20 || p.y < -20 || p.x > vp.width + 20 || p.y > vp.height + 20;
      if (!wind || isOut || p.age >= p.maxAge) {
        Object.assign(p, newParticle(vp), { age: 0 });
        continue;
      }
      const [x, y] = [p.x + wind.u * 0.56, p.y - wind.v * 0.56];
      ctx.strokeStyle = windColor(wind.speed, isDark);
      ctx.globalAlpha = Math.max(0.3, Math.sin((p.age / p.maxAge) * Math.PI) * 0.95);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(x, y);
      ctx.stroke();
      Object.assign(p, { x, y, age: p.age + 1 });
    }
    ctx.restore();
  };
  animation = requestAnimationFrame(tick);
}

/** Ruhende Pfeile in Windrichtung; ohne Farbe entfällt der Pfeil. */
export function drawWindArrows(ctx, vp, field, /** @type {{ spacing: number, colorOf: (speed: number, lat: number, lon: number) => string | null }} */ { spacing, colorOf }) {
  if (!field) return;
  ctx.save();
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let y = spacing / 2; y < vp.height; y += spacing) {
    for (let x = spacing / 2; x < vp.width; x += spacing) {
      const { lat, lon } = viewportPxToLatLon(vp, x, y);
      const speed = sampleLayer(field, 'speed', lat, lon);
      const color = speed >= 1 ? colorOf(speed, lat, lon) : null;
      if (!color) continue;
      const angle = Math.atan2(-sampleLayer(field, 'v', lat, lon), sampleLayer(field, 'u', lat, lon));
      const length = Math.max(11, Math.min(26, 9 + speed * 0.35));
      const [dx, dy] = [Math.cos(angle) * length, Math.sin(angle) * length];
      const [endX, endY] = [x + dx / 2, y + dy / 2];
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x - dx / 2, y - dy / 2);
      ctx.lineTo(endX, endY);
      for (const turn of [2.6, -2.6]) {
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX + Math.cos(angle + turn) * 6, endY + Math.sin(angle + turn) * 6);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}
