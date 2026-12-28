/**
 * BEST WEATHER — Regenvorhersage der Karte aus allen Rastern
 *
 * Setzt die Raster aus rainSources.js zu einem Wert zusammen: Das feinste, das eine Angabe hat, zählt; das 1-km-Modell teilt sich
 * das Gewicht mit dem 2-km-Ensemble. Zwischen zwei Stunden zieht der Regen auf seiner Bahn weiter (rainMotion.js). Karte und
 * angetippter Punkt benutzen dieselbe Rechnung. Kurz nach dem Ende der Radar-Vorhersage zählt ihr letztes Bild noch mit (radarCarry.js).
 */

import { carrySampler, radarCarryAt } from './radarCarry.js';
import { rainAtCell, RainRaster, rasterWindow } from './rainGrid.js';
import { findMotion, motionAtCell } from './rainMotion.js';
import { GEOSPHERE, ICON_D2, ICON_EU } from './rainSources.js';

const HOUR = 60 * 60 * 1000;
/** So weit reicht das Ensemble auch kurz vor dem nächsten Lauf; die Stunden danach kommen aus ICON-EU. */
const D2_REACH_MS = 42 * HOUR;

/** Kommt so lange nichts, hängt der Dienst: Dann ist das grobe Punktgitter besser als eine leere Karte. */
const MAX_WAIT_MS = 6 * 1000;

/** Liegt der Ausschnitt ganz im Inneren eines Rasters? @param {import('./rainSources.js').RainSource} source */
const isInside = ({ shareAt }, { south, north, west, east }) => (
  [[south, west], [south, east], [north, west], [north, east]].every(([lat, lon]) => shareAt(lat, lon) === 1)
);

/** Hat der Ausschnitt überall Regen aus einem Raster? Dann braucht er kein dichtes Punktgitter. */
export const hasRainRaster = (bounds) => isInside(ICON_EU, bounds);

const fine = new RainRaster(GEOSPHERE);
const middle = new RainRaster(ICON_D2);
const coarse = new RainRaster(ICON_EU, (bounds, hourMs) => !isInside(ICON_D2, bounds) || hourMs >= Date.now() + D2_REACH_MS || middle.failedAt > 0);
/** Von grob nach fein */
const RASTERS = [coarse, middle, fine];

/** @typedef {import('./rainGrid.js').RainWindow} RainWindow */
/** @typedef {{ source: import('./rainSources.js').RainSource, now: RainWindow, next: RainWindow | null }} RainLayer */
/**
 * @typedef {object} RainMoment Vorhersage eines Zeitpunkts
 * @property {number} part Anteil der Stunde, der vergangen ist
 * @property {RainLayer[]} layers von grob nach fein
 * @property {{ raster: import('./rainFile.js').Raster, field: import('./rainMotion.js').RainMotion } | null} motion
 * @property {import('./radarCarry.js').RadarCarry | null} [carry] letztes Radarbild, solange es noch zählt
 */

/** @type {WeakMap<object, { to: object, field: import('./rainMotion.js').RainMotion | null }>} */
const knownMotion = new WeakMap();

function motionOf(layers, part, { south, north, west, east }) {
  if (part === 0) return null;
  const moving = layers.filter(({ next }) => next);
  // Das 1-km-Modell zeigt einen einzelnen Lauf; für die Zugbahn ist das ruhigere Ensemble besser
  const best = moving.find(({ source }) => source === ICON_D2 && source.shareAt((south + north) / 2, (west + east) / 2) > 0) || moving[0];
  if (!best) return null;
  let known = knownMotion.get(best.now);
  if (known?.to !== best.next) {
    known = { to: best.next, field: findMotion(best.now, best.next, best.source.cellKm) };
    knownMotion.set(best.now, known);
  }
  return known.field && { raster: best.source.raster, field: known.field };
}

/** @param {RainMoment['layers']} layers */
export function buildRainMoment(layers, part, bounds, carry = null) {
  return layers.length || carry ? { part, layers, motion: motionOf(layers, part, bounds), carry } : null;
}

/** @type {null | (() => void)} */
let notify = null;
let waitTimer = null;

export const RainField = {
  /** Lädt, was für Ausschnitt und Zeit fehlt. */
  request(bounds, ms, delayMs) {
    for (const raster of RASTERS) raster.request(bounds, ms, delayMs);
    clearTimeout(waitTimer);
    waitTimer = this.isPending(ms, bounds) ? setTimeout(() => notify?.(), MAX_WAIT_MS + 100) : null;
  },

  /** @param {() => void} onChange */
  setOnChange(onChange) {
    notify = onChange;
    for (const raster of RASTERS) {
      raster.onChange = () => {
        // Fällt das Ensemble aus, übernimmt ICON-EU alle Stunden
        if (middle.failedAt) coarse.load();
        onChange();
      };
    }
  },

  /**
   * Fehlt der Regen nur, weil ein Raster noch lädt? Dann zeichnet die Karte nichts, statt für einen Moment grobe Flächen aus dem
   * Punktgitter zu zeigen.
   */
  isPending(ms, bounds) {
    if (!coarse.wanted || !hasRainRaster(bounds) || RASTERS.some((raster) => raster.windowAt(ms, bounds))) return false;
    if (Date.now() - Math.max(coarse.progressAt, middle.progressAt) > MAX_WAIT_MS) return false;
    return !coarse.failedAt || (isInside(ICON_D2, bounds) && !middle.failedAt);
  },

  /** Quellen für den Ausschnitt; schon vor dem Laden genannt, damit die Zeile darunter nicht wächst und die Leiste verschiebt. */
  sourcesFor: (bounds) => RASTERS.filter(({ source }) => rasterWindow(source.raster, bounds)).map(({ source }) => source.id),

  /** @returns {RainMoment | null} */
  momentAt(ms, bounds) {
    const hourMs = Math.floor(ms / HOUR) * HOUR;
    const part = (ms - hourMs) / HOUR;
    const layers = RASTERS.map((raster) => ({
      source: raster.source, now: raster.windowAt(hourMs, bounds), next: part > 0 ? raster.windowAt(hourMs + HOUR, bounds) : null
    })).filter(({ now }) => now);
    return buildRainMoment(layers, part, bounds, radarCarryAt(ms));
  }
};

const cellsOf = (values, start, step) => Float64Array.from(values, (v) => (v - start) / step);

/** Alles, was nur vom Ausschnitt abhängt: Lage der Rechenpunkte in einem Raster und dessen Anteil. */
function placeLayer(source, lats, lons) {
  const { lat0, lon0, latStep, lonStep } = source.raster;
  const share = new Float32Array(lats.length * lons.length);
  for (let r = 0; r < lats.length; r++) for (let c = 0; c < lons.length; c++) share[r * lons.length + c] = source.shareAt(lats[r], lons[c]);
  return { rows: cellsOf(lats, lat0, latStep), cols: cellsOf(lons, lon0, lonStep), share };
}

/** Weg je Rechenpunkt in Grad je Stunde. */
function placeMotion({ raster, field }, lats, lons) {
  const [rows, cols] = [cellsOf(lats, raster.lat0, raster.latStep), cellsOf(lons, raster.lon0, raster.lonStep)];
  const [dLat, dLon] = [new Float32Array(rows.length * cols.length), new Float32Array(rows.length * cols.length)];
  for (let r = 0, i = 0; r < rows.length; r++) {
    for (let c = 0; c < cols.length; c++, i++) {
      dLat[i] = motionAtCell(field, field.dRow, rows[r], cols[c]) * raster.latStep;
      dLon[i] = motionAtCell(field, field.dCol, rows[r], cols[c]) * raster.lonStep;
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
export function rainSampler({ part, layers, motion, carry = null }, lats, lons, cache = new Map()) {
  const width = lons.length;
  const placed = layers.map(({ source, now, next }) => {
    if (!cache.has(source.id)) cache.set(source.id, placeLayer(source, lats, lons));
    return { now, next, blend: source.blend, cellKm: source.cellKm, latStep: source.raster.latStep, lonStep: source.raster.lonStep, ...cache.get(source.id) };
  }).reverse();
  if (motion && cache.get('motion')?.field !== motion.field) cache.set('motion', placeMotion(motion, lats, lons));
  const way = motion ? cache.get('motion') : null;
  const carriedAt = carry ? carrySampler(carry, lats, lons, cache) : null;

  // Läuft je Bild rund hunderttausendmal, deshalb ohne Zwischenlisten
  function layerRate(layer, r, c) {
    const row = layer.rows[r];
    const col = layer.cols[c];
    if (!layer.next) return rainAtCell(layer.now, row, col);
    if (way) {
      const dRow = way.dLat[r * width + c] / layer.latStep;
      const dCol = way.dLon[r * width + c] / layer.lonStep;
      const moved = rainAtCell(layer.now, row - part * dRow, col - part * dCol) * (1 - part)
        + rainAtCell(layer.next, row + (1 - part) * dRow, col + (1 - part) * dCol) * part;
      if (moved === moved) return moved;
    }
    const now = rainAtCell(layer.now, row, col);
    const next = rainAtCell(layer.next, row, col);
    return next === next ? now * (1 - part) + next * part : now;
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
      if (known > 0) return (rate / known) * (1 - carry.share) + carried * carry.share;
      // Noch kein Raster da: Das Radarbild zählt allein, mit seinem Gewicht gegenüber dem Punktgitter
      sampler.coverage = carry.share;
      return carried;
    }
  };
  return sampler;
}
