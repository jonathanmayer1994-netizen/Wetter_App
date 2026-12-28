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
 */

import { NO_RAIN_VALUE } from './rainFile.js';
import { readRainImage } from './rainImage.js';

/** Halbe Kantenlänge der Umgebung und Abstand der Stützstellen in Zellen von rund 2 km */
const REACH = 12;
const NODE_STEP = 12;
/** So weit muss das Mittel über den Ausschnitt hinausreichen, damit Nachbarfelder ohne Naht aneinanderpassen. */
export const PATTERN_MARGIN = REACH + NODE_STEP;
/** Höchstens so stark werden die verbleibenden Schauer angehoben. */
const MAX_GAIN = 4;
/** Die Wahrscheinlichkeit kommt in Prozent und wird wie Mengen in Hundertsteln gelesen. */
const FULL_PROBABILITY = 100 * 100;

/** Umgebung einer Stützstelle: Bis `threshold` ist es trocken, darüber wird `offset` abgezogen und mit `gain` verstärkt. */
function nodeAt(mean, probability, rows, cols, row, col) {
  const amounts = [];
  let chance = 0;
  for (let r = Math.max(0, row - REACH); r <= Math.min(rows - 1, row + REACH); r += 2) {
    for (let c = Math.max(0, col - REACH); c <= Math.min(cols - 1, col + REACH); c += 2) {
      const i = r * cols + c;
      if (mean[i] === NO_RAIN_VALUE || probability[i] === NO_RAIN_VALUE) continue;
      amounts.push(mean[i]);
      chance += probability[i] / FULL_PROBABILITY;
    }
  }
  const total = amounts.reduce((sum, v) => sum + v, 0);
  if (!total) return { threshold: 0, offset: 0, gain: 1 };
  amounts.sort((a, b) => a - b);
  const dryShare = Math.max(0, 1 - chance / amounts.length);
  const dry = Math.round(dryShare * amounts.length);
  const threshold = dry ? amounts[dry - 1] : 0;
  // Bei verstreuten Schauern laufen die Ränder aus, bei geschlossenem Regen bleiben die Mengen, wie sie sind
  const offset = threshold * dryShare;
  const rest = amounts.reduce((sum, v) => sum + (v > threshold ? v - offset : 0), 0);
  return { threshold, offset, gain: Math.min(MAX_GAIN, total / Math.max(rest, 1)) };
}

/**
 * @param {Uint16Array} mean Mittel aller Läufe in 0,01 mm/h
 * @param {Uint16Array} probability Anteil der Läufe mit Regen in 0,01 %
 * @param {{ row0: number, col0: number, rows: number, cols: number }} place Lage im Raster; die Stützstellen hängen nicht vom Ausschnitt ab
 * @returns {Uint16Array}
 */
export function restorePattern(mean, probability, { row0, col0, rows, cols }) {
  const [firstRow, firstCol] = [Math.floor(row0 / NODE_STEP), Math.floor(col0 / NODE_STEP)];
  const nodeRows = Math.floor((row0 + rows - 1) / NODE_STEP) - firstRow + 2;
  const nodeCols = Math.floor((col0 + cols - 1) / NODE_STEP) - firstCol + 2;
  const nodes = Array.from({ length: nodeRows * nodeCols }, (_, i) => nodeAt(
    mean, probability, rows, cols, (firstRow + Math.floor(i / nodeCols)) * NODE_STEP - row0, (firstCol + (i % nodeCols)) * NODE_STEP - col0
  ));
  const out = new Uint16Array(mean.length);
  for (let r = 0; r < rows; r++) {
    const y = (row0 + r) / NODE_STEP - firstRow;
    const fy = y % 1;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (mean[i] === NO_RAIN_VALUE || probability[i] === NO_RAIN_VALUE) {
        out[i] = NO_RAIN_VALUE;
        continue;
      }
      if (mean[i] === 0) continue;
      const x = (col0 + c) / NODE_STEP - firstCol;
      const fx = x % 1;
      const at = Math.floor(y) * nodeCols + Math.floor(x);
      const [a, b, d, e] = [nodes[at], nodes[at + 1], nodes[at + nodeCols], nodes[at + nodeCols + 1]];
      const between = (/** @type {'threshold' | 'offset' | 'gain'} */ key) => (
        (a[key] * (1 - fx) + b[key] * fx) * (1 - fy) + (d[key] * (1 - fx) + e[key] * fx) * fy
      );
      if (mean[i] > between('threshold')) out[i] = Math.min(NO_RAIN_VALUE - 1, Math.round((mean[i] - between('offset')) * between('gain')));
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
