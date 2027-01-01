/**
 * BEST WEATHER — Vorhersage eines Ortes
 *
 * Quelle ist Open-Meteo, bei einem Ausfall der Deutsche Wetterdienst, danach MET Norway. Die Werte bleiben hier, wie sie sind; die
 * Temperatur passt localTemperature.js erst danach an Messungen an. Ausnahmen sind
 * Nullgrad- und Schneefallgrenze (alpinePhysics.js) und Schnee statt Regen darüber (snowAtHeight.js), beide an Messungen
 * geprüft. Was sich exakt aus den Stundenwerten ergibt, wird ergänzt statt mit abgefragt.
 */

import { resilientFetch, HttpStatusError } from '../httpClient.js';
import { RELOAD_AFTER_MS } from './apiBudget.js';
import { ANCHOR_LEVEL, BASE_LEVELS, completeLayers, LAYER_FIELDS, pressureAtHeight, pressureLevelsFor } from './alpinePhysics.js';
import { validateCurrentWeather, validateHourlyWeather } from './contracts.js';
import { summarizeDays } from './dayData.js';
import { fetchFallbackForecast } from './fallbackForecast.js';
import { fetchNorwayForecast } from './metNorway.js';
import { fetchOwnForecast } from './ownForecast/load.js';
import { computeDewPoint } from './physics/precipAndComfort.js';
import { snowInsteadOfRain } from './physics/snowAtHeight.js';
import { locationTimeMs, toLocationDateKey } from './timeUtils.js';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

export const FORECAST_TTL_MS = 60 * MINUTE;
/** So alt darf eine gespeicherte Vorhersage bei einem Ausfall sein, bevor der Ersatzdienst gefragt wird. */
const STALE_BEFORE_FALLBACK_MS = 3 * HOUR;
/** Ab diesem Alter nennt die App den Stand ausdrücklich. */
export const STALE_NOTICE_MS = 60 * MINUTE;

/**
 * Vorhersage in Deutschland, Österreich und der Schweiz aus den eigenen Dateien statt von Open-Meteo. Aus, bis der tägliche Vergleich
 * (services/forecast/README.md) mindestens eine Woche lang gleiche Werte gezeigt hat.
 */
export const USES_OWN_FORECAST = false;

const FORECAST_DAYS = 10;
const CURRENT = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day', 'precipitation', 'snowfall', 'weather_code',
  'cloud_cover', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index'
];
const HOURLY = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day', 'precipitation_probability', 'precipitation', 'weather_code',
  'pressure_msl', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'cloud_cover',
  'cape', 'snowfall', 'snow_depth', 'freezing_level_height', 'sunshine_duration'
];
const QUARTER_HOURLY = ['temperature_2m', 'precipitation', 'weather_code'];
/** Werte für Punkte einer Tour; weniger Felder zählen beim Wetterdienst als weniger Abrufe. */
const TOUR_HOURLY = [
  'temperature_2m', 'apparent_temperature', 'is_day', 'precipitation_probability', 'precipitation', 'weather_code', 'visibility', 'wind_speed_10m',
  'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'cloud_cover', 'cape', 'snowfall', 'snow_depth', 'freezing_level_height', 'sunshine_duration'
];
/** Was Widget und Siri zeigen. Sie laden auch ohne geöffnete App, deshalb zählt hier jedes Feld besonders. */
const WIDGET_HOURLY = [
  'temperature_2m', 'is_day', 'precipitation_probability', 'precipitation', 'weather_code', 'cloud_cover', 'snowfall', 'sunshine_duration'
];
const WIDGET_DAYS = 3;

/**
 * Stündliche Werte, die gebraucht werden. Jeder Ort braucht Temperatur und Feuchte dreier Luftschichten für die Schneefallgrenze, Touren
 * nur die Temperatur. Weitere Schichten, Höhenwind und Strahlung gibt es für Berge.
 */
export function hourlyFields(elevation, { isMountain = false, isTour = false, isWidget = false } = {}) {
  const hourly = new Set(isTour ? TOUR_HOURLY : (isWidget ? WIDGET_HOURLY : HOURLY));
  const addLayers = (levels, values) => levels.forEach((hpa) => values.forEach((v) => hourly.add(`${v}_${hpa}hPa`)));
  if (isTour) {
    addLayers(BASE_LEVELS, ['temperature']);
    addLayers([ANCHOR_LEVEL], ['geopotential_height']);
  } else {
    LAYER_FIELDS.forEach((key) => hourly.add(key));
  }
  if (isMountain) {
    ['shortwave_radiation', 'direct_normal_irradiance', 'diffuse_radiation'].forEach((key) => hourly.add(key));
    addLayers(pressureLevelsFor(elevation), ['temperature', 'relative_humidity', 'wind_speed', 'wind_direction']);
  }
  return [...hourly];
}

/**
 * Adresse der Vorhersage. Das Widget fragt weniger als die Hälfte ab; die aktuellen Werte dafür ergänzt `prepareForecast`.
 */
export function buildForecastUrl({ lat, lon, elevation }, { isMountain = false, isTour = false, isWidget = false } = {}) {
  const days = isWidget ? WIDGET_DAYS : FORECAST_DAYS;
  /** @type {Record<string, string>} */
  const params = {
    latitude: Number(lat).toFixed(3),
    longitude: Number(lon).toFixed(3),
    hourly: hourlyFields(elevation, { isMountain, isTour, isWidget }).join(','),
    // Höchst- und Tiefstwerte kommen aus dem Modell selbst; sie treffen auch Spitzen zwischen den vollen Stunden
    daily: [...(isWidget ? [] : ['sunrise', 'sunset']), ...(isTour ? [] : ['temperature_2m_max', 'temperature_2m_min'])].join(','),
    // Ohne forecast_hours liefert Open-Meteo bei past_hours 16 statt 10 Tage. Mit 241 ist auch die letzte Stunde des zehnten Tages dabei.
    past_hours: '24',
    forecast_hours: String(days * 24 + 1),
    forecast_days: String(days),
    timezone: 'auto'
  };
  // Ohne bekannte Höhe rechnet der Wetterdienst mit seinem eigenen Geländemodell
  if (finite(elevation)) params.elevation = String(Math.round(elevation));
  if (!isTour) {
    params.current = isWidget ? 'is_day' : CURRENT.join(',');
    params.minutely_15 = QUARTER_HOURLY.join(',');
    params.past_minutely_15 = '4';
    params.forecast_minutely_15 = '24';
  }
  // Auch das Widget der iOS-App baut diese Adresse. Dort fehlt URLSearchParams
  return `${FORECAST_URL}?${Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}

/**
 * Aktuelle Werte, die nicht mit abgefragt wurden, aus der Viertelstunde mit demselben Stempel. Dort stehen dieselben Zahlen
 * (verglichen an 63 Orten im Dezember 2026). Wolken und Schneeanteil nimmt `weatherAt` aus den Stundenwerten.
 */
function completeCurrent({ current, minutely_15: quarters }) {
  const i = current && !finite(current.temperature_2m) ? (quarters?.time || []).indexOf(current.time) : -1;
  if (i < 0) return current;
  return { ...current, ...Object.fromEntries(QUARTER_HOURLY.map((key) => [key, quarters[key]?.[i]])) };
}

/**
 * Prüft eine Open-Meteo-Antwort und bringt sie in Form: Stunden beginnen um 00:00 Uhr des ersten Tages,
 * die 24 Stunden davor liegen getrennt in `_past`. Der letzte Eintrag ist 24 Uhr des letzten Tages, denn dort stehen
 * Mengen und Böen der Stunde davor. Gibt null zurück, wenn Wesentliches fehlt.
 */
export function prepareForecast(raw) {
  if (!raw?.daily?.time?.length || !raw.hourly?.time?.length) return null;
  const hourly = validateHourlyWeather(raw.hourly);
  if (!hourly) return null;
  const current = validateCurrentWeather(completeCurrent(raw));

  completeLayers(hourly);
  const quarters = snowInsteadOfRain({ elevation: raw.elevation, hourly, current, minutely_15: raw.minutely_15 });
  hourly.surface_pressure = hourly.time.map((_, i) => pressureAtHeight(hourly.pressure_msl?.[i], hourly.temperature_2m[i], raw.elevation));
  hourly.dew_point_2m = hourly.time.map((_, i) => computeDewPoint(hourly.temperature_2m[i], hourly.relative_humidity_2m?.[i]));
  const daily = summarizeDays(raw.daily, hourly);

  const firstDay = String(raw.daily.time[0]).slice(0, 10);
  const lastDay = String(raw.daily.time[raw.daily.time.length - 1]).slice(0, 10);
  const start = Math.max(0, hourly.time.findIndex((t) => String(t).slice(0, 10) >= firstDay));
  const after = hourly.time.findIndex((t) => String(t).slice(0, 10) > lastDay);
  const end = after < 0 ? hourly.time.length : after + 1;
  const past = { time: raw.hourly.time };
  for (const key of ['precipitation', 'snowfall', 'temperature_2m', 'wind_speed_10m', 'wind_gusts_10m', 'pressure_msl']) past[key] = hourly[key] || [];
  for (const key of Object.keys(hourly)) hourly[key] = hourly[key].slice(start, end);

  // „current“ nennt die Menge der letzten 15 Minuten, nicht einer Stunde
  if (current) {
    current.precip_rate = finite(current.precipitation) ? Math.round((current.precipitation * 36000) / (raw.current.interval || 3600)) / 10 : null;
    current.surface_pressure = pressureAtHeight(current.pressure_msl, current.temperature_2m, raw.elevation);
  }
  return { ...raw, current, hourly, daily, minutely_15: quarters, _past: past };
}

/** Alle Tage der Vorhersage liegen in der Vergangenheit. */
function isExpired(raw, nowMs) {
  const days = raw?.daily?.time;
  return !days?.length || String(days[days.length - 1]).slice(0, 10) < toLocationDateKey(nowMs, raw.utc_offset_seconds);
}

/** Antwort aus den eigenen Dateien; null, wenn sie gerade nicht gelten oder der Ort außerhalb liegt. */
async function loadOwn(place, options) {
  try {
    return await fetchOwnForecast(place, { ...options, hourly: hourlyFields(place.elevation, options), days: FORECAST_DAYS });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    console.warn('Eigene Vorhersagedateien nicht nutzbar:', err?.message || err);
    return null;
  }
}

/**
 * Lädt die Vorhersage. `_fetchedAt` nennt den wirklichen Abruf beim Wetterdienst, `_stale` ist gesetzt,
 * wenn der Dienst gerade nicht antwortet und deshalb ein gespeicherter Stand kommt.
 */
export async function fetchForecast(place, /** @type {LoadOptions & { isMountain?: boolean, isTour?: boolean, useOwnFiles?: boolean }} */ options = {}) {
  const { isMountain, isTour, signal, forceRefresh = false, nowMs = Date.now(), useOwnFiles = USES_OWN_FORECAST } = options;
  let raw = null;
  let meta = { fetchedAt: nowMs, stale: false };
  let failure = null;
  const onMeta = (m) => { meta = m; };
  try {
    raw = (useOwnFiles && await loadOwn(place, { isMountain, isTour, signal, forceRefresh, nowMs, onMeta }))
      || await resilientFetch(buildForecastUrl(place, { isMountain, isTour }), {
        ttlMs: FORECAST_TTL_MS, minAgeMs: RELOAD_AFTER_MS, timeoutMs: 9000, signal, forceRefresh, onMeta
      });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    failure = err;
  }

  const prepared = raw && !isExpired(raw, nowMs) ? prepareForecast(raw) : null;
  if (prepared && !(meta.stale && nowMs - meta.fetchedAt > STALE_BEFORE_FALLBACK_MS)) {
    return { ...prepared, _fetchedAt: meta.fetchedAt, _stale: meta.stale };
  }

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  // Die Ersatzdienste rechnen auf die Höhe des Ortes um und brauchen sie deshalb
  if (!isOffline && finite(place.elevation)) {
    for (const load of [fetchFallbackForecast, fetchNorwayForecast]) {
      try {
        const fallback = await load(place, { signal, forceRefresh, nowMs, knownTimeZone: raw?.timezone });
        if (fallback) return { ...fallback, _stale: false };
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        console.warn('Ersatzvorhersage nicht erreichbar:', err?.message || err);
      }
    }
  }
  if (prepared) return { ...prepared, _fetchedAt: meta.fetchedAt, _stale: true };
  throw failure || new HttpStatusError(503, 'Keine Vorhersage verfügbar', { url: FORECAST_URL });
}

/** Summe der letzten 24 Stunden vor jetzt laut Modell, z. B. Neuschnee in cm; null ohne vollständige Daten. */
export function sumPast24h(forecast, key, nowMs = Date.now()) {
  const past = forecast?._past;
  if (!past?.time?.length || !past[key]?.length) return null;
  const values = past.time
    .map((t, i) => ({ ms: locationTimeMs(t, forecast.utc_offset_seconds), v: past[key][i] }))
    .filter(({ ms, v }) => ms > nowMs - 24 * HOUR && ms <= nowMs && finite(v));
  return values.length >= 20 ? Math.round(values.reduce((sum, { v }) => sum + v, 0) * 10) / 10 : null;
}
