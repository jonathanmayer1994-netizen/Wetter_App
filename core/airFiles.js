/**
 * BEST WEATHER — Luftwerte und Pollen für Europa aus den eigenen Dateien (geschrieben von services/rain-map/air.py, dort steht das Format)
 *
 * Eine Datei umfasst 10 x 10 Zellen mit allen Stunden eines Laufs. Ihr Name ergibt sich aus dem Ort und bleibt jeden Tag gleich, den Lauf
 * nennt der Kopf der Datei.
 */

import { inflateZlib } from './inflate.js';

/** Ablage der eigenen Dateien auf GitHub Pages, auch für die Karte (features/map/mapFiles.js) */
export const OWN_FILES_URL = 'https://jonathanmayer1994-netizen.github.io/regenkarte/';

const HOUR = 60 * 60 * 1000;
const FORMAT = 1;
export const AIR_TILE = 10;
const CELLS = AIR_TILE * AIR_TILE;
const HEAD_BYTES = 12;
const MISSING = -32768;
/** CAMS rechnet einmal am Tag und veröffentlicht gegen Mittag; danach gilt ein Lauf bis zum nächsten Tag. */
const MAX_RUN_AGE_MS = 48 * HOUR;

const POLLEN = ['alder_pollen', 'birch_pollen', 'grass_pollen', 'mugwort_pollen', 'ragweed_pollen'];
const AIR_AND_POLLEN = ['european_aqi', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide', ...POLLEN];

/** Nordwestliche Ecke des Modellgebiets und seine Zellen */
export const AIR_ORIGIN = Object.freeze({ north: 72, west: -25 });
const CELL = 0.1;
const ROWS = 420;
const COLS = 700;

/** @typedef {{ level: number, step: number, rows: number, cols: number, names: string[] }} AirLevel */
/** Stufe 0 hat die Zellen des Modells, die übrigen sind für die Karte zusammengefasst. @type {readonly AirLevel[]} */
export const AIR_LEVELS = Object.freeze([1, 2, 4, 8].map((factor, level) => ({
  level, step: CELL * factor, rows: Math.ceil(ROWS / factor), cols: Math.ceil(COLS / factor), names: level ? POLLEN : AIR_AND_POLLEN
})));

/** Zelle einer Stufe, in der ein Ort liegt; außerhalb des Modellgebiets null. */
export function airCellOf(lat, lon, { step, rows, cols } = AIR_LEVELS[0]) {
  // Auf ein Millionstel gerundet, sonst entscheidet an einer Zellgrenze der Rechenfehler
  const index = (degrees) => Math.floor(Math.round((degrees / step) * 1e6) / 1e6);
  const row = index(AIR_ORIGIN.north - lat);
  const col = index(lon - AIR_ORIGIN.west);
  return row >= 0 && col >= 0 && row < rows && col < cols ? { row, col } : null;
}

export const airFileName = (tileRow, tileCol, { level } = AIR_LEVELS[0]) => `air/${level}/${tileRow}-${tileCol}.bin`;

/** @typedef {{ firstMs: number, runMs: number, hours: number, seriesOf: (name: string, cell: number) => Array<number | null> }} AirFile */

/**
 * @param {ArrayBuffer} buffer
 * @param {AirLevel} [level]
 * @returns {AirFile}
 */
export function readAirFile(buffer, { names } = AIR_LEVELS[0]) {
  const head = new DataView(buffer);
  if (buffer.byteLength < HEAD_BYTES || head.getUint8(0) !== FORMAT || head.getUint8(1) !== names.length) throw new Error('Luftwerte: unbekanntes Format');
  const hours = head.getUint16(2, true);
  const values = CELLS * hours;
  const data = inflateZlib(new Uint8Array(buffer, HEAD_BYTES), 2 * names.length * values);
  return {
    firstMs: head.getUint32(4, true) * HOUR, runMs: head.getUint32(8, true) * HOUR, hours,
    seriesOf(name, cell) {
      const low = 2 * names.indexOf(name) * values + cell * hours;
      const series = [];
      // Die Zahlen laufen beim Aufsummieren über, genau wie beim Schreiben
      for (let i = 0, sum = 0; i < hours; i++) {
        sum = ((sum + data[low + i] + (data[low + values + i] << 8)) << 16) >> 16;
        series.push(sum === MISSING ? null : sum);
      }
      return series;
    }
  };
}

export const isCurrentRun = (runMs, nowMs = Date.now()) => nowMs - runMs < MAX_RUN_AGE_MS;

/** @typedef {{ firstMs: number, runMs: number, hourly: Record<string, Array<number | null>> }} PlaceAir */

/** Datei und Zelle eines Orts; außerhalb Europas null. */
export function airFileFor(lat, lon) {
  const cell = airCellOf(lat, lon);
  if (!cell) return null;
  const tile = [cell.row, cell.col].map((i) => Math.floor(i / AIR_TILE));
  const index = (cell.row % AIR_TILE) * AIR_TILE + cell.col % AIR_TILE;
  const url = OWN_FILES_URL + airFileName(tile[0], tile[1]);
  return {
    url,
    cacheKey: `${url}#${index}`,
    /** @param {ArrayBuffer} buffer @returns {PlaceAir} */
    read(buffer) {
      const { firstMs, runMs, seriesOf } = readAirFile(buffer);
      return { firstMs, runMs, hourly: Object.fromEntries(AIR_AND_POLLEN.map((name) => [name, seriesOf(name, index)])) };
    }
  };
}

/**
 * Dieselben Werte in der Form von Open-Meteo, mit Uhrzeiten am Ort.
 * @param {PlaceAir} air
 * @param {number} utcOffsetSeconds
 */
export function toPlaceTime({ firstMs, hourly }, utcOffsetSeconds) {
  const time = hourly.european_aqi.map((_, i) => new Date(firstMs + i * HOUR + utcOffsetSeconds * 1000).toISOString().slice(0, 16));
  return { utc_offset_seconds: utcOffsetSeconds, hourly: { time, ...hourly } };
}
