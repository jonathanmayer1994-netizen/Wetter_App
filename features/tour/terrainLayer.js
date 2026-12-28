/**
 * BEST WEATHER — Gelände der Tourenkarte: Schummerung und Höhenlinien
 *
 * Gerechnet aus demselben Geländemodell wie die Hangneigung. Ab Stufe 14 wird es nicht feiner, nur neu gezeichnet: Linien und
 * Schatten bleiben scharf und ohne Nähte, zeigen aber keine Felsstufen, die im Modell fehlen.
 */

import { loadTerrainTile, metresPerPixel } from '../../core/geo/terrainTiles.js';
import { shadeRelief } from '../map/baseMap.js';
import { extractIsobarContours, normYToLat } from '../map/mapMercator.js';
import { FONT } from '../map/mapStyle.js';

const TILE = 256;
const SOURCE_ZOOM = 13;
/** Rand in Geländepunkten: zwei für die Kurve, einer für die Glättung, zwei für das Gefälle am Rand der Kachel */
const MARGIN = 5;
const RELIEF_OPACITY = 0.5;
const COLOR = '#a8692f';
const LABEL_COLOR = '#7d4a18';
const CONTOURS_FROM = 11;
const LABEL_EDGE = 26;
const LABEL_DISTANCE = 90;
const MAX_LABELS = 3;

/** Abstand der Linien und der kräftigen Zähllinien in Metern je Kartenstufe */
export function contourSteps(zoom) {
  if (zoom >= 15) return { step: 10, index: 50 };
  if (zoom >= 14) return { step: 20, index: 100 };
  if (zoom >= 12) return { step: 50, index: 250 };
  return { step: 100, index: 500 };
}

/**
 * Höhen einer Kartenkachel mit Rand aus den Nachbarn, damit die Linien an den Kachelgrenzen aufeinandertreffen.
 * @returns {Promise<{ values: Float32Array, size: number, cells: number } | null>} `cells`: Geländepunkte über die Breite der Kachel
 */
export async function loadHeights({ x, y, z }, loadTile = loadTerrainTile) {
  const sourceZ = Math.min(z, SOURCE_ZOOM);
  const factor = 2 ** (z - sourceZ);
  const cells = TILE / factor;
  const [tileX, tileY] = [Math.floor(x / factor), Math.floor(y / factor)];
  const [left, top] = [(x - tileX * factor) * cells - MARGIN, (y - tileY * factor) * cells - MARGIN];
  const size = cells + 2 * MARGIN;
  const tileOf = (at) => Math.floor(at / TILE);
  const wanted = new Map();
  for (const dy of new Set([tileOf(top), 0, tileOf(top + size - 1)])) {
    for (const dx of new Set([tileOf(left), 0, tileOf(left + size - 1)])) wanted.set(`${dx}/${dy}`, loadTile(sourceZ, tileX + dx, tileY + dy));
  }
  const loaded = new Map(await Promise.all([...wanted].map(async ([key, tile]) => /** @type {[string, Float32Array | null]} */ ([key, await tile]))));
  const own = loaded.get('0/0');
  if (!own) return null;
  const inside = (at) => Math.max(0, Math.min(TILE - 1, at));
  const values = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const [row, col] = [top + r, left + c];
      const tile = loaded.get(`${tileOf(col)}/${tileOf(row)}`);
      // Fehlt ein Nachbar, gilt der Rand der eigenen Kachel weiter
      values[r * size + c] = tile ? tile[(row - tileOf(row) * TILE) * TILE + col - tileOf(col) * TILE] : own[inside(row) * TILE + inside(col)];
    }
  }
  return { values, size, cells };
}

/** Glättet mit den Nachbarn (1-2-1), sonst zeichnete jede Linie das Raster des Modells nach. */
function smooth(values, size) {
  const pass = (from, step) => from.map((v, i) => {
    const at = step === 1 ? i % size : Math.floor(i / size);
    return (from[at > 0 ? i - step : i] + 2 * v + from[at < size - 1 ? i + step : i]) / 4;
  });
  return pass(pass(values, 1), size);
}

/** Gewichte einer glatten Kurve (kubischer B-Spline) durch vier benachbarte Punkte. */
const curveWeights = (t) => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t ** 2 + 4) / 6, (-3 * t ** 3 + 3 * t ** 2 + 3 * t + 1) / 6, t ** 3 / 6];

/**
 * Glatte Höhen an den Rechenpunkten der Kachel und einem Punkt Rand rundum.
 * @param {{ values: Float32Array, size: number, cells: number }} area siehe `loadHeights`
 * @param {number} steps Abstände je Seite; die Punkte 1 und `steps + 1` liegen auf dem Rand der Kachel
 * @returns {Float32Array} `steps + 3` Punkte je Seite
 */
export function smoothHeights({ values, size, cells }, steps) {
  const heights = smooth(values, size);
  const count = steps + 3;
  const places = Array.from({ length: count }, (_, i) => {
    const at = ((i - 1) / steps) * cells - 0.5 + MARGIN;
    return { first: Math.floor(at) - 1, weights: curveWeights(at - Math.floor(at)) };
  });
  const rows = new Float32Array(size * count);
  for (let r = 0; r < size; r++) {
    places.forEach(({ first, weights: [a, b, c, d] }, i) => {
      const at = r * size + first;
      rows[r * count + i] = a * heights[at] + b * heights[at + 1] + c * heights[at + 2] + d * heights[at + 3];
    });
  }
  const out = new Float32Array(count * count);
  places.forEach(({ first, weights: [a, b, c, d] }, r) => {
    for (let i = 0; i < count; i++) {
      const at = first * count + i;
      out[r * count + i] = a * rows[at] + b * rows[at + count] + c * rows[at + 2 * count] + d * rows[at + 3 * count];
    }
  });
  return out;
}

function levelsIn(heights, step) {
  let [min, max] = [Infinity, -Infinity];
  for (const height of heights) {
    if (height < min) min = height;
    if (height > max) max = height;
  }
  const levels = [];
  // Das Modell enthält auch den Meeresboden
  for (let level = Math.max(step, Math.ceil(min / step) * step); level <= max; level += step) levels.push(level);
  return levels;
}

/** Stellen für Höhenzahlen: auf langen Zähllinien, mit Abstand zum Rand der Kachel und zueinander. */
function labelPlaces(contours) {
  const places = [];
  for (const { level, polylines } of contours) {
    const line = polylines.reduce((a, b) => (b.length > a.length ? b : a));
    const points = line.length / 2;
    if (points < 12) continue;
    for (const share of [0.5, 0.35, 0.65]) {
      const i = Math.round(points * share);
      const [x, y] = [line[2 * i], line[2 * i + 1]];
      const isInside = Math.min(x, y, TILE - x, TILE - y) >= LABEL_EDGE;
      if (!isInside || places.some((p) => Math.hypot(p.x - x, p.y - y) < LABEL_DISTANCE)) continue;
      const angle = Math.atan2(line[2 * i + 7] - line[2 * i - 5], line[2 * i + 6] - line[2 * i - 6]);
      // Nie auf dem Kopf
      places.push({ x, y, level, angle: Math.abs(angle) > Math.PI / 2 ? angle + Math.PI : angle });
      break;
    }
    if (places.length === MAX_LABELS) break;
  }
  return places;
}

function drawRelief(ctx, heights, count, { y, z }) {
  const cell = TILE / (count - 3);
  const lat = normYToLat((y + 0.5) / 2 ** z);
  // Aus der Ferne wirken Berge flacher, deshalb wird dort überhöht
  const exaggeration = Math.max(1, Math.min(3, 1 + (13 - z) * 0.45));
  const shade = document.createElement('canvas');
  shade.width = shade.height = count;
  shade.getContext('2d').putImageData(new ImageData(shadeRelief(heights, count, metresPerPixel(lat, z) * cell, exaggeration, 'tint'), count, count), 0, 0);
  ctx.globalAlpha = RELIEF_OPACITY;
  // Die Mitte des zweiten Bildpunkts gehört auf den Rand der Kachel
  ctx.drawImage(shade, -1.5 * cell, -1.5 * cell, count * cell, count * cell);
}

function drawContours(ctx, heights, count, zoom) {
  const { step, index } = contourSteps(zoom);
  const cell = TILE / (count - 3);
  const contours = extractIsobarContours(heights, count, count, levelsIn(heights, step), cell, cell, -cell, -cell);
  const isIndex = ({ level }) => level % index === 0;
  Object.assign(ctx, { strokeStyle: COLOR, lineJoin: 'round', lineCap: 'round' });
  for (const [lines, width, opacity] of /** @type {Array<[typeof contours, number, number]>} */ ([[contours.filter((c) => !isIndex(c)), 0.6, 0.6], [contours.filter(isIndex), 1.2, 0.8]])) {
    ctx.beginPath();
    for (const line of lines.flatMap(({ polylines }) => polylines)) {
      ctx.moveTo(line[0], line[1]);
      for (let i = 2; i < line.length; i += 2) ctx.lineTo(line[i], line[i + 1]);
    }
    Object.assign(ctx, { lineWidth: width, globalAlpha: opacity });
    ctx.stroke();
  }
  if (zoom < 13) return;
  Object.assign(ctx, { globalAlpha: 1, font: `600 12px ${FONT}`, textAlign: 'center', strokeStyle: 'rgb(255 255 255 / 0.85)', lineWidth: 3.5, fillStyle: LABEL_COLOR });
  for (const { x, y, angle, level } of labelPlaces(contours.filter(isIndex))) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.strokeText(String(level), 0, 4);
    ctx.fillText(String(level), 0, 4);
    ctx.restore();
  }
}

/** @param {{ pane: string, maxZoom: number }} options */
export function createTopoTerrainLayer({ pane, maxZoom }) {
  const Terrain = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('canvas');
      const scale = Math.min(2, window.devicePixelRatio || 1);
      tile.width = tile.height = TILE * scale;
      loadHeights(coords).then((area) => {
        if (!area) throw new Error('Höhenkachel fehlt');
        // Bis Stufe 13 liegt je Bildpunkt ein Geländepunkt, darüber genügt ein gröberes Netz für glatte Kurven
        const steps = coords.z <= SOURCE_ZOOM ? 128 : 64;
        const heights = smoothHeights(area, steps);
        const ctx = tile.getContext('2d');
        ctx.scale(scale, scale);
        drawRelief(ctx, heights, steps + 3, coords);
        if (coords.z >= CONTOURS_FROM) drawContours(ctx, heights, steps + 3, coords.z);
        done(null, tile);
      }).catch((err) => done(err, tile));
      return tile;
    }
  });
  return new Terrain({ pane, minZoom: 7, maxZoom, keepBuffer: 1, updateWhenZooming: false, updateWhenIdle: true });
}
