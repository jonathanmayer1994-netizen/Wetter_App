/**
 * BEST WEATHER — Regenrate an einer Stelle der Karte
 *
 * Rechnet einen Zeitpunkt aus rainField.js auf Orte um. Karte und angetippter Punkt benutzen dieselbe Rechnung.
 */

import { carrySampler } from './radarCarry.js';
import { RAIN_UNIT } from './rainFile.js';
import { rainAtCell, stepOf } from './rainGrid.js';
import { motionAtCell } from './rainMotion.js';
import { PACK_D2 } from './rainPackSource.js';
import { restoreAt } from './rainPattern.js';

const HOUR = 60 * 60 * 1000;

/** @typedef {import('./rainField.js').RainMoment} RainMoment */
/** @typedef {import('./rainPattern.js').PatternNodes} PatternNodes */

const cellsOf = (values, start, step) => Float64Array.from(values, (v) => (v - start) / step);

/** Alles, was nur vom Ausschnitt abhängt: Lage der Rechenpunkte in einem Raster und dessen Anteil. */
function placeLayer(source, lats, lons) {
  const { lat0, lon0, latStep, lonStep } = source.raster;
  const share = new Float32Array(lats.length * lons.length);
  for (let r = 0; r < lats.length; r++) for (let c = 0; c < lons.length; c++) share[r * lons.length + c] = source.shareAt(lats[r], lons[c]);
  return { rows: cellsOf(lats, lat0, latStep), cols: cellsOf(lons, lon0, lonStep), share };
}

/** Weg je Rechenpunkt in Grad je Stunde. */
function placeMotion({ raster, field, hours }, lats, lons) {
  const [rows, cols] = [cellsOf(lats, raster.lat0, raster.latStep), cellsOf(lons, raster.lon0, raster.lonStep)];
  const [dLat, dLon] = [new Float32Array(rows.length * cols.length), new Float32Array(rows.length * cols.length)];
  for (let r = 0, i = 0; r < rows.length; r++) {
    for (let c = 0; c < cols.length; c++, i++) {
      dLat[i] = motionAtCell(field, field.dRow, rows[r], cols[c]) * (raster.latStep / hours);
      dLon[i] = motionAtCell(field, field.dCol, rows[r], cols[c]) * (raster.lonStep / hours);
    }
  }
  return { field, dLat, dLon };
}

/**
 * Rechnet einen Zeitpunkt auf ein Gitter aus Breiten und Längen um.
 * @param {RainMoment} moment
 * @param {ArrayLike<number>} lats
 * @param {ArrayLike<number>} lons
 * @param {Map<any, any>} [cache] behält zwischen zwei Bildern desselben Ausschnitts, was gleich bleibt
 * @returns {{ rateAt: (r: number, c: number) => number, coverage: number, cellKm: number | null, hasRadar: boolean }} `rateAt` ist NaN ohne Angabe und
 *   setzt `coverage` (1 im Inneren, gegen 0 am Rand aller Raster) und `cellKm` (feinstes Raster mit Angabe) und `hasRadar` für dieselbe Stelle
 */
export function rainSampler({ layers, motion, carry = null, seam = null }, lats, lons, cache = new Map()) {
  const width = lons.length;
  const placed = layers.map(({ source, now, next, part }) => {
    if (!cache.has(source.id)) cache.set(source.id, placeLayer(source, lats, lons));
    const { latStep, lonStep } = source.raster;
    // Weg in Grad je Stunde → Weg in Zellen je Zeitschritt
    const hours = stepOf(source) / HOUR;
    return { now, next, part, blend: source.blend, cellKm: source.cellKm, perLat: hours / latStep, perLon: hours / lonStep, ...cache.get(source.id) };
  }).reverse();
  if (motion && cache.get('motion')?.field !== motion.field) cache.set('motion', placeMotion(motion, lats, lons));
  const way = motion ? cache.get('motion') : null;
  const carriedAt = carry ? carrySampler(carry, lats, lons, cache) : null;
  if (seam && !cache.has(PACK_D2.id)) cache.set(PACK_D2.id, placeLayer(PACK_D2, lats, lons));
  const seamPlace = seam ? cache.get(PACK_D2.id) : null;

  // Läuft je Bild rund hunderttausendmal, deshalb ohne Zwischenlisten
  function layerRate(layer, r, c) {
    const row = layer.rows[r];
    const col = layer.cols[c];
    const { part } = layer;
    if (!layer.next) return rainAtCell(layer.now, row, col);
    if (way) {
      const dRow = way.dLat[r * width + c] * layer.perLat;
      const dCol = way.dLon[r * width + c] * layer.perLon;
      const moved = rainAtCell(layer.now, row - part * dRow, col - part * dCol) * (1 - part)
        + rainAtCell(layer.next, row + (1 - part) * dRow, col + (1 - part) * dCol) * part;
      if (moved === moved) return moved;
    }
    const now = rainAtCell(layer.now, row, col);
    const next = rainAtCell(layer.next, row, col);
    return next === next ? now * (1 - part) + next * part : now;
  }

  /** Radarbild und Modell gemischt, an den Stützstellen wieder auf die Fläche und Stärke beider Quellen gebracht, nie stärker als die stärkere. */
  function mixWithRadar(rate, carried, r, c) {
    const mixed = rate * (1 - carry.share) + carried * carry.share;
    if (!seam) return mixed;
    const [row, col] = [seamPlace.rows[r], seamPlace.cols[c]];
    const restored = (/** @type {PatternNodes | null} */ nodes) => (nodes ? restoreAt(nodes, mixed / RAIN_UNIT, row, col) * RAIN_UNIT : mixed);
    const now = restored(seam.now);
    return Math.min(Math.max(rate, carried), seam.part > 0 ? now * (1 - seam.part) + restored(seam.next) * seam.part : now);
  }

  const sampler = {
    coverage: 0,
    cellKm: /** @type {number | null} */ (null),
    hasRadar: false,
    rateAt(r, c) {
      // Von fein nach grob: Sobald ein Raster allein zählt, sind die gröberen ohne Einfluss
      let rate = 0;
      let known = 0;
      let open = 1;
      let uncovered = 1;
      sampler.cellKm = null;
      for (const layer of placed) {
        const share = layer.share[r * width + c];
        if (share === 0) continue;
        const value = layerRate(layer, r, c);
        if (value !== value) continue;
        const weight = open * share * layer.blend;
        rate += weight * value;
        known += weight;
        open -= weight;
        uncovered *= 1 - share;
        sampler.cellKm ??= layer.cellKm;
        if (open < 0.001) break;
      }
      sampler.coverage = 1 - uncovered;
      const carried = carriedAt ? carriedAt(r, c) : NaN;
      sampler.hasRadar = carried === carried;
      if (!sampler.hasRadar) return known > 0 ? rate / known : NaN;
      if (known > 0) return mixWithRadar(rate / known, carried, r, c);
      // Noch kein Raster da: Das Radarbild zählt allein, mit seinem Gewicht gegenüber dem Punktgitter
      sampler.coverage = carry.share;
      return carried;
    }
  };
  return sampler;
}
