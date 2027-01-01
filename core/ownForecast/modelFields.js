/**
 * BEST WEATHER — aus den Rohwerten eines Modells die Werte für einen Ort
 *
 * Gerechnet wie bei Open-Meteo, damit eigene Dateien und Dienst dieselbe Vorhersage ergeben. Jede Funktion liefert Name → stündliche Reihe; was ein
 * Modell nicht hat, fehlt. Wind in m/s, Schnee in cm.
 */

import { SIMILAR_HEIGHT_M } from './cells.js';
import { curveAt, hourlyExtremes } from './interpolate.js';
import { diffuseOf, directNormal, sunPath, sunshineSeconds } from './sun.js';
import { codeAtHeight, weatherCodeOf } from './weatherCode.js';

/** @typedef {import('./files.js').Cell} Cell */
/** @typedef {import('./files.js').Reader} Reader */
/** @typedef {Record<string, Float64Array>} Fields */
/** @typedef {{ first: number, count: number }} Axis erste Stunde seit 1970 und Zahl der Stunden */
/** @typedef {{ cell: Cell, read: Reader }} ModelCell */

const HOUR = 3600;
const LAPSE_PER_M = 0.0065;
const SNOW_CM_PER_MM = 0.7;
export const LEVELS = [1000, 925, 850, 700, 600, 500];
/** ICON-D2 rechnet auf 950 und 850, nicht auf 925 hPa. Dazwischen wird gemittelt, die Feuchte zu gleichen Teilen. */
const D2_SHARE_950 = 0.75;

/** Reihe auf den Stunden der Achse; fehlende Werte sind NaN. */
export function onAxis(series, { first, count }) {
  const result = new Float64Array(count).fill(NaN);
  if (!series) return result;
  for (let i = 0; i < count; i++) {
    const at = first + i - series.first;
    if (at >= 0 && at < series.values.length) result[i] = series.values[at];
  }
  return result;
}

/** Stündliche Werte aus einer Reihe mit drei Stunden Abstand. */
export function everyHour(series, { first, count }) {
  const result = new Float64Array(count).fill(NaN);
  if (!series) return result;
  return result.map((_, i) => {
    const at = (first + i - series.first) / series.step;
    return at >= 0 && at < series.values.length - 1 ? curveAt(series.values, at) : NaN;
  });
}

/** Richtung, aus der der Wind kommt. Bei Windstille nennt Open-Meteo 270, aus Norden 360 Grad. */
export function directionOf(u, v) {
  if (u === 0 && v === 0) return 270;
  return ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360 || (Number.isNaN(u + v) ? NaN : 360);
}

/** Gefühlte Temperatur nach Steadman mit Sonne. @param {number} wind in m/s @param {number} sun Strahlung in W/m² */
export function apparentTemperature(temperature, humidity, wind, sun) {
  const vapour = (humidity / 100) * 6.105 * Math.exp((17.27 * temperature) / (237.7 + temperature));
  const near = 0.75 * wind;
  return temperature + 0.348 * vapour - 0.7 * near + (0.7 * Math.max(0, 0.1 * (sun - 550))) / (near + 10) - 4.25;
}

/** Höhe der Zelle; das Meer zählt als 0. */
const heightOf = ({ height }) => (height <= -999 ? 0 : height);
/** So viel wärmer ist es am Ort, weil er tiefer liegt als die Zelle. */
export const warmerBy = (cell, elevation) => (heightOf(cell) - elevation) * LAPSE_PER_M;
export const isOtherHeight = (cell, elevation) => Math.abs(heightOf(cell) - elevation) > SIMILAR_HEIGHT_M;

/** Schnee in cm aus Millimetern Wasser; liegt der Ort viel tiefer als die Zelle, fällt ab 0 Grad keiner. */
export const snowOf = (water, temperature, isOther) => SNOW_CM_PER_MM * (isOther && temperature >= 0 ? 0 * water : water);

/** Unveränderte Größen. @returns {Fields} */
const taken = (get, names) => Object.fromEntries(names.map((name) => [name, get(name)]));
const positive = (values) => values.map((v) => Math.max(v, 0));
const combine = (a, b, rule) => a.map((v, i) => rule(v, b[i]));

/** Bahn der Sonne je Stunde */
const paths = ({ first, count }, { lat, lon }) => Array.from({ length: count }, (_, i) => sunPath((first + i) * HOUR, lat, lon));

/** Strahlung und was daraus folgt. @returns {Fields} */
function sunFields(direct, total, axis, cell) {
  const path = paths(axis, cell);
  return {
    shortwave_radiation: total,
    diffuse_radiation: combine(total, direct, (all, straight) => Math.max(all - straight, 0)),
    direct_normal_irradiance: direct.map((v, i) => directNormal(v, path[i])),
    sunshine_duration: direct.map((v, i) => sunshineSeconds(v, path[i]))
  };
}

function windFields(u, v) {
  return { wind_speed_10m: combine(u, v, Math.hypot), wind_direction_10m: combine(u, v, directionOf) };
}

/** Was sich bei jedem Modell aus Temperatur, Wind und Strahlung ergibt. @param {Fields} fields @returns {Fields} */
function completed(fields, water, isOther) {
  const { temperature_2m: temperature, relative_humidity_2m: humidity, wind_speed_10m: wind, shortwave_radiation: sun } = fields;
  const { min, max } = hourlyExtremes(temperature);
  return {
    ...fields,
    snowfall: combine(water, temperature, (mm, t) => snowOf(mm, t, isOther)),
    apparent_temperature: temperature.map((t, i) => apparentTemperature(t, humidity[i], wind[i], sun[i])),
    temperature_min: min, temperature_max: max
  };
}

/**
 * Luftschichten. `get` liefert eine Größe stündlich.
 * @param {(name: string) => Float64Array} get
 * @param {number[]} levels @param {boolean} isD2
 * @returns {Fields}
 */
export function layerFields(get, levels, isD2 = false) {
  /** @type {Fields} */
  const fields = { geopotential_height_850hPa: get('geopotential_height_850hPa') };
  for (const hpa of levels) {
    const at = (value) => {
      if (!isD2 || hpa !== 925) return get(`${value}_${hpa}hPa`);
      const share = value === 'relative_humidity' ? 0.5 : D2_SHARE_950;
      return combine(get(`${value}_850hPa`), get(`${value}_950hPa`), (high, low) => high + share * (low - high));
    };
    const [u, v] = [at('wind_u_component'), at('wind_v_component')];
    fields[`temperature_${hpa}hPa`] = at('temperature');
    fields[`relative_humidity_${hpa}hPa`] = at('relative_humidity');
    fields[`wind_speed_${hpa}hPa`] = combine(u, v, Math.hypot);
    fields[`wind_direction_${hpa}hPa`] = combine(u, v, directionOf);
  }
  return fields;
}

/** ICON in allen vier Ausführungen. @param {ModelCell} model @param {number} elevation @param {Axis} axis @returns {Fields} */
export function iconFields({ cell, read }, elevation, axis, { levels, isD2 }) {
  const get = (name) => onAxis(read(name), axis);
  const isOther = isOtherHeight(cell, elevation);
  const temperature = get('temperature_2m').map((t) => t + warmerBy(cell, elevation));
  const direct = positive(get('direct_radiation'));
  const code = get('weather_code');
  return completed({
    temperature_2m: temperature, ...taken(get, [
      'relative_humidity_2m', 'pressure_msl', 'cloud_cover', 'wind_gusts_10m', 'snow_depth', 'precipitation', 'freezing_level_height', 'cape'
    ]),
    weather_code: isOther ? combine(code, temperature, codeAtHeight) : code,
    ...windFields(get('wind_u_component_10m'), get('wind_v_component_10m')),
    ...sunFields(direct, combine(direct, positive(get('diffuse_radiation')), (a, b) => a + b), axis, cell),
    ...layerFields(get, levels, isD2)
  }, get('snowfall_water_equivalent'), isOther);
}

/**
 * ICON-D2 aus Viertelstunden. Open-Meteo zieht sie den Stunden vor, sobald eine Anfrage Viertelstunden enthält.
 * @param {ModelCell} model @param {Axis} axis @returns {Fields}
 */
export function quarterSumFields({ cell, read }, axis) {
  const get = (name) => onAxis(read(`hourly_${name}`), axis);
  const direct = positive(get('direct_radiation'));
  return {
    precipitation: get('precipitation'), freezing_level_height: get('freezing_level_height'), cape: get('cape'),
    snowfall: get('snowfall_water_equivalent').map((mm) => SNOW_CM_PER_MM * mm),
    ...sunFields(direct, combine(direct, positive(get('diffuse_radiation')), (a, b) => a + b), axis, cell)
  };
}

const vapourShare = (t) => Math.exp((17.625 * t) / (243.04 + t));

/** IFS des ECMWF. @param {ModelCell} model @param {number} elevation @param {Axis} axis @returns {Fields} */
export function ifsFields({ cell, read }, elevation, axis) {
  const get = (name) => onAxis(read(name), axis);
  const warmer = warmerBy(cell, elevation);
  const temperature = get('temperature_2m').map((t) => t + warmer);
  const dewPoint = get('dew_point_2m').map((t) => t + warmer);
  const fields = completed({
    temperature_2m: temperature,
    relative_humidity_2m: combine(dewPoint, temperature, (dew, t) => Math.min(100, Math.max(0, (100 * vapourShare(dew)) / vapourShare(t)))),
    ...taken(get, ['pressure_msl', 'cloud_cover', 'wind_gusts_10m', 'snow_depth', 'precipitation', 'cape', 'visibility']),
    ...windFields(get('wind_u_component_10m'), get('wind_v_component_10m')),
    ...sunFields(positive(get('direct_radiation')), positive(get('shortwave_radiation')), axis, cell)
  }, get('snowfall_water_equivalent'), isOtherHeight(cell, elevation));
  const [showers, inhibition, mixedLayer] = ['showers', 'convective_inhibition', 'boundary_layer_height'].map(get);
  return {
    ...fields,
    weather_code: temperature.map((_, i) => weatherCodeOf({
      clouds: fields.cloud_cover[i], precipitation: fields.precipitation[i], snow: fields.snowfall[i], visibility: fields.visibility[i],
      gusts: fields.wind_gusts_10m[i], showers: showers[i], cape: fields.cape[i], inhibition: inhibition[i], mixedLayer: mixedLayer[i]
    })),
    temperature_min: get('temperature_2m_min').map((t) => t + warmer), temperature_max: get('temperature_2m_max').map((t) => t + warmer)
  };
}

/** HARMONIE des niederländischen Wetterdienstes. @param {ModelCell} model @param {number} elevation @param {Axis} axis @returns {Fields} */
export function knmiFields({ cell, read }, elevation, axis) {
  const get = (name) => onAxis(read(name), axis);
  const total = positive(get('shortwave_radiation'));
  const path = paths(axis, cell);
  const direct = total.map((v, i) => v - diffuseOf(v, path[i]));
  const all = completed({
    temperature_2m: get('temperature_2m').map((t) => t + warmerBy(cell, elevation)), ...taken(get, [
      'relative_humidity_2m', 'cloud_cover', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'snow_depth', 'precipitation', 'visibility'
    ]),
    ...sunFields(direct, total, axis, cell)
  }, get('snowfall_water_equivalent'), isOtherHeight(cell, elevation));
  return {
    ...all,
    weather_code: total.map((_, i) => weatherCodeOf({
      clouds: all.cloud_cover[i], precipitation: all.precipitation[i], snow: all.snowfall[i], visibility: all.visibility[i]
    }))
  };
}
