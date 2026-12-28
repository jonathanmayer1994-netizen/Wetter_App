/**
 * BEST WEATHER — Prüfung der Antworten fremder Dienste
 * Sichert Typen und Wertebereiche. Fehlende Werte bleiben null, nichts wird aufgefüllt.
 */

import { DEFAULT_FALLBACK_LOCATION } from './constants.js';

/** Gleicher Ort: höchstens rund 500 m auseinander. */
export const isSamePlace = (a, b) => Boolean(a && b) && Math.abs(a.lat - b.lat) < 0.005 && Math.abs(a.lon - b.lon) < 0.005;

/** Name eines Ortes für sich allein: Als Favorit oder im Widget wäre „Mein Standort“ bald falsch. */
export function plainPlaceName({ name, isGps }) {
  if (!isGps) return name;
  return name.match(/\((.+)\)$/)?.[1] || 'Gespeicherter Standort';
}

/**
 * @typedef {Object} Place
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {number | null} elevation  null, solange die Höhe nicht bekannt ist
 * @property {string} country
 * @property {boolean} isMountain
 * @property {boolean} [isGps]
 * @property {string} [postcode]
 * @property {string} [regionLabel]
 * @property {number} [updatedAt]  Zeitpunkt der Ortung
 */

const HIGH_PLACE_FROM_M = 1100;

/**
 * Bringt einen Ort in Form. Ohne brauchbare Koordinaten gilt der Standardort.
 * @param {any} raw
 * @returns {Place}
 */
export function validateLocation(raw) {
  const lat = Number(raw?.lat ?? raw?.latitude ?? NaN);
  const lon = Number(raw?.lon ?? raw?.longitude ?? NaN);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { ...DEFAULT_FALLBACK_LOCATION };

  const elevation = typeof raw.elevation === 'number' && Number.isFinite(raw.elevation) ? Math.round(raw.elevation) : null;
  /** @type {Place} */
  const place = {
    name: String(raw.name || '').trim() || 'Unbekannter Ort',
    lat: Math.max(-90, Math.min(90, lat)),
    lon: Math.max(-180, Math.min(180, lon)),
    elevation,
    country: String(raw.country || ''),
    isMountain: Boolean(raw.isMountain ?? (elevation !== null && elevation >= HIGH_PLACE_FROM_M))
  };
  if (raw.isGps) place.isGps = true;
  if (raw.postcode) place.postcode = String(raw.postcode);
  if (raw.regionLabel) place.regionLabel = String(raw.regionLabel);
  if (Number.isFinite(raw.updatedAt)) place.updatedAt = raw.updatedAt;
  return place;
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Wertebereiche; was fehlt, bleibt null und wird in der Oberfläche als „–“ gezeigt. */
const LIMITS = {
  relative_humidity_2m: [0, 100], cloud_cover: [0, 100], precipitation_probability: [0, 100],
  precipitation: [0, Infinity], snowfall: [0, Infinity], snow_depth: [0, Infinity],
  wind_speed_10m: [0, Infinity], wind_gusts_10m: [0, Infinity], uv_index: [0, Infinity], visibility: [0, Infinity], cape: [0, Infinity]
};

function clean(key, value) {
  const v = finiteOrNull(value);
  if (v === null) return null;
  const range = LIMITS[key];
  return range ? Math.max(range[0], Math.min(range[1], v)) : v;
}

const CURRENT_FIELDS = [
  'temperature_2m', 'apparent_temperature', 'relative_humidity_2m', 'precipitation', 'snowfall', 'weather_code',
  'cloud_cover', 'pressure_msl', 'surface_pressure', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index'
];

/**
 * Aktuelle Werte ohne erfundene Ersatzwerte. Ohne Temperatur ist der Datensatz unbrauchbar (null).
 * @param {any} cur
 * @returns {Record<string, any> | null}
 */
export function validateCurrentWeather(cur) {
  if (!cur || typeof cur !== 'object' || finiteOrNull(cur.temperature_2m) === null) return null;
  /** @type {Record<string, any>} */
  const result = { time: typeof cur.time === 'string' ? cur.time : null, is_day: cur.is_day === 0 || cur.is_day === 1 ? cur.is_day : null };
  for (const key of CURRENT_FIELDS) result[key] = clean(key, cur[key]);
  return result;
}

/**
 * Stundenwerte: jede Reihe so lang wie die Zeitreihe, Lücken als null.
 * @param {any} hourly
 * @returns {Record<string, any[]> | null}
 */
export function validateHourlyWeather(hourly) {
  if (!hourly || typeof hourly !== 'object' || !Array.isArray(hourly.time) || hourly.time.length === 0) return null;
  /** @type {Record<string, any[]>} */
  const result = { time: hourly.time };
  for (const [key, values] of Object.entries(hourly)) {
    if (key !== 'time' && Array.isArray(values)) result[key] = hourly.time.map((_, i) => clean(key, values[i]));
  }
  return result.temperature_2m?.some((v) => v !== null) ? result : null;
}
