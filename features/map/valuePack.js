/**
 * BEST WEATHER — liest die aufbereiteten Kartenwerte (geschrieben von services/rain-map/valuepack.py, dort steht das Format)
 *
 * Eine Datei enthält ein Feld von 24 x 24 Punkten mit zwölf Stunden einer Gruppe von Größen. So lädt die Karte nur, was Ausschnitt, Zeit
 * und Ebene brauchen.
 */

import { inflateZlib } from '../../core/inflate.js';

export const VALUE_FORMAT = 1;
export const VALUE_TILE = 24;
export const BLOCK_HOURS = 12;
const CELLS = VALUE_TILE * VALUE_TILE;
const MISSING = 255;
const NO_HEIGHT = -32768;
/** Anfang und Schrittweite vor den Bytes jeder Größe */
const HEAD_BYTES = 8;

/** @typedef {'surface' | 'wind' | 'sky'} ValueGroup */
/** Größen je Gruppe in der Reihenfolge der Datei, mit den Namen des Wetterdienstes. @type {Readonly<Record<ValueGroup, string[]>>} */
export const VALUE_GROUPS = Object.freeze({
  surface: ['temperature_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'weather_code', 'cloud_cover_low'],
  wind: ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'],
  sky: ['cloud_cover', 'pressure_msl', 'cape']
});
/** Diese Größen sind als Unterschiede gespeichert, weil sie sich von Punkt zu Punkt und Stunde zu Stunde wenig ändern. */
const DELTA = new Set(['temperature_2m', 'relative_humidity_2m', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl']);

/** @typedef {{ first: number, step: number, codes: Uint8Array }} ValueSeries */
/** @typedef {{ heights: Int16Array | null, hourly: Record<string, ValueSeries>, bytes: number }} ValueTile */

/** Rechnet die Unterschiede zurück. Bytes laufen dabei über, genau wie beim Schreiben. @param {Uint8Array} codes */
function undoDelta(codes) {
  for (let i = CELLS; i < codes.length; i++) codes[i] += codes[i - CELLS];
  for (let start = 0; start < codes.length; start += CELLS) for (let i = start + 1; i < start + CELLS; i++) codes[i] += codes[i - 1];
}

/**
 * @param {ArrayBuffer} buffer
 * @param {ValueGroup} group
 * @param {number} hours Zahl der Stunden in der Datei
 * @returns {ValueTile}
 */
export function readValueTile(buffer, group, hours) {
  const names = VALUE_GROUPS[group];
  const hasHeights = group === 'surface';
  const seriesBytes = HEAD_BYTES + hours * CELLS;
  const size = (hasHeights ? 2 * CELLS : 0) + names.length * seriesBytes;
  const data = inflateZlib(new Uint8Array(buffer), size);
  if (data.length !== size) throw new Error('Kartenwerte: Feld unvollständig');
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let heights = null;
  if (hasHeights) {
    heights = new Int16Array(CELLS);
    for (let i = 0; i < CELLS; i++) heights[i] = (i ? heights[i - 1] : 0) + view.getInt16(2 * i, true);
  }
  const hourly = {};
  let at = hasHeights ? 2 * CELLS : 0;
  for (const name of names) {
    const codes = data.slice(at + HEAD_BYTES, at + seriesBytes);
    if (DELTA.has(name)) undoDelta(codes);
    hourly[name] = { first: view.getFloat32(at, true), step: view.getFloat32(at + 4, true), codes };
    at += seriesBytes;
  }
  return { heights, hourly, bytes: size };
}

/** Höhe des Modellgeländes an einem Punkt des Felds; NaN ohne Angabe. @param {ValueTile} tile */
export function heightOf({ heights }, cell) {
  const height = heights ? heights[cell] : NO_HEIGHT;
  return height === NO_HEIGHT ? NaN : height;
}

/** Wert einer Größe; NaN ohne Angabe. @param {ValueTile} tile @param {number} hour Stunde in der Datei */
export function valueOf({ hourly }, name, hour, cell) {
  const { first, step, codes } = hourly[name];
  const code = codes[hour * CELLS + cell];
  return code === MISSING ? NaN : first + code * step;
}
