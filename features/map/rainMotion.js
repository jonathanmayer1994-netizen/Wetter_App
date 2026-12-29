/**
 * BEST WEATHER — Zugbahn des Regens zwischen zwei Stunden der Vorhersage
 *
 * Die Raster nennen eine Menge je Stunde. Würde die Karte dazwischen nur überblenden, stünde jedes Regengebiet halb an der alten
 * und halb an der neuen Stelle. Deshalb sucht sie für Blöcke von rund 35 km, wohin sich das Muster verschiebt. Erkennt sie keine
 * Verlagerung, etwa bei Stau an den Bergen, bleibt der Regen stehen und ändert nur seine Stärke.
 *
 * Eingestellt am 28.12.2026 an gemessenem Radar: Eine ausgelassene Stunde zwischen zwei bekannten traf der Zug des Regens um rund
 * 6 % genauer als das Überblenden.
 */

import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';

/** Kantenlänge einer Suchzelle: fein genug für Schauerlinien, grob genug für eine schnelle Suche */
const CELL_KM = 4.4;
/** Alle folgenden Längen in Suchzellen. Weiter als rund 80 km in der Stunde zieht Regen selten. */
const BLOCK = 8;
const PATCH = 15;
/** Verglichen wird jede dritte Zelle; das findet dieselben Wege in weniger als der halben Zeit. */
const SAMPLE_STEP = 3;
const REACH = 18;
const COARSE_STEP = 3;
const SAMPLES = (Math.floor((2 * PATCH) / SAMPLE_STEP) + 1) ** 2;
/** Nur wenn das verschobene Muster besser passt als das stehende, gilt es als Verlagerung. */
const MOVED_BELOW = 0.95;
/** Aufschlag je Suchzelle, damit bei gleicher Güte die kürzere Strecke gewinnt */
const LENGTH_PENALTY = 0.004;
const SMOOTHING_ROUNDS = 8;

/**
 * @typedef {{ row0: number, col0: number, step: number, rows: number, cols: number, dRow: Float32Array, dCol: Float32Array }} RainMotion
 *   Wege in Rasterzellen je Stunde, `row0`/`col0` Mitte des ersten Blocks
 */

/** Wurzel der Rate auf Suchzellen, deren Lage nicht vom Ausschnitt abhängt; NaN, wo eine Angabe fehlt. */
function coarsen({ row0, col0, rows, cols, values }, factor) {
  const [top, left] = [Math.ceil(row0 / factor), Math.ceil(col0 / factor)];
  const height = Math.floor((row0 + rows) / factor) - top;
  const width = Math.floor((col0 + cols) / factor) - left;
  const out = new Float32Array(Math.max(0, height * width));
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      let sum = 0;
      for (let y = 0; y < factor; y++) {
        const at = ((top + r) * factor + y - row0) * cols + (left + c) * factor - col0;
        for (let x = 0; x < factor; x++) sum += values[at + x] === NO_RAIN_VALUE ? NaN : values[at + x];
      }
      out[r * width + c] = Math.sqrt((sum * RAIN_UNIT) / (factor * factor));
    }
  }
  return { top, left, width, height, values: out };
}

/**
 * Mittlerer Unterschied, wenn das Muster um (dy, dx) zieht; der Block liegt auf halbem Weg. Steht schon fest, dass er über `limit`
 * liegt, wird nicht weitergerechnet.
 */
function mismatch(a, b, row, col, dy, dx, limit = Infinity) {
  const [ay, ax] = [row - (dy >> 1), col - (dx >> 1)];
  const [by, bx] = [ay + dy, ax + dx];
  const penalty = LENGTH_PENALTY * Math.sqrt(dy * dy + dx * dx);
  const maxSum = (limit - penalty) * SAMPLES;
  let sum = 0;
  let count = 0;
  for (let y = -PATCH; y <= PATCH; y += SAMPLE_STEP) {
    if (ay + y < 0 || by + y < 0 || ay + y >= a.height || by + y >= a.height) continue;
    for (let x = -PATCH; x <= PATCH; x += SAMPLE_STEP) {
      if (ax + x < 0 || bx + x < 0 || ax + x >= a.width || bx + x >= a.width) continue;
      const difference = a.values[(ay + y) * a.width + ax + x] - b.values[(by + y) * a.width + bx + x];
      if (difference !== difference) continue;
      sum += difference < 0 ? -difference : difference;
      count++;
    }
    if (sum > maxSum) return Infinity;
  }
  // Ohne die Hälfte der Vergleichsstellen wäre das Ergebnis Zufall
  return count * 2 < SAMPLES ? Infinity : sum / count + penalty;
}

/** Bester Weg eines Blocks und sein Gewicht: 0, wo es trocken ist. */
function searchBlock(a, b, row, col) {
  const still = mismatch(a, b, row, col, 0, 0);
  if (!Number.isFinite(still)) return [0, 0, 0];
  let wetness = 0;
  for (let y = Math.max(0, row - PATCH); y < Math.min(a.height, row + PATCH); y += SAMPLE_STEP) {
    for (let x = Math.max(0, col - PATCH); x < Math.min(a.width, col + PATCH); x += SAMPLE_STEP) {
      wetness += (a.values[y * a.width + x] || 0) + (b.values[y * a.width + x] || 0);
    }
  }
  if (wetness === 0) return [0, 0, 0];
  let best = [still, 0, 0];
  const tryAt = (dy, dx) => {
    const cost = mismatch(a, b, row, col, dy, dx, best[0]);
    if (cost < best[0]) best = [cost, dy, dx];
  };
  for (let dy = -REACH; dy <= REACH; dy += COARSE_STEP) for (let dx = -REACH; dx <= REACH; dx += COARSE_STEP) tryAt(dy, dx);
  const [, midY, midX] = best;
  for (let dy = midY - 2; dy <= midY + 2; dy++) for (let dx = midX - 2; dx <= midX + 2; dx++) tryAt(dy, dx);
  return best[0] < still * MOVED_BELOW ? [best[1], best[2], wetness] : [0, 0, wetness];
}

/**
 * Wege des Regens von einer Stunde zur nächsten oder null, wenn der Ausschnitt dafür zu klein ist.
 * @param {import('./rainGrid.js').RainWindow} from
 * @param {import('./rainGrid.js').RainWindow} to gleicher Ausschnitt, eine Stunde später
 * @param {number} cellKm Zellweite des Rasters
 * @returns {RainMotion | null}
 */
export function findMotion(from, to, cellKm) {
  if (from.row0 !== to.row0 || from.col0 !== to.col0 || from.rows !== to.rows || from.cols !== to.cols) return null;
  const factor = Math.max(1, Math.round(CELL_KM / cellKm));
  const [a, b] = [coarsen(from, factor), coarsen(to, factor)];
  const [firstRow, firstCol] = [Math.ceil(a.top / BLOCK), Math.ceil(a.left / BLOCK)];
  const rows = Math.floor((a.top + a.height - 1) / BLOCK) - firstRow + 1;
  const cols = Math.floor((a.left + a.width - 1) / BLOCK) - firstCol + 1;
  if (rows < 2 || cols < 2) return null;

  const blockAt = (i) => searchBlock(a, b, (firstRow + Math.floor(i / cols)) * BLOCK - a.top, (firstCol + (i % cols)) * BLOCK - a.left);
  let field = Array.from({ length: rows * cols }, (_, i) => blockAt(i));
  // Nachbarn mitteln: glättet Ausreißer und gibt trockenen Blöcken den Weg des Regens daneben
  for (let round = 0; round < SMOOTHING_ROUNDS; round++) {
    field = field.map((_, i) => {
      const [r, c] = [Math.floor(i / cols), i % cols];
      let [sumY, sumX, sum] = [0, 0, 0];
      for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) {
        for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) {
          const [dy, dx, weight] = field[y * cols + x];
          const share = weight * (y === r ? 2 : 1) * (x === c ? 2 : 1);
          sumY += dy * share;
          sumX += dx * share;
          sum += share;
        }
      }
      return sum > 0 ? [sumY / sum, sumX / sum, sum / 16] : [0, 0, 0];
    });
  }
  const center = (first) => first * BLOCK * factor + (factor - 1) / 2;
  return {
    row0: center(firstRow), col0: center(firstCol), step: BLOCK * factor, rows, cols,
    dRow: Float32Array.from(field, ([dy]) => dy * factor), dCol: Float32Array.from(field, ([, dx]) => dx * factor)
  };
}

/** Weg an einer Stelle des Rasters, zwischen den Blöcken gemittelt. @param {RainMotion} motion @param {Float32Array} values */
export function motionAtCell(motion, values, row, col) {
  const { step, cols } = motion;
  const y = Math.max(0, Math.min(motion.rows - 1.001, (row - motion.row0) / step));
  const x = Math.max(0, Math.min(cols - 1.001, (col - motion.col0) / step));
  const r = y | 0;
  const c = x | 0;
  const fy = y - r;
  const fx = x - c;
  const i = r * cols + c;
  return (values[i] * (1 - fx) + values[i + 1] * fx) * (1 - fy) + (values[i + cols] * (1 - fx) + values[i + cols + 1] * fx) * fy;
}
