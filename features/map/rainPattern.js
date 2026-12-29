/**
 * BEST WEATHER — Regenbild aus einem Ensemble
 *
 * Das Mittel aus 20 Modellläufen trifft gut, verwischt Schauer aber zu großen, schwachen Flächen; der mittlere Lauf lässt
 * verstreute Schauer ganz verschwinden. Deshalb bekommt jede Umgebung von rund 50 km so viel nasse Fläche, wie die Läufe dort im
 * Schnitt haben: Nass bleiben die Stellen mit dem höchsten Mittel, und die Menge der Umgebung bleibt erhalten. Sind sich alle
 * Läufe einig, bleibt das Mittel unverändert. Das Vorgehen folgt dem „localized probability matching“ der Fachliteratur.
 *
 * Geprüft am 27. und 28.12.2026 am geeichten Radar des DWD, 46 Vorhersagestunden je in Nord- und Süddeutschland: im Umkreis von
 * 15 bis 45 km so treffsicher wie der mittlere Lauf oder besser, mit 1,2- bis 1,8-mal so vielen Einzelheiten.
 *
 * Dieselbe Rechnung hält den Übergang zwischen zwei Quellen scharf (rainBlend.js).
 */

import { NO_RAIN_VALUE } from './rainFile.js';
import { readRainImage } from './rainImage.js';

/** Halbe Kantenlänge der Umgebung und Abstand der Stützstellen in Zellen von rund 2 km */
const REACH = 12;
const NODE_STEP = 12;
/** Für eine Umgebung genügt jede zweite Zelle. */
const SAMPLE_STRIDE = 2;
/** So weit muss das Mittel über den Ausschnitt hinausreichen, damit Nachbarfelder ohne Naht aneinanderpassen. */
export const PATTERN_MARGIN = REACH + NODE_STEP;
/** Höchstens so stark werden die verbleibenden Schauer angehoben. */
const MAX_GAIN = 4;
/** Die Wahrscheinlichkeit kommt in Prozent und wird wie Mengen in Hundertsteln gelesen. */
export const FULL_PROBABILITY = 100 * 100;

/**
 * @typedef {object} PatternNodes Stützstellen alle `NODE_STEP` Zellen, von Süd nach Nord und West nach Ost
 * @property {number} firstRow Zeile der ersten Stützstelle, gezählt in Stützstellen ab dem Rand des Rasters
 * @property {number} firstCol
 * @property {number} cols
 * @property {Float32Array} threshold Bis hierhin ist es trocken,
 * @property {Float32Array} offset darüber wird das abgezogen
 * @property {Float32Array} gain und so verstärkt.
 */

/** Mengen einer Umgebung; wiederverwendet, weil die Rechnung je Bild einige Tausend Mal läuft */
const around = new Uint16Array((2 * REACH + 1) ** 2);

/** Umgebung einer Stützstelle; `reach` und `stride` in Zellen der übergebenen Felder */
function nodeAt(mean, probability, { rows, cols, row, col, reach, stride }) {
  let count = 0;
  let total = 0;
  let chance = 0;
  for (let r = Math.max(0, row - reach); r <= Math.min(rows - 1, row + reach); r += stride) {
    for (let c = Math.max(0, col - reach); c <= Math.min(cols - 1, col + reach); c += stride) {
      const i = r * cols + c;
      if (mean[i] === NO_RAIN_VALUE || probability[i] === NO_RAIN_VALUE) continue;
      around[count++] = mean[i];
      total += mean[i];
      chance += probability[i] / FULL_PROBABILITY;
    }
  }
  if (!total) return { threshold: 0, offset: 0, gain: 1 };
  const amounts = around.subarray(0, count).sort();
  const dryShare = Math.max(0, 1 - chance / amounts.length);
  const dry = Math.round(dryShare * amounts.length);
  const threshold = dry ? amounts[dry - 1] : 0;
  // Bei verstreuten Schauern laufen die Ränder aus, bei geschlossenem Regen bleiben die Mengen, wie sie sind
  const offset = threshold * dryShare;
  let rest = 0;
  for (let i = 0; i < count; i++) if (amounts[i] > threshold) rest += amounts[i] - offset;
  return { threshold, offset, gain: Math.min(MAX_GAIN, total / Math.max(rest, 1)) };
}

/**
 * @param {Uint16Array | Uint8Array} mean Mittel aller Läufe in 0,01 mm/h
 * @param {Uint16Array | Uint8Array} probability Anteil der Läufe mit Regen in 0,01 %
 * @param {{ row0: number, col0: number, rows: number, cols: number }} place Lage im Raster; die Stützstellen hängen nicht vom Ausschnitt ab
 * @param {1 | 2} [spacing] 2, wenn die Felder nur jede zweite Zelle enthalten; `place` zählt dann in diesen
 * @returns {PatternNodes}
 */
export function patternNodes(mean, probability, { row0, col0, rows, cols }, spacing = 1) {
  const step = NODE_STEP / spacing;
  const [firstRow, firstCol] = [Math.floor(row0 / step), Math.floor(col0 / step)];
  const nodeRows = Math.floor((row0 + rows - 1) / step) - firstRow + 2;
  const nodeCols = Math.floor((col0 + cols - 1) / step) - firstCol + 2;
  const count = nodeRows * nodeCols;
  const nodes = { firstRow, firstCol, cols: nodeCols, threshold: new Float32Array(count), offset: new Float32Array(count), gain: new Float32Array(count) };
  for (let i = 0; i < count; i++) {
    const { threshold, offset, gain } = nodeAt(mean, probability, {
      rows, cols, row: (firstRow + Math.floor(i / nodeCols)) * step - row0, col: (firstCol + (i % nodeCols)) * step - col0,
      reach: REACH / spacing, stride: SAMPLE_STRIDE / spacing
    });
    nodes.threshold[i] = threshold;
    nodes.offset[i] = offset;
    nodes.gain[i] = gain;
  }
  return nodes;
}

/** Wert einer Stelle des Rasters nach den Stützstellen ringsum; `value` in 0,01 mm/h. @param {PatternNodes} nodes */
export function restoreAt(nodes, value, row, col) {
  // Läuft je Bild rund hunderttausendmal, deshalb ohne Zwischenlisten
  if (value === 0) return 0;
  const y = row / NODE_STEP - nodes.firstRow;
  const x = col / NODE_STEP - nodes.firstCol;
  const [fy, fx] = [y - Math.floor(y), x - Math.floor(x)];
  const i = Math.floor(y) * nodes.cols + Math.floor(x);
  const { threshold, offset, gain, cols } = nodes;
  const a = (1 - fx) * (1 - fy);
  const b = fx * (1 - fy);
  const d = (1 - fx) * fy;
  const e = fx * fy;
  const between = (/** @type {Float32Array} */ values) => values[i] * a + values[i + 1] * b + values[i + cols] * d + values[i + cols + 1] * e;
  return value > between(threshold) ? (value - between(offset)) * between(gain) : 0;
}

/**
 * @param {Uint16Array | Uint8Array} mean
 * @param {Uint16Array | Uint8Array} probability
 * @param {{ row0: number, col0: number, rows: number, cols: number }} place alle drei wie bei `patternNodes`
 * @returns {Uint16Array}
 */
export function restorePattern(mean, probability, place) {
  const nodes = patternNodes(mean, probability, place);
  const { row0, col0, rows, cols } = place;
  const out = new Uint16Array(mean.length);
  for (let r = 0, i = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++, i++) {
      const isMissing = mean[i] === NO_RAIN_VALUE || probability[i] === NO_RAIN_VALUE;
      out[i] = isMissing ? NO_RAIN_VALUE : Math.min(NO_RAIN_VALUE - 1, Math.round(restoreAt(nodes, mean[i], row0 + r, col0 + c)));
    }
  }
  return out;
}

/** Ausschnitt mit dem Rand, den die Rechnung braucht. @param {import('./rainFile.js').RasterArea} area */
export const withPatternMargin = ({ row0, row1, col0, col1 }) => ({
  row0: row0 - PATTERN_MARGIN, row1: row1 + PATTERN_MARGIN, col0: col0 - PATTERN_MARGIN, col1: col1 + PATTERN_MARGIN
});

/**
 * Regenbild einer Stunde aus den beiden Dateien des Ensembles.
 * @param {ArrayBuffer} meanBuffer
 * @param {ArrayBuffer} probabilityBuffer beide mit dem Rand aus `withPatternMargin`
 * @param {Parameters<typeof readRainImage>[1]} target
 * @returns {import('./rainFile.js').RainFile}
 */
export function readRainPattern(meanBuffer, probabilityBuffer, { raster, area, startMs }) {
  const wide = { raster, area: withPatternMargin(area), startMs };
  const [mean, probability] = [meanBuffer, probabilityBuffer].map((buffer) => readRainImage(buffer, wide));
  const pattern = restorePattern(mean.rates, probability.rates, mean);
  const [rows, cols] = [area.row1 - area.row0 + 1, area.col1 - area.col0 + 1];
  const rates = new Uint16Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const from = (r + PATTERN_MARGIN) * mean.cols + PATTERN_MARGIN;
    rates.set(pattern.subarray(from, from + cols), r * cols);
  }
  return { row0: area.row0, col0: area.col0, rows, cols, startMs, hours: 1, rates };
}
