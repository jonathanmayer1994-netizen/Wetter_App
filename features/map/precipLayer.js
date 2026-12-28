/**
 * BEST WEATHER — Niederschlagskarte
 *
 * Wo das DWD-Radar misst, zeigt die Karte das Radar und bis zwei Stunden voraus dessen Vorhersage, sonst das
 * Wettermodell. Ob Regen oder Schnee fällt, folgt aus Temperatur und Feuchte des Modells und der Geländehöhe.
 */

import { WET_RATE } from '../../core/conditions.js';
import { WET_BULB_LAPSE_RATE, phaseFromSnowShare, snowShareFromWetBulb } from '../../core/physics/precipAndComfort.js';
import { DwdRadarStore } from './dwdRadarStore.js';
import { normXToLon, normYToLat } from './mapMercator.js';
import { sampleLayer } from './pointGrid.js';
import { phaseIndex, precipColor } from './precipColors.js';
import { heightAt, surfaceHeight } from './terrainView.js';

/**
 * @typedef {object} PrecipMoment Niederschlag eines Zeitpunkts
 * @property {string} radarPath Radarbild oder '' ohne Radar
 * @property {import('./pointGrid.js').ModelField | null} field
 * @property {{ lat: number, lon: number, rate: number, wetBulbShift: number, radius: number } | null} [home] eigene Vorhersage des gewählten Ortes
 */

const mix = (a, b, share) => (share === 0 ? a : a * (1 - share) + b * share);

/** Gewicht der eigenen Vorhersage des gewählten Ortes: 1 am Ort, mit der Entfernung gegen 0 */
const homeWeight = (home, lat, lon) => Math.exp(-(((lat - home.lat) / home.radius) ** 2 + ((lon - home.lon) / (home.radius * 1.5)) ** 2));

/** Modellrate an einem Punkt; rund um den gewählten Ort zählt dessen eigene Vorhersage. */
function modelRate(moment, lat, lon) {
  const { field, home } = moment;
  const rate = field ? sampleLayer(field, 'rate', lat, lon) : NaN;
  return home ? mix(rate, home.rate, homeWeight(home, lat, lon)) : rate;
}

/** @returns {{ rate: number, source: 'radar' | 'model' | null }} */
function momentAt(moment, lat, lon) {
  if (moment.radarPath) {
    const rate = DwdRadarStore.rateAt(lat, lon, moment.radarPath);
    if (!Number.isNaN(rate)) return { rate, source: 'radar' };
  }
  const rate = modelRate(moment, lat, lon);
  return { rate, source: Number.isNaN(rate) ? null : 'model' };
}

/**
 * Niederschlag an einem Punkt nach derselben Regel wie das gezeichnete Bild.
 * @param {number} lat
 * @param {number} lon
 * @param {{ a: PrecipMoment, b?: PrecipMoment | null, alpha?: number }} spec
 * @param {number} terrain Geländehöhe oder NaN
 * @returns {{ rate: number | null, source: 'radar' | 'model' | null, phase: 'rain' | 'sleet' | 'snow' | null }}
 */
export function precipitationAt(lat, lon, { a, b = null, alpha = 0 }, terrain) {
  const first = momentAt(a, lat, lon);
  const second = b && alpha > 0 ? momentAt(b, lat, lon) : null;
  const rate = second ? mix(first.rate, second.rate, alpha) : first.rate;
  const near = second && alpha >= 0.5 ? { moment: b, source: second.source } : { moment: a, source: first.source };
  const { field, home } = near.moment;
  let phase = null;
  if (field) {
    const height = surfaceHeight(terrain, sampleLayer(field, 'elevation', lat, lon));
    const wetBulb = sampleLayer(field, 'seaWetBulb', lat, lon) - height * WET_BULB_LAPSE_RATE + (home ? home.wetBulbShift * homeWeight(home, lat, lon) : 0);
    if (!Number.isNaN(wetBulb)) phase = phaseFromSnowShare(snowShareFromWetBulb(wetBulb));
  }
  return { rate: Number.isNaN(rate) ? null : Math.round(rate * 100) / 100, source: near.source, phase };
}

// --- Zeichnen --------------------------------------------------------------------------------------

/** Wiederverwendete Rechenfelder, damit beim Ziehen der Zeitleiste kein Speicher neu belegt wird. */
const pool = { size: 0, rate: new Float32Array(0), snow: new Float32Array(0), fog: new Float32Array(0), tmpRate: new Float32Array(0), tmpSnow: new Float32Array(0) };

function ensurePool(size) {
  if (pool.size < size) {
    for (const key of ['rate', 'snow', 'fog', 'tmpRate', 'tmpSnow']) pool[key] = new Float32Array(size);
    pool.size = size;
  }
  pool.rate.fill(0, 0, size);
  pool.snow.fill(0, 0, size);
  pool.fog.fill(0, 0, size);
}

/** Glocke rund um den gewählten Ort, je Spalte und Zeile vorberechnet. */
const bell = (values, center, radius) => Float32Array.from(values, (v) => Math.exp(-(((v - center) / radius) ** 2)));

function prepareMoment(moment, grid) {
  const radar = moment.radarPath && DwdRadarStore.request(moment.radarPath)
    ? DwdRadarStore.prepareView(moment.radarPath, grid.normX[0], grid.normX[grid.cols - 1], grid.normY[0], grid.normY[grid.rows - 1])
    : null;
  const { home } = moment;
  return {
    moment, radar, home,
    homeCols: home ? bell(grid.lon, home.lon, home.radius * 1.5) : null,
    homeRows: home ? bell(grid.lat, home.lat, home.radius) : null
  };
}

function rateOf(prepared, grid, r, c) {
  if (prepared.radar) {
    const measured = DwdRadarStore.rateInView(prepared.radar, grid.normX[c], grid.normY[r]);
    if (!Number.isNaN(measured)) return measured;
  }
  const { field } = prepared.moment;
  const rate = field ? sampleLayer(field, 'rate', grid.lat[r], grid.lon[c]) : NaN;
  return prepared.home ? mix(rate, prepared.home.rate, prepared.homeRows[r] * prepared.homeCols[c]) : rate;
}

/** Leichte Glättung (1-2-1) gegen Treppen; der Schneeanteil wird nach Menge gewichtet. */
function smooth(cols, rows) {
  const { rate, snow, tmpRate, tmpSnow } = pool;
  const pass = (fromRate, fromSnow, toRate, toSnow, stride, limitOf) => {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const before = limitOf(r, c) === 'start' ? i : i - stride;
        const after = limitOf(r, c) === 'end' ? i : i + stride;
        const a = fromRate[before];
        const m = 2 * fromRate[i];
        const b = fromRate[after];
        const sum = a + m + b;
        toRate[i] = sum / 4;
        toSnow[i] = sum > 0 ? (a * fromSnow[before] + m * fromSnow[i] + b * fromSnow[after]) / sum : fromSnow[i];
      }
    }
  };
  pass(rate, snow, tmpRate, tmpSnow, 1, (r, c) => (c === 0 ? 'start' : (c === cols - 1 ? 'end' : '')));
  pass(tmpRate, tmpSnow, rate, snow, cols, (r) => (r === 0 ? 'start' : (r === rows - 1 ? 'end' : '')));
}

let offscreen = null;

function offscreenOf(width, height) {
  if (!offscreen) offscreen = document.createElement('canvas');
  if (offscreen.width !== width || offscreen.height !== height) {
    offscreen.width = width;
    offscreen.height = height;
  }
  return offscreen;
}

const FOG_FROM = 55;
const FOG_COLOR = { dark: [156, 128, 162, 98], light: [124, 122, 136, 96] };

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ originX: number, originY: number, worldSize: number, width: number, height: number, zoom: number }} vp
 * @param {{ a: PrecipMoment, b?: PrecipMoment | null, alpha?: number, isDark: boolean, showPhase: boolean, showFog: boolean, isFast?: boolean }} spec
 */
export function drawPrecipitation(ctx, vp, { a, b = null, alpha = 0, isDark, showPhase, showFog, isFast = false }) {
  const { width, height } = vp;
  ctx.clearRect(0, 0, width, height);
  const step = isFast ? 4 : 2;
  const cols = Math.ceil(width / step) + 1;
  const rows = Math.ceil(height / step) + 1;
  const normX = Float64Array.from({ length: cols }, (_, c) => (vp.originX + c * step) / vp.worldSize);
  const normY = Float64Array.from({ length: rows }, (_, r) => (vp.originY + r * step) / vp.worldSize);
  const grid = { cols, rows, normX, normY, lon: normX.map(normXToLon), lat: normY.map(normYToLat) };
  ensurePool(cols * rows);

  const first = prepareMoment(a, grid);
  const second = b && alpha > 0 ? prepareMoment(b, grid) : null;
  const field = (alpha >= 0.5 && b?.field) || a.field || b?.field || null;
  const homeMoment = alpha >= 0.5 && second?.home ? second : first;
  const shift = homeMoment.home?.wetBulbShift || 0;
  let isWet = false;
  let isFoggy = false;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let rate = rateOf(first, grid, r, c);
      if (second) rate = mix(rate, rateOf(second, grid, r, c), alpha);
      const i = r * cols + c;
      if (rate >= WET_RATE * 0.4) {
        pool.rate[i] = rate;
        if (rate >= WET_RATE) isWet = true;
        if (!showPhase || !field) continue;
        const ground = surfaceHeight(heightAt(normX[c], normY[r]), sampleLayer(field, 'elevation', grid.lat[r], grid.lon[c]));
        let wetBulb = sampleLayer(field, 'seaWetBulb', grid.lat[r], grid.lon[c]) - ground * WET_BULB_LAPSE_RATE;
        if (shift) wetBulb += shift * homeMoment.homeRows[r] * homeMoment.homeCols[c];
        pool.snow[i] = Number.isNaN(wetBulb) ? 0 : snowShareFromWetBulb(wetBulb);
      } else if (showFog && field && !isFast) {
        const low = sampleLayer(field, 'lowClouds', grid.lat[r], grid.lon[c]);
        if (low > FOG_FROM) {
          pool.fog[i] = Math.min(1, (low - FOG_FROM) / 30);
          isFoggy = true;
        }
      }
    }
  }
  if (!isWet && !isFoggy) return;
  if (isWet) smooth(cols, rows);

  const scale = isFast ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  const outW = Math.round(width * scale);
  const outH = Math.round(height * scale);
  const canvas = offscreenOf(outW, outH);
  const target = canvas.getContext('2d');
  const image = target.createImageData(outW, outH);
  const data = image.data;
  const cell = step * scale;
  const fogColor = FOG_COLOR[isDark ? 'dark' : 'light'];
  const color = [0, 0, 0, 0];
  const { rate: rates, snow, fog } = pool;

  for (let r = 0; r < rows - 1; r++) {
    const yFrom = Math.round(r * cell);
    const yTo = Math.min(outH, Math.round((r + 1) * cell));
    for (let c = 0; c < cols - 1; c++) {
      const i00 = r * cols + c;
      const [i10, i01, i11] = [i00 + 1, i00 + cols, i00 + cols + 1];
      const r00 = rates[i00], r10 = rates[i10], r01 = rates[i01], r11 = rates[i11];
      const f00 = fog[i00], f10 = fog[i10], f01 = fog[i01], f11 = fog[i11];
      const hasRain = r00 + r10 + r01 + r11 > 0;
      if (!hasRain && f00 + f10 + f01 + f11 === 0) continue;
      const s00 = snow[i00], s10 = snow[i10], s01 = snow[i01], s11 = snow[i11];
      const xFrom = Math.round(c * cell);
      const xTo = Math.min(outW, Math.round((c + 1) * cell));
      for (let y = yFrom; y < yTo; y++) {
        const fy = (y - yFrom) / cell;
        const gy = 1 - fy;
        for (let x = xFrom; x < xTo; x++) {
          const fx = (x - xFrom) / cell;
          const gx = 1 - fx;
          const at = (y * outW + x) * 4;
          if (hasRain) {
            const rate = (r00 * gx + r10 * fx) * gy + (r01 * gx + r11 * fx) * fy;
            const slope = Math.hypot((r10 - r00) * gy + (r11 - r01) * fy, (r01 - r00) * gx + (r11 - r10) * fx) / cell;
            const share = (s00 * gx + s10 * fx) * gy + (s01 * gx + s11 * fx) * fy;
            const snowSlope = Math.hypot((s10 - s00) * gy + (s11 - s01) * fy, (s01 - s00) * gx + (s11 - s10) * fx) / cell;
            precipColor(rate, slope, share, snowSlope, isDark, color);
            if (color[3] > 0) {
              data[at] = color[0];
              data[at + 1] = color[1];
              data[at + 2] = color[2];
              data[at + 3] = color[3];
              continue;
            }
          }
          const cover = (f00 * gx + f10 * fx) * gy + (f01 * gx + f11 * fx) * fy;
          if (cover > 0) {
            data[at] = fogColor[0];
            data[at + 1] = fogColor[1];
            data[at + 2] = fogColor[2];
            data[at + 3] = fogColor[3] * cover;
          }
        }
      }
    }
  }
  target.putImageData(image, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, width, height);
  ctx.restore();

  if (isWet && showPhase && !isFast) {
    drawSnowflakes(ctx, vp, isDark, (x, y) => {
      const i = Math.round(y / step) * cols + Math.round(x / step);
      return phaseIndex(snow[i]) === 3 ? rates[i] : 0;
    });
  }
}

/** Fester Zufallswert je Gitterzelle, damit das Muster beim Verschieben am Ort bleibt. */
function cellNoise(row, col, salt) {
  let h = Math.imul(row, 374761393) ^ Math.imul(col, 668265263) ^ Math.imul(salt, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Flocken ab dieser Rate in mm/h Wasser: Anteil der Gitterzellen mit Flocke und deren Größe in Bildpunkten */
const FLAKES = [{ from: 5, share: 0.45, arm: 4.8 }, { from: 1, share: 0.28, arm: 4.2 }, { from: 0.2, share: 0.16, arm: 3.6 }];

/** Kleine Kristalle in Schneegebieten: So ist Schnee auch ohne Farbe vom Regen zu unterscheiden, und starker von leichtem. */
function drawSnowflakes(ctx, vp, isDark, snowRateAt) {
  const spacing = 98 / 2 ** Math.max(4, Math.min(13, Math.floor(vp.zoom))) / 360;
  const col0 = Math.floor(vp.originX / vp.worldSize / spacing);
  const row0 = Math.floor(vp.originY / vp.worldSize / spacing);
  const cols = Math.ceil(vp.width / vp.worldSize / spacing) + 1;
  const rows = Math.ceil(vp.height / vp.worldSize / spacing) + 1;
  if (cols * rows > 4000) return;
  const flakes = [];
  for (let r = row0; r <= row0 + rows; r++) {
    for (let c = col0; c <= col0 + cols; c++) {
      const x = (c + 0.5 * (r & 1) + (cellNoise(r, c, 2) - 0.5) * 0.46) * spacing * vp.worldSize - vp.originX;
      const y = (r + (cellNoise(r, c, 1) - 0.5) * 0.46) * spacing * vp.worldSize - vp.originY;
      if (x < 4 || y < 4 || x > vp.width - 4 || y > vp.height - 4) continue;
      const rate = snowRateAt(x, y);
      const flake = FLAKES.find(({ from }) => rate >= from);
      if (flake && cellNoise(r, c, 3) <= flake.share) flakes.push([x, y, flake.arm]);
    }
  }
  if (!flakes.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  for (const [stroke, lineWidth] of /** @type {Array<[string, number]>} */ ([[isDark ? 'rgba(14, 52, 92, 0.48)' : 'rgba(12, 46, 86, 0.56)', 1.85], ['rgba(255, 255, 255, 0.92)', 1.05]])) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (const [x, y, arm] of flakes) {
      for (let k = 0; k < 6; k++) {
        const angle = (k * Math.PI) / 3;
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(angle) * arm, y + Math.sin(angle) * arm);
        const [bx, by] = [x + Math.cos(angle) * arm * 0.62, y + Math.sin(angle) * arm * 0.62];
        for (const turn of [Math.PI / 4, -Math.PI / 4]) {
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(angle + turn) * arm * 0.35, by + Math.sin(angle + turn) * arm * 0.35);
        }
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}
