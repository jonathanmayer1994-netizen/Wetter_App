/**
 * BEST WEATHER — Übergang von einer Quelle zur nächsten
 *
 * Beim einfachen Überblenden stehen die Schauer beider Quellen halb durchsichtig nebeneinander: Das Bild wird blass und bekommt zu
 * viel nasse Fläche. Deshalb gelten die beiden Quellen hier wie zwei verschieden gewichtete Modellläufe. Die Rechnung aus
 * rainPattern.js gibt der Mischung die nasse Fläche und die Stärke zurück, die beide im gewichteten Schnitt haben. An keiner Stelle
 * regnet es dabei stärker als in der stärkeren der beiden Quellen.
 */

import { WET_RATE } from '../../core/conditions.js';
import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';
import { FULL_PROBABILITY, patternNodes, restorePattern } from './rainPattern.js';
import { carrySampler } from './radarCarry.js';

const HOUR = 60 * 60 * 1000;
/** So lange vor seinem Ende gibt der kürzere Lauf nach und nach an den längeren ab. */
const HANDOVER_MS = 3 * HOUR;
/** Für die Stützstellen genügt jede zweite Zelle. */
const SPACING = 2;
const WET_VALUE = WET_RATE / RAIN_UNIT;

/** Gewicht eines Laufs, der bei `endMs` aufhört, zum Zeitpunkt `ms`: 1, dann in drei Stunden auf 0. */
export const handoverShare = (ms, endMs) => Math.max(0, Math.min(1, (endMs - ms) / HANDOVER_MS));

/** Mischt zwei Raten in 0,01 mm/h und legt Mittel und Anteil der nassen Quellen ab; fehlt eine, zählt die andere allein. */
function mixInto(mean, probability, i, a, b, share) {
  if (a === NO_RAIN_VALUE && b === NO_RAIN_VALUE) {
    mean[i] = NO_RAIN_VALUE;
    probability[i] = NO_RAIN_VALUE;
    return;
  }
  const weight = a === NO_RAIN_VALUE ? 0 : (b === NO_RAIN_VALUE ? 1 : share);
  mean[i] = Math.round((weight ? a * weight : 0) + (weight < 1 ? b * (1 - weight) : 0));
  probability[i] = Math.round(((a >= WET_VALUE ? weight : 0) + (b >= WET_VALUE ? 1 - weight : 0)) * FULL_PROBABILITY);
}

/**
 * Übergang zwischen zwei Fenstern desselben Rasters.
 * @param {import('./rainGrid.js').RainWindow} a
 * @param {import('./rainGrid.js').RainWindow} b gleicher Ausschnitt
 * @param {number} share Gewicht von `a`
 * @returns {import('./rainGrid.js').RainWindow}
 */
export function blendWindows(a, b, share) {
  const [mean, probability] = [new Uint16Array(a.values.length), new Uint16Array(a.values.length)];
  for (let i = 0; i < mean.length; i++) mixInto(mean, probability, i, a.values[i], b.values[i], share);
  const values = restorePattern(mean, probability, a);
  const known = (/** @type {number} */ value) => (value === NO_RAIN_VALUE ? 0 : value);
  for (let i = 0; i < values.length; i++) if (values[i] !== NO_RAIN_VALUE) values[i] = Math.min(values[i], Math.max(known(a.values[i]), known(b.values[i])));
  return { ...a, values };
}

/**
 * Stützstellen, mit denen die Karte die Mischung aus mitgezogenem Radarbild und Modell je Bildpunkt wieder scharf rechnet. Das Radar
 * behält so seine 1 km.
 * @param {import('./rainGrid.js').RainWindow} window Modell
 * @param {import('./rainFile.js').Raster} raster des Modells
 * @param {import('./radarCarry.js').RadarCarry} carry
 */
export function carryNodes(window, raster, carry) {
  // Fenster beginnen an geraden Zellen (WINDOW_SNAP), damit die Stützstellen nicht vom Ausschnitt abhängen
  const place = { row0: window.row0 / SPACING, col0: window.col0 / SPACING, rows: Math.ceil(window.rows / SPACING), cols: Math.ceil(window.cols / SPACING) };
  const lats = Float64Array.from({ length: place.rows }, (_, r) => raster.lat0 + (window.row0 + r * SPACING) * raster.latStep);
  const lons = Float64Array.from({ length: place.cols }, (_, c) => raster.lon0 + (window.col0 + c * SPACING) * raster.lonStep);
  const carriedAt = carrySampler(carry, lats, lons, new Map());
  const [mean, probability] = [new Uint16Array(place.rows * place.cols), new Uint16Array(place.rows * place.cols)];
  for (let r = 0, i = 0; r < place.rows; r++) {
    for (let c = 0; c < place.cols; c++, i++) {
      const carried = carriedAt(r, c);
      const a = carried === carried ? Math.round(carried / RAIN_UNIT) : NO_RAIN_VALUE;
      mixInto(mean, probability, i, a, window.values[r * SPACING * window.cols + c * SPACING], carry.share);
    }
  }
  return patternNodes(mean, probability, place, SPACING);
}
