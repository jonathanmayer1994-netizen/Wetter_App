/**
 * BEST WEATHER — Flächen der Karte: Temperatur, Wolken, Luftdruck, Gewitterneigung und Pollen
 * Gezeichnet wird nur, was das Modell liefert. Wo Werte fehlen, bleibt die Karte frei.
 */

import { convertTemp } from '../../core/forecastIndex.js';
import { formatNumber } from '../../core/metrics.js';
import { LAPSE_RATE } from '../../core/physics/precipAndComfort.js';
import { extractIsobarContours, normXToLon, normYToLat } from './mapMercator.js';
import { sampleLayer } from './pointGrid.js';
import { pollenAt } from './pollenGrid.js';
import { heightAt, surfaceHeight } from './terrainView.js';

/** @typedef {{ originX: number, originY: number, worldSize: number, width: number, height: number, zoom: number }} Viewport */

let buffer = null;

/** Rechenpunkte im Abstand von `step` Bildpunkten mit ihren Koordinaten. */
function gridOf(vp, step) {
  const cols = Math.ceil(vp.width / step) + 1;
  const rows = Math.ceil(vp.height / step) + 1;
  const normX = Float64Array.from({ length: cols }, (_, c) => (vp.originX + c * step) / vp.worldSize);
  const normY = Float64Array.from({ length: rows }, (_, r) => (vp.originY + r * step) / vp.worldSize);
  return { step, cols, rows, normX, normY, lon: normX.map(normXToLon), lat: normY.map(normYToLat) };
}

/** Werte aller Rechenpunkte. @param {(lat: number, lon: number, normX: number, normY: number) => number} valueAt */
function valuesOf(grid, valueAt) {
  const values = new Float32Array(grid.cols * grid.rows);
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) values[r * grid.cols + c] = valueAt(grid.lat[r], grid.lon[c], grid.normX[c], grid.normY[r]);
  }
  return values;
}

/** Malt die Rechenpunkte farbig und lässt den Browser dazwischen glätten. @param {(value: number, index: number) => number[] | null} colorOf */
function paint(ctx, grid, values, colorOf) {
  const { cols, rows, step } = grid;
  if (!buffer) buffer = document.createElement('canvas');
  if (buffer.width !== cols || buffer.height !== rows) Object.assign(buffer, { width: cols, height: rows });
  const target = buffer.getContext('2d');
  const image = target.createImageData(cols, rows);
  for (let i = 0; i < values.length; i++) {
    const color = Number.isNaN(values[i]) ? null : colorOf(values[i], i);
    if (!color) continue;
    image.data.set([color[0], color[1], color[2], color[3] * 255], i * 4);
  }
  target.putImageData(image, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(buffer, -step / 2, -step / 2, cols * step, rows * step);
  ctx.restore();
}

/** Farbe zwischen zwei Stützstellen. @param {Array<[number, number[]]>} stops */
function colorBetween(stops, value) {
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [to, high] = stops[i];
    if (value > to) continue;
    const [from, low] = stops[i - 1];
    const share = (value - from) / (to - from);
    return low.map((v, k) => v + (high[k] - v) * share);
  }
  return stops[stops.length - 1][1];
}

const cssColor = (/** @type {number[]} */ [r, g, b], alpha = 1) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;

/** Mittel über 3 × 3 Rechenpunkte in dreifachem Abstand: ruhigere Linien im Gebirge. */
function coarsen(grid, values) {
  const cols = Math.floor((grid.cols - 1) / 3) + 1;
  const rows = Math.floor((grid.rows - 1) / 3) + 1;
  const out = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      let count = 0;
      for (let y = Math.max(0, r * 3 - 1); y <= Math.min(grid.rows - 1, r * 3 + 1); y++) {
        for (let x = Math.max(0, c * 3 - 1); x <= Math.min(grid.cols - 1, c * 3 + 1); x++) {
          const value = values[y * grid.cols + x];
          if (Number.isNaN(value)) continue;
          sum += value;
          count++;
        }
      }
      out[r * cols + c] = count ? sum / count : NaN;
    }
  }
  return { cols, rows, step: grid.step * 3, values: out };
}

/** Zeichnet Linien gleichen Werts und beschriftet jede einmal. */
function drawContours(ctx, vp, contours, styleOf) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const { level, polylines } of contours) {
    const style = styleOf(level);
    ctx.lineWidth = style.width;
    ctx.strokeStyle = style.color;
    ctx.setLineDash(style.dash || []);
    ctx.beginPath();
    let label = null;
    let labelLength = 24;
    for (const line of polylines) {
      ctx.moveTo(line[0], line[1]);
      for (let i = 2; i < line.length; i += 2) ctx.lineTo(line[i], line[i + 1]);
      // Beschriftet wird die längste Linie an ihrer Mitte, sofern die im freien Kartenbereich liegt
      const mid = Math.floor(line.length / 4) * 2;
      const isFree = line[mid] > 40 && line[mid] < vp.width - 90 && line[mid + 1] > 70 && line[mid + 1] < vp.height - 130;
      if (line.length > labelLength && isFree) {
        labelLength = line.length;
        label = [line[mid], line[mid + 1]];
      }
    }
    ctx.stroke();
    if (label) {
      ctx.setLineDash([]);
      ctx.font = '700 12px system-ui, sans-serif';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(8, 15, 30, 0.75)';
      ctx.strokeText(style.label, label[0] + 5, label[1] - 5);
      ctx.fillStyle = style.textColor || '#ffffff';
      ctx.fillText(style.label, label[0] + 5, label[1] - 5);
    }
  }
  ctx.restore();
}

// --- Temperatur ------------------------------------------------------------------------------------

/** @type {Array<[number, number[]]>} */
export const TEMP_COLORS = [
  [-10, [67, 56, 202, 0.56]], [0, [6, 182, 212, 0.48]], [10, [34, 180, 90, 0.45]], [20, [250, 176, 20, 0.5]], [30, [220, 38, 38, 0.56]]
];
export const temperatureColor = (celsius) => cssColor(colorBetween(TEMP_COLORS, celsius));

const temperatureUnit = () => (convertTemp(0) === 0 ? '°C' : '°F');

/** Temperatur in der Höhe des Geländes: die des Modells, je 100 m um 0,65 °C verschoben. */
export function drawTemperature(ctx, vp, { field }) {
  const grid = gridOf(vp, 6);
  const values = valuesOf(grid, (lat, lon, normX, normY) =>
    sampleLayer(field, 'seaTemp', lat, lon) - LAPSE_RATE * surfaceHeight(heightAt(normX, normY), sampleLayer(field, 'elevation', lat, lon)));
  paint(ctx, grid, values, (t) => colorBetween(TEMP_COLORS, t));
  const calm = coarsen(grid, values);
  const levels = [-30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35];
  drawContours(ctx, vp, extractIsobarContours(calm.values, calm.cols, calm.rows, levels, calm.step, calm.step), (level) => {
    const label = `${Math.round(convertTemp(level))} ${temperatureUnit()}`;
    return level === 0
      ? { width: 2.4, color: '#22e3f5', dash: [8, 5], label, textColor: '#8ff4ff' }
      : { width: 1, color: 'rgba(255, 255, 255, 0.42)', dash: [4, 5], label };
  });
}

// --- Wolken ----------------------------------------------------------------------------------------

/** Bedeckungsgrad: auf dunkler Karte weiß, auf heller grau. */
export function drawClouds(ctx, vp, { field, isDark }) {
  const grid = gridOf(vp, 12);
  const shade = isDark ? [226, 232, 240] : [71, 85, 105];
  paint(ctx, grid, valuesOf(grid, (lat, lon) => sampleLayer(field, 'clouds', lat, lon)), (cover) => (cover < 8 ? null : [...shade, ((cover - 8) / 92) * 0.66]));
}

// --- Luftdruck ---------------------------------------------------------------------------------------

/** Abstand der Isobaren: so, dass im Ausschnitt etwa vier bis zehn Linien liegen. */
export function isobarStep(range) {
  return range < 8 ? 1 : (range < 20 ? 2 : (range < 45 ? 4 : 8));
}

/** Abstand der Punkte, unter denen ein Kern gesucht wird, in Grad Breite. Enger täuscht das Gebirge welche vor. */
const CENTER_STEP = 2;
/** Mit weniger Reihen oder Spalten ist der Ausschnitt zu klein für ein Hoch oder Tief. */
const CENTER_MIN_POINTS = 5;

/** Hoch- und Tiefdruckkerne: Punkte, die alle Nachbarn über- oder unterbieten. Nur im großen Maßstab. */
export function pressureCenters({ lattice, layers: { pressure } }) {
  const { rows, cols, step, lonStep, row0, col0 } = lattice;
  const every = Math.max(1, Math.round(CENTER_STEP / step));
  // Nur Gitterpunkte, die auch das gröbere Gitter hätte: Beim Verschieben bleibt die Auswahl dieselbe
  const pick = (first, count) => Array.from({ length: count }, (_, i) => i).filter((i) => (first + i) % every === 0);
  const [pickedRows, pickedCols] = [pick(row0, rows), pick(col0, cols)];
  if (pickedRows.length < CENTER_MIN_POINTS || pickedCols.length < CENTER_MIN_POINTS) return [];
  const centers = [];
  for (let r = 1; r < pickedRows.length - 1; r++) {
    for (let c = 1; c < pickedCols.length - 1; c++) {
      const value = pressure[pickedRows[r] * cols + pickedCols[c]];
      const around = [];
      for (let y = r - 1; y <= r + 1; y++) for (let x = c - 1; x <= c + 1; x++) if (y !== r || x !== c) around.push(pressure[pickedRows[y] * cols + pickedCols[x]]);
      if (Number.isNaN(value) || around.some(Number.isNaN)) continue;
      const mean = around.reduce((a, b) => a + b, 0) / around.length;
      const isHigh = around.every((v) => v < value);
      if ((isHigh || around.every((v) => v > value)) && Math.abs(value - mean) >= 1) {
        centers.push({ lat: (row0 + pickedRows[r]) * step, lon: (col0 + pickedCols[c]) * lonStep, pressure: value, isHigh });
      }
    }
  }
  return centers;
}

export function drawPressure(ctx, vp, { field }, project) {
  const grid = gridOf(vp, 12);
  const values = valuesOf(grid, (lat, lon) => sampleLayer(field, 'pressure', lat, lon));
  // 1013 hPa ist der Normaldruck: darunter rötlich, darüber bläulich, je weiter weg, desto kräftiger
  paint(ctx, grid, values, (p) => [...(p < 1013.25 ? [239, 68, 68] : [59, 130, 246]), Math.min(1, Math.abs(p - 1013.25) / 30) * 0.42]);
  const calm = coarsen(grid, values);
  let [min, max] = [Infinity, -Infinity];
  for (const p of calm.values) {
    if (p < min) min = p;
    if (p > max) max = p;
  }
  if (!(max > min)) return;
  const step = isobarStep(max - min);
  const levels = [];
  for (let p = Math.ceil(min / step) * step; p <= max; p += step) levels.push(p);
  drawContours(ctx, vp, extractIsobarContours(calm.values, calm.cols, calm.rows, levels, calm.step, calm.step), (level) =>
    ({ width: level % 20 === 0 ? 2.2 : 1.4, color: 'rgba(191, 219, 254, 0.8)', label: `${level} hPa` }));

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const center of pressureCenters(field)) {
    const { x, y } = project(center.lat, center.lon);
    if (x < 24 || y < 60 || x > vp.width - 24 || y > vp.height - 120) continue;
    ctx.fillStyle = center.isHigh ? '#2563eb' : '#dc2626';
    ctx.beginPath();
    ctx.arc(x, y, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 16px system-ui, sans-serif';
    ctx.fillText(center.isHigh ? 'H' : 'T', x, y + 1);
    ctx.font = '700 12px system-ui, sans-serif';
    ctx.fillText(formatNumber(Math.round(center.pressure)).replace('.', ''), x, y + 24);
  }
  ctx.restore();
}

// --- Gewitterneigung -----------------------------------------------------------------------------------

/** @type {Array<[number, number[]]>} CAPE in J/kg: Energie, die für Gewitter bereitsteht */
export const CAPE_COLORS = [[250, [253, 224, 71, 0]], [500, [250, 204, 21, 0.2]], [1000, [249, 115, 22, 0.32]], [2000, [239, 68, 68, 0.4]], [3500, [190, 24, 93, 0.5]]];

export function drawStormEnergy(ctx, vp, { field }) {
  const grid = gridOf(vp, 12);
  paint(ctx, grid, valuesOf(grid, (lat, lon) => sampleLayer(field, 'cape', lat, lon)), (cape) => (cape <= 250 ? null : colorBetween(CAPE_COLORS, cape)));
}

// --- Pollen ----------------------------------------------------------------------------------------------

/** Farbe je Belastungsklasse von „Gering“ bis „Sehr hoch“, wie die Stufen in styles/tokens.css */
export const POLLEN_COLORS = [[255, 209, 102], [255, 159, 10], [255, 69, 58], [191, 90, 242]];

/** Pollenbelastung in den Farben der Belastungsklassen. */
export function drawPollen(ctx, vp, { pollenField, mode, profile }) {
  const grid = gridOf(vp, 14);
  const values = valuesOf(grid, (lat, lon) => {
    const top = pollenAt(pollenField, lat, lon, mode, profile)?.[0];
    return top && top.level >= 1 ? top.level + Math.min(0.99, top.ratio) : NaN;
  });
  paint(ctx, grid, values, (v) => [...POLLEN_COLORS[Math.floor(v) - 1], 0.28 + (v % 1) * 0.36]);
}
