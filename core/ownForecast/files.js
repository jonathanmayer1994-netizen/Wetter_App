/**
 * BEST WEATHER — liest die eigenen Vorhersagedateien (geschrieben von services/forecast, dort stehen die Formate: cellpack.py, grids.py)
 */

import { inflateZlib } from '../inflate.js';

const FORMAT = 1;
const MISSING = -32768;
const TILE_HEAD_BYTES = 12;
const FIELD_HEAD_BYTES = 10;
const GRID_HEAD_BYTES = 4;
const QUARTERS_PER_HOUR = 4;

const LAYER_VALUES = ['temperature', 'relative_humidity', 'wind_u_component', 'wind_v_component'];
const FILE_LEVELS = [1000, 950, 925, 850, 700, 600, 500];
const OF_QUARTERS = ['precipitation', 'snowfall_water_equivalent', 'freezing_level_height', 'cape', 'direct_radiation', 'diffuse_radiation'];
/** Die Nummer einer Größe in den Dateien ist ihr Platz hier. Gegenstück: FIELDS in services/forecast/models.py */
const FIELDS = [
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'pressure_msl', 'cloud_cover', 'wind_u_component_10m', 'wind_v_component_10m',
  'wind_gusts_10m', 'weather_code', 'snow_depth', 'precipitation', 'snowfall_water_equivalent', 'freezing_level_height', 'cape',
  'direct_radiation', 'diffuse_radiation', 'shortwave_radiation', 'visibility', 'showers', 'convective_inhibition', 'boundary_layer_height',
  'temperature_2m_min', 'temperature_2m_max', 'precipitation_probability', 'uv_index', 'wind_speed_10m', 'wind_direction_10m',
  'geopotential_height_850hPa',
  ...LAYER_VALUES.flatMap((value) => FILE_LEVELS.map((hpa) => `${value}_${hpa}hPa`)),
  ...OF_QUARTERS.map((name) => `hourly_${name}`),
  'quarter_precipitation', 'quarter_snowfall_water_equivalent', 'quarter_shortwave_radiation'
];

/** Reihenfolge der Gitter in den Verzeichnissen, siehe GRIDS in services/forecast/grids.py */
const GRIDS = ['d2', 'eu', 'global', 'eueps', 'globaleps', 'ifs', 'gfs', 'ifs025', 'ifseps', 'uv', 'knmi'];

/** Südwestliche Ecke und Größe einer Kachel des Verzeichnisses in Grad, siehe grids.py */
const ORIGIN = { south: 45.75, west: 5.75 };
const EAST = 17.25;
const GRID_TILE = 0.25;
/** Ab hier rechnet Open-Meteo zuerst mit einem Modell aus Norwegen. */
const NORDIC_FROM = 54.9;

/** Lohnt es sich, nach dem Gebiet zu fragen? */
export const isNearArea = (lat, lon) => lat >= ORIGIN.south && lat < NORDIC_FROM && lon >= ORIGIN.west && lon < EAST;

/** @typedef {{ id: number, lat: number, lon: number, height: number }} Cell */
/** @typedef {{ first: number, step: number, values: Float64Array }} Series erster Zeitpunkt und Abstand in Stunden; fehlende Werte sind NaN */
/** @typedef {(name: string) => Series | null} Reader */

/**
 * Name des Verzeichnisses für einen Ort; außerhalb des Gebiets null.
 * @param {number} lat
 * @param {number} lon
 * @param {string[]} area je Zeile von Süd nach Nord ein Zeichen je Kachel, „#“ gehört zum Gebiet (latest.json)
 */
export function gridFileFor(lat, lon, area) {
  const row = Math.floor((lat - ORIGIN.south) / GRID_TILE);
  const col = Math.floor((lon - ORIGIN.west) / GRID_TILE);
  return isNearArea(lat, lon) && area[row]?.[col] === '#' ? `grid/${row}-${col}.bin` : null;
}

/**
 * Alle Zellen, die für Orte einer Kachel in Frage kommen.
 * @param {ArrayBuffer} buffer
 * @returns {Record<string, Cell[]>} Gitter → Zellen
 */
export function readGridFile(buffer) {
  const head = new DataView(buffer);
  if (buffer.byteLength < GRID_HEAD_BYTES || head.getUint8(0) !== FORMAT || head.getUint8(1) !== GRIDS.length) throw new Error('Gitter: unbekanntes Format');
  const total = head.getUint16(2, true);
  const counts = GRIDS.map((_, i) => head.getUint16(GRID_HEAD_BYTES + 2 * i, true));
  const data = inflateZlib(new Uint8Array(buffer, GRID_HEAD_BYTES + 2 * GRIDS.length), 16 * total);
  const bytes = new DataView(new ArrayBuffer(16 * total));
  for (let column = 0; column < 4; column++) {
    for (let byte = 0; byte < 4; byte++) {
      for (let i = 0; i < total; i++) bytes.setUint8(16 * i + 4 * column + byte, data[(4 * column + byte) * total + i]);
    }
  }
  let next = 0;
  return Object.fromEntries(GRIDS.map((name, g) => [name, Array.from({ length: counts[g] }, () => {
    const at = 16 * next++;
    const [lat, lon, height] = [4, 8, 12].map((offset) => bytes.getFloat32(at + offset, true));
    return { id: bytes.getUint32(at, true), lat, lon, height };
  })]));
}

/**
 * Werte einer Zelle aus ihrer Datei, bereit zum Speichern: nur die Reihen dieser Zelle.
 * @param {ArrayBuffer} buffer
 * @param {number} slot Platz der Zelle in der Kachel
 * @returns {{ run: number, fields: Record<string, { first: number, quarters: number, scale: number, codes: number[] }> }}
 */
export function readCellFile(buffer, slot) {
  const head = new DataView(buffer);
  if (buffer.byteLength < TILE_HEAD_BYTES || head.getUint8(0) !== FORMAT) throw new Error('Vorhersage: unbekanntes Format');
  const cells = head.getUint16(2, true);
  const entries = Array.from({ length: head.getUint8(1) }, (_, i) => {
    const at = TILE_HEAD_BYTES + FIELD_HEAD_BYTES * i;
    return {
      name: FIELDS[head.getUint8(at)], quarters: head.getUint8(at + 1), first: head.getUint32(4, true) + head.getUint16(at + 2, true),
      count: head.getUint16(at + 4, true), scale: head.getFloat32(at + 6, true)
    };
  });
  if (slot >= cells || entries.some(({ name }) => !name)) throw new Error('Vorhersage: unbekannter Inhalt');
  const size = entries.reduce((sum, { count }) => sum + 2 * cells * count, 0);
  const data = inflateZlib(new Uint8Array(buffer, TILE_HEAD_BYTES + FIELD_HEAD_BYTES * entries.length), size);
  /** @type {Record<string, { first: number, quarters: number, scale: number, codes: number[] }>} */
  const fields = {};
  let start = 0;
  for (const { name, quarters, first, count, scale } of entries) {
    const codes = [];
    for (let i = 0, sum = 0; i < count; i++) {
      // Erst die Unterschiede zu den Nachbarzellen davor, dann die zum Zeitschritt davor; Überlauf genau wie beim Schreiben
      for (let low = start + i; low <= start + slot * count + i; low += count) {
        const folded = data[low] + (data[low + cells * count] << 8);
        sum += (folded >> 1) ^ -(folded & 1);
      }
      sum = (sum << 16) >> 16;
      codes.push(sum);
    }
    fields[name] = { first, quarters, scale, codes };
    start += 2 * cells * count;
  }
  return { run: head.getUint32(8, true), fields };
}

/** @returns {Reader} */
export function seriesReader({ fields }) {
  return (name) => {
    const field = fields[name];
    if (!field) return null;
    const values = Float64Array.from(field.codes, (code) => (code === MISSING ? NaN : code / field.scale));
    return { first: field.first, step: field.quarters / QUARTERS_PER_HOUR, values };
  };
}
