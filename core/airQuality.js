/**
 * BEST WEATHER — Luftqualität und Pollen
 *
 * Vorhersage des Copernicus-Atmosphärendienstes (CAMS). In Europa kommt sie aus den eigenen Dateien (airFiles.js), anderswo und bei
 * deren Ausfall mit denselben Werten von Open-Meteo. Der Europäische Luftqualitätsindex ist schon berechnet; hier wird nur die Stufe
 * dazu benannt.
 */

import { resilientFetch } from '../httpClient.js';
import { airFileFor, isCurrentRun, toPlaceTime } from './airFiles.js';
import { RELOAD_AFTER_MS } from './apiBudget.js';
import { analyzePollenSeries, POLLEN_SPECIES } from './pollenEngine.js';
import { closestTimeIndex, locationTimeMs } from './timeUtils.js';

const HOUR = 60 * 60 * 1000;
/** CAMS rechnet einmal am Tag neu. */
const TTL_MS = 3 * HOUR;
const AIR_KEYS = ['european_aqi', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide'];

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Stufen des Europäischen Luftqualitätsindex (Europäische Umweltagentur). */
const AQI_LEVELS = [
  { until: 20, level: 1, label: 'Gut', color: 'var(--scale-1)', advice: 'Draußen ist alles wie gewohnt möglich.' },
  { until: 40, level: 2, label: 'Ordentlich', color: 'var(--scale-2)', advice: 'Für die meisten Menschen unproblematisch.' },
  { until: 60, level: 3, label: 'Mäßig', color: 'var(--scale-3)', advice: 'Wer empfindlich ist, sollte Anstrengung im Freien bei Beschwerden verringern.' },
  { until: 80, level: 4, label: 'Schlecht', color: 'var(--scale-4)', advice: 'Anstrengung im Freien bei Husten, gereizten Augen oder Atemnot verringern.' },
  { until: 100, level: 5, label: 'Sehr schlecht', color: 'var(--scale-5)', advice: 'Anstrengung im Freien einschränken; wer empfindlich ist, sollte sie vermeiden.' },
  { until: Infinity, level: 6, label: 'Äußerst schlecht', color: 'var(--scale-6)', advice: 'Anstrengung im Freien vermeiden.' }
];

export function describeAirQuality(index) {
  if (!finite(index) || index < 0) return null;
  const level = AQI_LEVELS.find((l) => index <= l.until);
  return { index: Math.round(index), level: level.level, label: level.label, color: level.color, advice: level.advice };
}

/** Bringt die Antwort in Form; null, wenn der Dienst keinen Wert für jetzt hat. */
export function parseAirQuality(data, /** @type {{ nowMs?: number, profile?: any, weatherHourly?: any }} */ { nowMs = Date.now(), profile, weatherHourly = null } = {}) {
  const hourly = data?.hourly;
  if (!Array.isArray(hourly?.time) || !hourly.time.length) return null;
  const idx = closestTimeIndex(hourly.time, data.utc_offset_seconds, nowMs);
  if (Math.abs(locationTimeMs(hourly.time[idx], data.utc_offset_seconds) - nowMs) > 90 * 60 * 1000) return null;
  const at = (key) => (finite(hourly[key]?.[idx]) ? hourly[key][idx] : null);
  const result = {
    timestamp: hourly.time[idx],
    utcOffsetSeconds: data.utc_offset_seconds,
    aqi: describeAirQuality(at('european_aqi')),
    pollutants: { pm25: at('pm2_5'), pm10: at('pm10'), ozone: at('ozone'), no2: at('nitrogen_dioxide') },
    hourly
  };
  return { ...result, pollen: analyzePollenSeries(hourly, { currentIdx: idx, profile, weatherHourly }) };
}

/** Dieselbe Vorhersage, neu bezogen auf eine Uhrzeit oder ein geändertes Pollenprofil. */
export function airQualityAt(airQuality, options) {
  return airQuality && parseAirQuality({ hourly: airQuality.hourly, utc_offset_seconds: airQuality.utcOffsetSeconds }, options);
}

export function buildAirQualityUrl(lat, lon) {
  const keys = [...AIR_KEYS, ...POLLEN_SPECIES.map((s) => s.apiField)];
  return `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${Number(lat).toFixed(2)}&longitude=${Number(lon).toFixed(2)}` +
    `&hourly=${keys.join(',')}&forecast_days=4&timezone=auto`;
}

/** Werte aus der eigenen Datei; null, wenn es für den Ort keine gibt oder sie veraltet ist. */
async function loadOwnFile({ lat, lon }, nowMs, options) {
  const file = airFileFor(lat, lon);
  if (!file) return null;
  try {
    const air = await resilientFetch(file.url, { ...options, cacheKey: file.cacheKey, asBytes: true, transformResponse: file.read });
    return isCurrentRun(air.runMs, nowMs) ? air : null;
  } catch (err) {
    if (options.signal?.aborted) throw err;
    console.warn('Luftwerte aus der eigenen Datei nicht verfügbar:', err?.message || err);
    return null;
  }
}

/**
 * @param {{ lat: number, lon: number }} place
 * @param {LoadOptions & { profile?: any, weatherHourly?: any, forecast?: Promise<{ weatherData: any }> }} [options]
 *   `forecast`: die Vorhersage für denselben Ort. Nur sie nennt den Abstand zur Weltzeit, ohne sie wird Open-Meteo gefragt.
 */
export async function fetchAirQuality({ lat, lon }, { signal, forceRefresh = false, profile, weatherHourly, forecast, nowMs = Date.now() } = {}) {
  const options = { ttlMs: TTL_MS, minAgeMs: RELOAD_AFTER_MS, signal, forceRefresh };
  const own = forecast ? await loadOwnFile({ lat, lon }, nowMs, options) : null;
  const offset = own ? (await forecast).weatherData.utc_offset_seconds : null;
  const data = Number.isInteger(offset) ? toPlaceTime(own, offset) : await resilientFetch(buildAirQualityUrl(lat, lon), options);
  return parseAirQuality(data, { nowMs, profile, weatherHourly });
}
