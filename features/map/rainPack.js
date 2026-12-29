/**
 * BEST WEATHER — liest die aufbereiteten Regendateien (geschrieben von services/rain-map/rainpack.py, dort steht das Format)
 *
 * Eine Datei enthält ein Feld von 80 x 80 Zellen mit zwölf Bildern, eines je halbe Stunde. So lädt die Karte nur, was der Ausschnitt
 * und die Zeit der Leiste brauchen. Für trockene Felder gibt es keine Datei.
 */

import { inflateZlib } from '../../core/inflate.js';
import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';

export const PACK_TILE = 80;
export const BLOCK_STEPS = 12;
export const MISSING_CODE = 255;
const DRY_BELOW = 0.1;
const STEPS_PER_DOUBLING = 4;
/** Zeichen je Feld im Verzeichnis eines Laufs */
const HAS_FILE = '1';
const HAS_NO_VALUES = 'x';

/** Byte der Datei → Rate in 0,01 mm/h */
export const PACK_VALUES = Uint16Array.from({ length: 256 }, (_, code) => {
  if (code === 0) return 0;
  return code === MISSING_CODE ? NO_RAIN_VALUE : Math.min(NO_RAIN_VALUE - 1, Math.round((DRY_BELOW * 2 ** ((code - 1) / STEPS_PER_DOUBLING)) / RAIN_UNIT));
});

/** @param {import('./rainFile.js').Raster} raster */
export const tileCount = ({ rows, cols }) => ({ tileRows: Math.ceil(rows / PACK_TILE), tileCols: Math.ceil(cols / PACK_TILE) });

/** @typedef {{ row0: number, row1: number, col0: number, col1: number }} TileArea Felder, nicht Zellen */

/**
 * Felder eines Blocks, die nicht überall trocken sind.
 * @param {string} states ein Zeichen je Feld, von Süd nach Nord und West nach Ost
 * @param {TileArea} area
 * @param {import('./rainFile.js').Raster} raster
 * @returns {Array<{ row: number, col: number, hasFile: boolean }>}
 */
export function wetTiles(states, { row0, row1, col0, col1 }, raster) {
  const { tileCols } = tileCount(raster);
  const found = [];
  for (let row = row0; row <= row1; row++) {
    for (let col = col0; col <= col1; col++) {
      const state = states[row * tileCols + col];
      if (state === HAS_FILE || state === HAS_NO_VALUES) found.push({ row, col, hasFile: state === HAS_FILE });
    }
  }
  return found;
}

/**
 * Setzt die Felder eines Blocks zu einem Rechteck zusammen, je Zeitschritt ein Bild aus Bytes (siehe `PACK_VALUES`).
 * @param {ArrayBuffer[]} buffers je Feld mit Datei eine, in der Reihenfolge von `tiles`
 * @param {{ tiles: ReturnType<typeof wetTiles>, area: TileArea, raster: import('./rainFile.js').Raster, steps: number, startMs: number }} target
 * @returns {import('./rainFile.js').RainFile}
 */
export function readPackBlock(buffers, { tiles, area, raster, steps, startMs }) {
  const [top, left] = [area.row0 * PACK_TILE, area.col0 * PACK_TILE];
  const rows = Math.min(raster.rows, (area.row1 + 1) * PACK_TILE) - top;
  const cols = Math.min(raster.cols, (area.col1 + 1) * PACK_TILE) - left;
  const rates = new Uint8Array(steps * rows * cols);
  let file = 0;
  for (const { row, col, hasFile } of tiles) {
    const [y, x] = [row * PACK_TILE - top, col * PACK_TILE - left];
    const [height, width] = [Math.min(PACK_TILE, rows - y), Math.min(PACK_TILE, cols - x)];
    const size = steps * height * width;
    const cells = hasFile ? inflateZlib(new Uint8Array(buffers[file++]), size) : new Uint8Array(size).fill(MISSING_CODE);
    if (cells.length !== size) throw new Error('Regenkarte: Feld unvollständig');
    for (let step = 0, from = 0; step < steps; step++) {
      for (let r = 0; r < height; r++, from += width) rates.set(cells.subarray(from, from + width), (step * rows + y + r) * cols + x);
    }
  }
  return { row0: top, col0: left, rows, cols, startMs, hours: steps, rates };
}
