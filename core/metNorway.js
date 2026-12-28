/**
 * BEST WEATHER — Weltweite Ersatzvorhersage des norwegischen Wetterdienstes (MET Norway)
 *
 * Letzte Stufe, wenn weder Open-Meteo noch eine Station des Deutschen Wetterdienstes helfen. Stündlich reicht sie zwei bis
 * drei Tage; die gröberen Sechs-Stunden-Schritte danach füllt die App nicht auf, diese Tage fehlen dann.
 */

import { resilientFetch } from '../httpClient.js';
import { RELOAD_AFTER_MS } from './apiBudget.js';
import { buildForecastFromRows, guessTimeZone, utcOffsetOf } from './fallbackForecast.js';

const HOUR = 60 * 60 * 1000;
const FORECAST_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
const PROVIDER = Object.freeze({ id: 'met-norway', name: 'MET Norway', url: 'https://www.met.no/en', detail: 'zwei bis drei Tage', calculated: ['Gefühlte Temperatur'] });

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const kmh = (ms) => (finite(ms) ? ms * 3.6 : null);

export const norwayUrl = ({ lat, lon, elevation }) => `${FORECAST_URL}?lat=${Number(lat).toFixed(3)}&lon=${Number(lon).toFixed(3)}&altitude=${Math.round(elevation)}`;

/** Zustand aus dem Symbol des Dienstes, z. B. „heavysnowshowersandthunder_day“ */
function conditionOf(symbol) {
  const name = String(symbol || '');
  return ['thunder', 'sleet', 'snow', 'fog', 'rain'].find((word) => name.includes(word))?.replace(/^thunder$/, 'thunderstorm') || 'dry';
}

/** Behält nur die stündlichen Schritte. Mengen gelten ab dem Zeitstempel, in der App bis zum Zeitstempel. */
export function compactNorway(json) {
  const steps = json?.properties?.timeseries || [];
  const during = new Map(steps.filter((s) => s.data?.next_1_hours).map((s) => [Date.parse(s.time) + HOUR, s.data.next_1_hours]));
  return steps.filter((s) => s.data?.next_1_hours || during.has(Date.parse(s.time))).map(({ time, data }) => {
    const now = data.instant?.details || {};
    const hour = during.get(Date.parse(time));
    const condition = conditionOf(hour?.summary?.symbol_code);
    return {
      timestamp: time, source_id: 'met-norway', temperature: now.air_temperature, relative_humidity: now.relative_humidity, dew_point: now.dew_point_temperature,
      wind_speed: kmh(now.wind_speed), wind_direction: now.wind_from_direction, wind_gust_speed: kmh(now.wind_speed_of_gust), pressure_msl: now.air_pressure_at_sea_level,
      cloud_cover: now.cloud_area_fraction, precipitation: hour?.details?.precipitation_amount ?? null,
      precipitation_probability: hour?.details?.probability_of_precipitation ?? null, condition, icon: condition === 'fog' ? 'fog' : ''
    };
  });
}

/** Zeitzone des Geräts, wenn sie zur geografischen Länge passt; sonst null, denn falsche Uhrzeiten wären schlimmer als keine. */
export function plausibleTimeZone({ lat, lon }, known, nowMs) {
  if (known && known !== 'GMT') return known;
  const zone = guessTimeZone(lat, lon);
  return Math.abs(utcOffsetOf(zone, nowMs) / 3600 - lon / 15) <= 2.5 ? zone : null;
}

/** `knownTimeZone` stammt aus einer früheren Vorhersage für diesen Ort. */
export async function fetchNorwayForecast(place, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now(), knownTimeZone = '' } = {}) {
  const timeZone = plausibleTimeZone(place, knownTimeZone, nowMs);
  if (!timeZone) return null;
  let fetchedAt = nowMs;
  const rows = await resilientFetch(norwayUrl(place), {
    ttlMs: HOUR, minAgeMs: RELOAD_AFTER_MS, signal, forceRefresh, transformResponse: compactNorway, onMeta: (m) => { fetchedAt = m.fetchedAt; }
  });
  const forecast = buildForecastFromRows(rows, { height: place.elevation }, place, { nowMs, timeZone, provider: PROVIDER });
  return forecast && { ...forecast, _fetchedAt: fetchedAt };
}
