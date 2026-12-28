/**
 * BEST WEATHER — Kleiner Leser für GeoTIFF
 *
 * Für die Vorhersageraster des Deutschen Wetterdienstes. Liest nur, was dessen Geodienst liefert: ein Band aus Kommazahlen in
 * Kacheln, ungepackt oder mit zlib gepackt. Der Dienst legt die Bildpunkte je nach Ausschnitt etwas anders; deshalb werden die
 * Werte hier auf das feste Raster der App umgerechnet.
 * Format: https://www.itu.int/itudoc/itu-t/com16/tiff-fx/docs/tiff6.pdf
 */

import { inflateZlib } from '../../core/inflate.js';
import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';

const TAG = Object.freeze({
  WIDTH: 256, HEIGHT: 257, BITS: 258, PACKING: 259, BANDS: 277, TILE_WIDTH: 322, TILE_HEIGHT: 323, TILE_AT: 324, TILE_BYTES: 325, FORMAT: 339, TRANSFORM: 34264
});
const UNPACKED = 1;
const ZLIB = [8, 32946];
const FLOAT = 3;
/** Bytes je Zahl der Feldarten, die hier vorkommen: ganze Zahlen mit 2 und 4 Bytes und Kommazahlen mit 8 */
const FIELD_BYTES = { 3: 2, 4: 4, 12: 8 };
const MAX_PIXELS = 4e6;

/**
 * @param {ArrayBuffer} buffer
 * @returns {{ width: number, height: number, west: number, north: number, lonStep: number, latStep: number, values: Float64Array }}
 *   `west` und `north` sind die äußeren Ränder des ersten Bildpunkts, `latStep` ist negativ
 */
export function readGeoTiff(buffer) {
  const view = new DataView(buffer);
  const isLittle = view.byteLength > 8 && view.getUint16(0) === 0x4949;
  if (view.byteLength < 8 || (!isLittle && view.getUint16(0) !== 0x4d4d) || view.getUint16(2, isLittle) !== 42) throw new Error('Keine TIFF-Datei');

  /** @type {Map<number, number[]>} */
  const tags = new Map();
  const start = view.getUint32(4, isLittle);
  for (let i = 0; i < view.getUint16(start, isLittle); i++) {
    const at = start + 2 + i * 12;
    const [tag, type, count] = [view.getUint16(at, isLittle), view.getUint16(at + 2, isLittle), view.getUint32(at + 4, isLittle)];
    const size = FIELD_BYTES[type];
    if (!size || count * size > view.byteLength) continue;
    const from = count * size > 4 ? view.getUint32(at + 8, isLittle) : at + 8;
    tags.set(tag, Array.from({ length: count }, (_, k) => {
      if (type === 12) return view.getFloat64(from + k * size, isLittle);
      return type === 3 ? view.getUint16(from + k * size, isLittle) : view.getUint32(from + k * size, isLittle);
    }));
  }
  const one = (tag, fallback = NaN) => tags.get(tag)?.[0] ?? fallback;
  const [width, height, tileWidth, tileHeight] = [TAG.WIDTH, TAG.HEIGHT, TAG.TILE_WIDTH, TAG.TILE_HEIGHT].map((tag) => one(tag));
  const [packing, size, transform] = [one(TAG.PACKING, UNPACKED), one(TAG.BITS) / 8, tags.get(TAG.TRANSFORM)];
  const isKnown = width * height <= MAX_PIXELS && tileWidth * tileHeight <= MAX_PIXELS && one(TAG.BANDS, 1) === 1 && one(TAG.FORMAT) === FLOAT
    && (size === 4 || size === 8) && (packing === UNPACKED || ZLIB.includes(packing)) && transform?.length === 16 && transform[1] === 0 && transform[4] === 0;
  if (!isKnown) throw new Error('TIFF-Aufbau nicht unterstützt');

  const values = new Float64Array(width * height);
  const [tilesAt, tileBytes] = [tags.get(TAG.TILE_AT) || [], tags.get(TAG.TILE_BYTES) || []];
  const perRow = Math.ceil(width / tileWidth);
  for (let i = 0; i < perRow * Math.ceil(height / tileHeight); i++) {
    if (!(tilesAt[i] + tileBytes[i] <= view.byteLength)) throw new Error('TIFF-Datei unvollständig');
    const packed = new Uint8Array(buffer, tilesAt[i], tileBytes[i]);
    const wanted = tileWidth * tileHeight * size;
    const bytes = packing === UNPACKED ? packed : inflateZlib(packed, wanted);
    if (bytes.length < wanted) throw new Error('TIFF-Datei unvollständig');
    const tile = new DataView(bytes.buffer, bytes.byteOffset, wanted);
    const [left, top] = [(i % perRow) * tileWidth, Math.floor(i / perRow) * tileHeight];
    for (let y = top; y < Math.min(height, top + tileHeight); y++) {
      for (let x = left; x < Math.min(width, left + tileWidth); x++) {
        const at = ((y - top) * tileWidth + x - left) * size;
        values[y * width + x] = size === 8 ? tile.getFloat64(at, isLittle) : tile.getFloat32(at, isLittle);
      }
    }
  }
  return { width, height, west: transform[3], north: transform[7], lonStep: transform[0], latStep: transform[5], values };
}

/**
 * Menge einer Stunde auf dem Raster der App. Zwischen vier Bildpunkten wird gemittelt; wo einer davon fehlt, gibt es keine Angabe.
 * @param {ArrayBuffer} buffer
 * @param {{ raster: import('./rainFile.js').Raster, area: import('./rainFile.js').RasterArea, startMs: number }} target
 * @returns {import('./rainFile.js').RainFile}
 */
export function readRainImage(buffer, { raster, area, startMs }) {
  const { width, height, west, north, lonStep, latStep, values } = readGeoTiff(buffer);
  const [rows, cols] = [area.row1 - area.row0 + 1, area.col1 - area.col0 + 1];
  const rates = new Uint16Array(rows * cols).fill(NO_RAIN_VALUE);
  for (let r = 0; r < rows; r++) {
    const y = (raster.lat0 + (area.row0 + r) * raster.latStep - north) / latStep - 0.5;
    const top = Math.min(height - 2, Math.floor(y));
    if (top < 0 || y > height - 1) continue;
    for (let c = 0; c < cols; c++) {
      const x = (raster.lon0 + (area.col0 + c) * raster.lonStep - west) / lonStep - 0.5;
      const left = Math.min(width - 2, Math.floor(x));
      if (left < 0 || x > width - 1) continue;
      const i = top * width + left;
      const [fx, fy] = [x - left, y - top];
      const amount = (values[i] * (1 - fx) + values[i + 1] * fx) * (1 - fy) + (values[i + width] * (1 - fx) + values[i + width + 1] * fx) * fy;
      // Außerhalb des Modellgebiets steht NaN
      if (amount >= 0) rates[r * cols + c] = Math.min(NO_RAIN_VALUE - 1, Math.round(amount / RAIN_UNIT));
    }
  }
  return { row0: area.row0, col0: area.col0, rows, cols, startMs, hours: 1, rates };
}
