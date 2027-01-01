/**
 * BEST WEATHER — setzt aus den eigenen Dateien dieselbe Antwort zusammen, die Open-Meteo geben würde
 * So bleibt alles dahinter (`prepareForecast` in core/forecast.js) gleich, egal woher die Werte kommen.
 */

import { toLocationDateKey } from '../timeUtils.js';
import { roundTo } from './interpolate.js';
import { blended, modelChain, modelsFor } from './models.js';
import { quarterHours } from './quarterHours.js';
import { sunTimes } from './sun.js';

/** @typedef {import('./modelFields.js').ModelCell} ModelCell */

const HOUR = 3600;
const QUARTER = HOUR / 4;
const DAY = 24 * HOUR;
const PAST_HOURS = 24;
/** Zwei Stunden mehr an jedem Ende: Nachbarn für Höchst- und Tiefstwerte */
const SPARE_HOURS = 2;
const PAST_QUARTERS = 4;
const FORECAST_QUARTERS = 24;
const KMH_PER_MS = 3.6;

/** Im ganzen Gebiet der Dateien gilt dieselbe Zeit. */
const TIME_ZONE = 'Europe/Berlin';

/** Stellen nach dem Komma; was hier fehlt, sind ganze Zahlen. */
const DECIMALS = [
  [/^(precipitation|snowfall|snow_depth|sunshine_duration)$/, 2],
  [/^(temperature|apparent|wind_speed|wind_gusts|pressure|visibility|cape|freezing|geopotential|shortwave|diffuse|direct)/, 1]
];
/** Ohne diese Werte ist die Vorhersage unbrauchbar. */
const ESSENTIAL = ['temperature_2m', 'precipitation', 'weather_code', 'wind_speed_10m', 'wind_gusts_10m', 'cloud_cover'];

/** Gerundet wie vom Dienst, Wind in km/h; fehlende Werte werden null. */
function toOutput(name, value) {
  if (value === null || !Number.isFinite(value)) return null;
  if (name === 'uv_index') return roundTo(value, 20);
  const inUnit = /^wind_(speed|gusts)/.test(name) ? value * KMH_PER_MS : value;
  const decimals = DECIMALS.find(([pattern]) => /** @type {RegExp} */ (pattern).test(name))?.[1] ?? 0;
  return roundTo(inUnit, 10 ** Number(decimals));
}

/** Verschiebung zu UTC in Sekunden */
export function utcOffsetAt(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, timeZoneName: 'longOffset' }).formatToParts(ms);
  const name = parts.find(({ type }) => type === 'timeZoneName')?.value;
  const [, sign, hours, minutes] = /GMT([+-])(\d{2}):(\d{2})/.exec(name || '') || [];
  return hours ? (sign === '-' ? -1 : 1) * (Number(hours) * HOUR + Number(minutes) * 60) : 0;
}

/**
 * @param {Record<string, ModelCell>} models
 * @param {{ lat: number, lon: number, elevation: number }} place
 * @param {{ hourly: string[], days: number, hasQuarters: boolean, hasHighLayers: boolean, nowMs: number }} options
 * @returns {any} Antwort in der Form von Open-Meteo; null, wenn Wesentliches fehlt
 */
export function buildResponse(models, place, { hourly: names, days, hasQuarters, hasHighLayers, nowMs }) {
  const now = Math.floor(nowMs / 1000);
  const offset = utcOffsetAt(nowMs);
  const iso = (seconds) => new Date((seconds + offset) * 1000).toISOString().slice(0, 16);
  const thisHour = Math.floor(now / HOUR);
  const count = PAST_HOURS + days * 24 + 1;
  const axis = { first: thisHour - PAST_HOURS - SPARE_HOURS, count: count + 2 * SPARE_HOURS };
  const chain = modelChain(models, place, axis, { hasQuarters, hasHighLayers });
  const inRange = (values) => values.subarray(SPARE_HOURS, SPARE_HOURS + count);

  const sunCell = models[modelsFor(place).some(({ name }) => name === 'knmi') ? 'knmi' : 'ruc'].cell;
  const midnight = Math.floor((now + offset) / DAY) * DAY - offset;
  const isDay = (seconds) => {
    const start = Math.floor((seconds + offset) / DAY) * DAY - offset;
    const [rise, set] = sunTimes(start, offset, sunCell.lat, sunCell.lon);
    return seconds >= rise && seconds < set ? 1 : 0;
  };

  /** @type {Record<string, any[]>} */
  const hourly = { time: Array.from({ length: count }, (_, i) => iso((thisHour - PAST_HOURS + i) * HOUR)) };
  for (const name of names) {
    if (name === 'is_day') {
      hourly[name] = hourly.time.map((_, i) => isDay((thisHour - PAST_HOURS + i) * HOUR));
      continue;
    }
    const values = blended(chain, name);
    hourly[name] = values ? Array.from(inRange(values), (v) => toOutput(name, v)) : hourly.time.map(() => null);
  }
  if (ESSENTIAL.some((name) => hourly[name]?.includes(null))) return null;

  const dayStarts = Array.from({ length: days }, (_, d) => midnight + d * DAY);
  const extreme = (name, reduce) => {
    const values = blended(chain, name);
    return dayStarts.map((start) => {
      const from = start / HOUR - axis.first + 1;
      const part = values ? values.subarray(Math.max(0, from), from + 24) : [];
      return part.length === 24 ? toOutput('temperature_2m', reduce(...part)) : null;
    });
  };
  const sun = dayStarts.map((start) => sunTimes(start, offset, sunCell.lat, sunCell.lon));
  const answer = {
    latitude: sunCell.lat, longitude: sunCell.lon, elevation: place.elevation, utc_offset_seconds: offset, timezone: TIME_ZONE,
    hourly,
    daily: {
      time: dayStarts.map((start) => toLocationDateKey(start * 1000, offset)), sunrise: sun.map(([rise]) => iso(rise)), sunset: sun.map(([, set]) => iso(set)),
      temperature_2m_max: extreme('temperature_max', Math.max), temperature_2m_min: extreme('temperature_min', Math.min)
    }
  };
  if (!hasQuarters) return answer;

  const quarterAt = quarterHours(models, place);
  const thisQuarter = Math.floor(now / QUARTER) * QUARTER;
  const rounded = (seconds) => Object.fromEntries(Object.entries(quarterAt(seconds)).map(([name, value]) => [name, toOutput(name, value)]));
  const times = Array.from({ length: PAST_QUARTERS + FORECAST_QUARTERS }, (_, i) => thisQuarter + (i - PAST_QUARTERS) * QUARTER);
  const quarters = times.map(rounded);
  const series = (name) => quarters.map((values) => values[name]);
  return {
    ...answer,
    current: { time: iso(thisQuarter), interval: QUARTER, is_day: isDay(thisQuarter), ...quarters[PAST_QUARTERS] },
    minutely_15: {
      time: times.map(iso), temperature_2m: series('temperature_2m'), precipitation: series('precipitation'), weather_code: series('weather_code')
    }
  };
}
