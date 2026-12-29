/**
 * BEST WEATHER — Niederschlagskarte
 *
 * Wo das DWD-Radar misst, zeigt die Karte das Radar und bis zwei Stunden voraus dessen Vorhersage. Danach folgen in Europa die
 * Raster aus rainField.js, sonst das Punktgitter des Wettermodells; am Rand der Raster gehen beide ineinander über. Ob Regen
 * oder Schnee fällt, folgt aus Temperatur und Feuchte des Modells und der Geländehöhe.
 */

import { WET_RATE } from '../../core/conditions.js';
import { WET_BULB_LAPSE_RATE, phaseFromSnowShare, snowShareFromWetBulb } from '../../core/physics/precipAndComfort.js';
import { DwdRadarStore } from './dwdRadarStore.js';
import { normXToLon, normYToLat } from './mapMercator.js';
import { sampleLayer, samplerOf } from './pointGrid.js';
import { TIER_EDGE, phaseIndex, precipColor, solidTier, tierColor } from './precipColors.js';
import { rainSampler } from './rainSampler.js';
import { heightAt, surfaceHeight, terrainState } from './terrainView.js';

/**
 * @typedef {object} PrecipMoment Niederschlag eines Zeitpunkts
 * @property {string} radarPath Radarbild oder '' ohne Radar
 * @property {import('./pointGrid.js').ModelField | null} field
 * @property {{ lat: number, lon: number, rate: number, wetBulbShift: number, radius: number } | null} [home] eigene Vorhersage des gewählten Ortes
 */

/** @typedef {import('./rainField.js').RainMoment} RainMoment */
/**
 * @typedef {{ a: PrecipMoment, b?: PrecipMoment | null, alpha?: number, rain?: RainMoment | null, isRainPending?: boolean }} PrecipSpec
 *   `rain` gilt genau für den gezeigten Zeitpunkt; solange es noch lädt (`isRainPending`), zählt auch das grobe Punktgitter nicht
 */

const mix = (a, b, share) => (share === 0 ? a : a * (1 - share) + b * share);

/** Gewicht der eigenen Vorhersage des gewählten Ortes: 1 am Ort, mit der Entfernung gegen 0 */
const homeWeight = (home, lat, lon) => Math.exp(-(((lat - home.lat) / home.radius) ** 2 + ((lon - home.lon) / (home.radius * 1.5)) ** 2));

/**
 * Rate des Modellgitters für das Bild. Das Modell rundet auf 0,1 mm, seine kleinste Menge steht also für alles ab 0,05.
 * Läge die Grenze zum Trockenen genau auf 0,1, folgte sie den Gitterlinien und Regengebiete bekämen rechte Winkel.
 */
export const modelRate = (rate) => (rate < 0.05 ? rate * 2 : (rate < 0.2 ? 0.1 + ((rate - 0.05) * 2) / 3 : rate));

/** Vorhersage aus den Rastern und dem Punktgitter; fehlt eine der beiden, gilt die andere. */
const joinForecasts = (fine, coarse, share) => {
  if (Number.isNaN(fine)) return coarse;
  return Number.isNaN(coarse) ? fine : mix(coarse, fine, share);
};

/**
 * @typedef {object} PointPrecip
 * @property {number | null} rate
 * @property {'radar' | 'raster' | 'model' | null} source
 * @property {number | null} cellKm feinstes Raster, das mitzählt
 * @property {boolean} hasRadar Zählt im Raster das letzte Radarbild mit?
 * @property {'rain' | 'sleet' | 'snow' | null} phase
 */

/**
 * Niederschlag an einem Punkt nach derselben Regel wie das gezeichnete Bild.
 * @param {number} lat
 * @param {number} lon
 * @param {PrecipSpec} spec
 * @param {number} terrain Geländehöhe oder NaN
 * @returns {PointPrecip}
 */
export function precipitationAt(lat, lon, { a, b = null, alpha = 0, rain = null, isRainPending = false }, terrain) {
  const sampler = rain ? rainSampler(rain, [lat], [lon]) : null;
  const fine = sampler ? sampler.rateAt(0, 0) : NaN;
  const rateIn = (/** @type {PrecipMoment} */ { radarPath, field, home }) => {
    const measured = radarPath ? DwdRadarStore.rateAt(lat, lon, radarPath) : NaN;
    if (!Number.isNaN(measured)) return { rate: measured, source: /** @type {const} */ ('radar') };
    const forecast = joinForecasts(fine, field && !isRainPending ? modelRate(sampleLayer(field, 'rate', lat, lon)) : NaN, sampler?.coverage ?? 0);
    // Rund um den gewählten Ort zählt dessen eigene Vorhersage
    const rate = home ? mix(forecast, home.rate, homeWeight(home, lat, lon)) : forecast;
    return { rate, source: Number.isNaN(rate) ? null : (Number.isNaN(fine) ? /** @type {const} */ ('model') : /** @type {const} */ ('raster')) };
  };
  const first = rateIn(a);
  const second = b && alpha > 0 ? rateIn(b) : null;
  const rate = second ? mix(first.rate, second.rate, alpha) : first.rate;
  const near = second && alpha >= 0.5 ? { moment: b, source: second.source } : { moment: a, source: first.source };
  const { field, home } = near.moment;
  let phase = null;
  if (field) {
    const height = surfaceHeight(terrain, sampleLayer(field, 'elevation', lat, lon));
    const wetBulb = sampleLayer(field, 'seaWetBulb', lat, lon) - height * WET_BULB_LAPSE_RATE + (home ? home.wetBulbShift * homeWeight(home, lat, lon) : 0);
    if (!Number.isNaN(wetBulb)) phase = phaseFromSnowShare(snowShareFromWetBulb(wetBulb));
  }
  const isRaster = near.source === 'raster';
  return {
    rate: Number.isNaN(rate) ? null : Math.round(rate * 100) / 100, source: near.source,
    cellKm: isRaster ? sampler.cellKm : null, hasRadar: isRaster && sampler.hasRadar, phase
  };
}

// --- Zeichnen --------------------------------------------------------------------------------------
// Beim Ziehen, Abspielen und im Stillstand entsteht dasselbe Bild. Deshalb muss jede Zeichnung schnell genug sein:
// Was nur vom Ausschnitt abhängt, wird einmal berechnet, und Speicher wird wiederverwendet.

/** Abstand der Rechenpunkte in Bildpunkten */
const STEP = 2;

/** Wiederverwendete Rechenfelder */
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

/** @type {{ key: string, grid: ReturnType<typeof buildGrid> } | null} */
let lastGrid = null;

/** Rechenpunkte des Ausschnitts mit Koordinaten und Geländehöhe; `rainCache` behält deren Lage in den Regenrastern */
function buildGrid(vp) {
  const cols = Math.ceil(vp.width / STEP) + 1;
  const rows = Math.ceil(vp.height / STEP) + 1;
  const normX = Float64Array.from({ length: cols }, (_, c) => (vp.originX + c * STEP) / vp.worldSize);
  const normY = Float64Array.from({ length: rows }, (_, r) => (vp.originY + r * STEP) / vp.worldSize);
  const lon = normX.map(normXToLon);
  const lat = normY.map(normYToLat);
  const height = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) height[r * cols + c] = heightAt(normX[c], normY[r]);
  return { cols, rows, normX, normY, lon, lat, height, rainCache: new Map() };
}

function gridOf(vp) {
  const key = [vp.originX, vp.originY, vp.worldSize, vp.width, vp.height, terrainState.version].join();
  if (lastGrid?.key !== key) lastGrid = { key, grid: buildGrid(vp) };
  return lastGrid.grid;
}

/** Glocke rund um den gewählten Ort, je Spalte und Zeile vorberechnet. */
const bell = (values, center, radius) => Float32Array.from(values, (v) => Math.exp(-(((v - center) / radius) ** 2)));

function prepareMoment(moment, grid, isRainPending) {
  const radar = moment.radarPath && DwdRadarStore.request(moment.radarPath)
    ? DwdRadarStore.prepareView(moment.radarPath, grid.normX[0], grid.normX[grid.cols - 1], grid.normY[0], grid.normY[grid.rows - 1])
    : null;
  const { home, field } = moment;
  return {
    radar, home, model: field && !isRainPending ? samplerOf(field, 'rate') : null,
    homeCols: home ? bell(grid.lon, home.lon, home.radius * 1.5) : null,
    homeRows: home ? bell(grid.lat, home.lat, home.radius) : null
  };
}

/** Rate eines Zeitpunkts; `rain` rechnet erst, wenn dort kein Radar misst. */
function rateOf(prepared, rain, grid, r, c) {
  if (prepared.radar) {
    const measured = DwdRadarStore.rateInView(prepared.radar, grid.normX[c], grid.normY[r]);
    if (!Number.isNaN(measured)) return measured;
  }
  const fine = rain ? rain.rateAt(r, c) : NaN;
  const needsModel = prepared.model && (Number.isNaN(fine) || rain.coverage < 1);
  const rate = needsModel ? joinForecasts(fine, modelRate(prepared.model(grid.lat[r], grid.lon[c])), rain?.coverage ?? 0) : fine;
  return prepared.home ? mix(rate, prepared.home.rate, prepared.homeRows[r] * prepared.homeCols[c]) : rate;
}

/** Leichte Glättung (1-2-1) gegen Treppen; der Schneeanteil wird nach Menge gewichtet. */
function smooth(cols, rows) {
  const { rate, snow, tmpRate, tmpSnow } = pool;
  const blend = (fromRate, fromSnow, toRate, toSnow, before, i, after) => {
    const a = fromRate[before];
    const m = 2 * fromRate[i];
    const b = fromRate[after];
    const sum = a + m + b;
    toRate[i] = sum / 4;
    toSnow[i] = sum > 0 ? (a * fromSnow[before] + m * fromSnow[i] + b * fromSnow[after]) / sum : 0;
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0, i = r * cols; c < cols; c++, i++) blend(rate, snow, tmpRate, tmpSnow, c === 0 ? i : i - 1, i, c === cols - 1 ? i : i + 1);
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0, i = r * cols; c < cols; c++, i++) blend(tmpRate, tmpSnow, rate, snow, r === 0 ? i : i - cols, i, r === rows - 1 ? i : i + cols);
  }
}

/** Ein Bild je Kartengröße: Beim Ziehen würden sonst je Sekunde Hunderte Megabyte neu belegt. */
let picture = null;
function pictureOf(ctx, width, height) {
  if (picture?.image.width !== width || picture.image.height !== height) {
    const image = ctx.createImageData(width, height);
    picture = { image, pixels: new Uint32Array(image.data.buffer) };
  }
  picture.pixels.fill(0);
  return picture;
}

/** Wie Math.hypot, das je Bildpunkt aber viel zu langsam ist */
const lengthOf = (x, y) => Math.sqrt(x * x + y * y);
const FOG_FROM = 55;
const FOG_COLOR = { dark: [156, 128, 162, 98], light: [124, 122, 136, 96] };
/** Farbe als eine Zahl in der Bytefolge der Bilddaten (niedrigste Stelle zuerst, wie auf allen Zielgeräten) */
const packed = (/** @type {number[]} */ [r, g, b, a]) => ((Math.round(a) << 24) | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r)) >>> 0;

/** Rate, Schneeanteil und tiefe Wolken aller Rechenpunkte. @returns {{ isWet: boolean, isFoggy: boolean }} */
function fillPool(grid, { a, b, alpha, rain, isRainPending, showPhase, showFog }) {
  const { cols, rows, lat, lon, height } = grid;
  const first = prepareMoment(a, grid, isRainPending);
  const second = b && alpha > 0 ? prepareMoment(b, grid, isRainPending) : null;
  const sampler = rain ? rainSampler(rain, lat, lon, grid.rainCache) : null;
  const field = (alpha >= 0.5 && b?.field) || a.field || b?.field || null;
  const homeMoment = alpha >= 0.5 && second?.home ? second : first;
  const shift = homeMoment.home?.wetBulbShift || 0;
  const elevationAt = field && showPhase ? samplerOf(field, 'elevation') : null;
  const wetBulbAt = field && showPhase ? samplerOf(field, 'seaWetBulb') : null;
  const lowCloudsAt = field && showFog ? samplerOf(field, 'lowClouds') : null;
  let isWet = false;
  let isFoggy = false;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      let rate = rateOf(first, sampler, grid, r, c);
      if (second) rate = mix(rate, rateOf(second, sampler, grid, r, c), alpha);
      if (rate >= WET_RATE * 0.4) {
        pool.rate[i] = rate;
        if (rate >= WET_RATE) isWet = true;
        if (wetBulbAt) {
          let wetBulb = wetBulbAt(lat[r], lon[c]) - surfaceHeight(height[i], elevationAt(lat[r], lon[c])) * WET_BULB_LAPSE_RATE;
          if (shift) wetBulb += shift * homeMoment.homeRows[r] * homeMoment.homeCols[c];
          pool.snow[i] = Number.isNaN(wetBulb) ? 0 : snowShareFromWetBulb(wetBulb);
        }
      }
      // Auch unter schwachem Regen, sonst bliebe rund um jedes Regengebiet ein Saum ohne Wolken
      const low = lowCloudsAt ? lowCloudsAt(lat[r], lon[c]) : NaN;
      if (low > FOG_FROM) {
        pool.fog[i] = Math.min(1, (low - FOG_FROM) / 30);
        isFoggy = true;
      }
    }
  }
  return { isWet, isFoggy };
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ originX: number, originY: number, worldSize: number, width: number, height: number, zoom: number }} vp
 * @param {PrecipSpec & { isDark: boolean, showPhase: boolean, showFog: boolean }} spec
 */
export function drawPrecipitation(ctx, vp, { a, b = null, alpha = 0, rain = null, isRainPending = false, isDark, showPhase, showFog }) {
  const { width, height } = vp;
  const grid = gridOf(vp);
  const { cols, rows } = grid;
  ensurePool(cols * rows);
  const { isWet, isFoggy } = fillPool(grid, { a, b, alpha, rain, isRainPending, showPhase, showFog });
  if (!isWet && !isFoggy) {
    ctx.clearRect(0, 0, width, height);
    return;
  }
  if (isWet) smooth(cols, rows);

  const { width: outW, height: outH } = ctx.canvas;
  const cell = (STEP * outW) / width;
  const { image, pixels } = pictureOf(ctx, outW, outH);
  const data = image.data;
  const [fogR, fogG, fogB, fogA] = FOG_COLOR[isDark ? 'dark' : 'light'];
  const fullFog = packed([fogR, fogG, fogB, fogA]);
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
      const top = Math.max(r00, r10, r01, r11);
      const hasRain = top > 0;
      const mist = f00 + f10 + f01 + f11;
      if (!hasRain && mist === 0) continue;
      const xFrom = Math.round(c * cell);
      const xTo = Math.min(outW, Math.round((c + 1) * cell));
      const s00 = snow[i00], s10 = snow[i10], s01 = snow[i01], s11 = snow[i11];

      // Der größte Teil jeder Fläche hat eine einzige Farbe und wird in einem Zug gefüllt
      let fill = 0;
      if (hasRain) {
        const low = Math.min(r00, r10, r01, r11);
        const solid = solidTier(low, top, Math.min(s00, s10, s01, s11), Math.max(s00, s10, s01, s11), ((top - low) * 1.5 * TIER_EDGE) / cell);
        if (solid) fill = packed(tierColor(solid[0], solid[1], isDark));
      } else if (mist === 4) fill = fullFog;
      if (fill) {
        for (let y = yFrom; y < yTo; y++) for (let at = y * outW + xFrom; at < y * outW + xTo; at++) pixels[at] = fill;
        continue;
      }

      for (let y = yFrom; y < yTo; y++) {
        const fy = (y - yFrom) / cell;
        const gy = 1 - fy;
        for (let x = xFrom; x < xTo; x++) {
          const fx = (x - xFrom) / cell;
          const gx = 1 - fx;
          const at = (y * outW + x) * 4;
          let wet = 0;
          if (hasRain) {
            const rate = (r00 * gx + r10 * fx) * gy + (r01 * gx + r11 * fx) * fy;
            const slope = lengthOf((r10 - r00) * gy + (r11 - r01) * fy, (r01 - r00) * gx + (r11 - r10) * fx) / cell;
            const share = (s00 * gx + s10 * fx) * gy + (s01 * gx + s11 * fx) * fy;
            const snowSlope = lengthOf((s10 - s00) * gy + (s11 - s01) * fy, (s01 - s00) * gx + (s11 - s10) * fx) / cell;
            wet = precipColor(rate, slope, share, snowSlope, isDark, color);
          }
          // Am Rand eines Regengebiets scheinen die Wolken durch
          const mistAlpha = wet < 1 && mist > 0 ? fogA * ((f00 * gx + f10 * fx) * gy + (f01 * gx + f11 * fx) * fy) * (1 - wet) : 0;
          const wetAlpha = wet > 0 ? color[3] : 0;
          const sum = wetAlpha + mistAlpha;
          if (sum <= 0) continue;
          const share = wetAlpha / sum;
          data[at] = share === 0 ? fogR : fogR + (color[0] - fogR) * share;
          data[at + 1] = share === 0 ? fogG : fogG + (color[1] - fogG) * share;
          data[at + 2] = share === 0 ? fogB : fogB + (color[2] - fogB) * share;
          data[at + 3] = sum;
        }
      }
    }
  }
  ctx.putImageData(image, 0, 0);

  if (isWet && showPhase) {
    drawSnowflakes(ctx, vp, isDark, (x, y) => {
      const i = Math.round(y / STEP) * cols + Math.round(x / STEP);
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
