/**
 * BEST WEATHER — Vorhersage gegen Messung
 *
 * Merkt sich auf diesem Gerät, was für eine Stunde vorhergesagt war, und stellt es dem Wert einer
 * vergleichbaren Station gegenüber. Der Vergleich ist reine Anzeige; gelernt wird getrennt davon in localTemperature.js.
 */

import { AlpineStorage } from '../storage.js';
import { locationTimeMs } from './timeUtils.js';

const PREFIX = 'bw_vfy2_';
const OLD_KEYS = /^bw_vfy_(fc_|act_|crowd_|locations_v1)/;
const HOUR = 60 * 60 * 1000;
const KEEP_HOURS = 72;
const MAX_PLACES = 15;
const OBSERVATION_MAX_AGE_MS = 3 * HOUR;
/** Unter dieser Zahl von Paaren wäre ein Mittelwert Zufall. */
const MIN_PAIRS = 3;

export const OBSERVATIONS = Object.freeze({
  clear: { label: 'Sonnig / klar', icon: '☀️' },
  partlyCloudy: { label: 'Heiter', icon: '🌤️' },
  cloudy: { label: 'Bewölkt', icon: '☁️' },
  fog: { label: 'Nebel', icon: '🌫️' },
  rain: { label: 'Regen', icon: '🌧️' },
  thunderstorm: { label: 'Gewitter', icon: '⛈️' },
  snow: { label: 'Schnee', icon: '❄️' }
});

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => (finite(v) ? Math.round(v * 10) / 10 : null);
const keyOf = (place) => `${PREFIX}${Number(place.lat).toFixed(2)},${Number(place.lon).toFixed(2)}`;

function read(place) {
  const stored = AlpineStorage.safeGetItem(keyOf(place), null);
  return stored && typeof stored === 'object' ? { f: {}, m: {}, o: [], ...stored } : { f: {}, m: {}, o: [] };
}

function write(place, entry, nowMs) {
  const cutoff = nowMs - KEEP_HOURS * HOUR;
  for (const part of [entry.f, entry.m]) for (const hour of Object.keys(part)) if (Number(hour) < cutoff) delete part[hour];
  AlpineStorage.safeSetItem(keyOf(place), { ...entry, ts: nowMs });
  prunePlaces();
}

function prunePlaces() {
  try {
    const places = [];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (OLD_KEYS.test(key)) localStorage.removeItem(key);
      else if (key.startsWith(PREFIX)) places.push([key, AlpineStorage.safeGetItem(key, {})?.ts || 0]);
    }
    places.sort((a, b) => b[1] - a[1]).slice(MAX_PLACES).forEach(([key]) => localStorage.removeItem(key));
  } catch (_) { /* Speicher gesperrt: dann wird nichts verglichen */ }
}

/** Vorhersagewert zu einem Zeitpunkt, linear zwischen den Stunden. */
function forecastAt(weather, key, ms) {
  const h = weather?.hourly;
  const times = h?.time || [];
  const i = times.findIndex((t) => locationTimeMs(t, weather.utc_offset_seconds) > ms) - 1;
  if (i < 0 || !finite(h[key]?.[i]) || !finite(h[key]?.[i + 1])) return null;
  const from = locationTimeMs(times[i], weather.utc_offset_seconds);
  return h[key][i] + ((ms - from) / HOUR) * (h[key][i + 1] - h[key][i]);
}

/**
 * Gemessene Werte neben der Vorhersage des Wetterdienstes für denselben Zeitpunkt. Nach der Anpassung an genau diese Messung
 * wäre ein Vergleich mit der Temperatur der App wertlos, deshalb steht hier der ursprüngliche Wert. Böen fehlen hier: Stationen melden
 * die stärkste der letzten 10 Minuten, das Modell die stärkste einer Stunde.
 */
export function compareWithMeasurement(weather, measurement) {
  if (!weather || !measurement) return [];
  const service = weather._local ? { ...weather, hourly: { ...weather.hourly, temperature_2m: weather._local.serviceTemperature } } : weather;
  // Der Unterschied passt zu den gezeigten, gerundeten Werten
  const row = (id, label, unit, round, measured, forecast) => (measured === null || forecast === null ? null
    : { id, label, unit, measured: round(measured), forecast: round(forecast), diff: round(round(measured) - round(forecast)) });
  return [
    row('temperature', 'Temperatur', '°C', round1, measurement.temperature, forecastAt(service, 'temperature_2m', measurement.timeMs)),
    row('wind', 'Wind', 'km/h', Math.round, measurement.windKmh, forecastAt(weather, 'wind_speed_10m', measurement.timeMs))
  ].filter(Boolean);
}

/** Merkt sich die Vorhersage der nächsten 24 Stunden; ein früherer Eintrag bleibt, damit der Vorlauf echt ist. */
export function rememberForecast(place, weather, nowMs = Date.now()) {
  if (!weather?.hourly?.time) return;
  const entry = read(place);
  weather.hourly.time.forEach((t, i) => {
    const ms = locationTimeMs(t, weather.utc_offset_seconds);
    if (ms <= nowMs || ms > nowMs + 24 * HOUR || entry.f[ms]) return;
    if (finite(weather.hourly.temperature_2m?.[i])) entry.f[ms] = [round1(weather.hourly.temperature_2m[i]), round1(weather.hourly.wind_speed_10m?.[i]), nowMs];
  });
  write(place, entry, nowMs);
}

/** Merkt sich eine Messung zur nächstgelegenen vollen Stunde (höchstens 30 Minuten Abstand). */
export function rememberMeasurement(place, measurement, nowMs = Date.now()) {
  if (!measurement || measurement.temperature === null) return;
  const entry = read(place);
  entry.m[Math.round(measurement.timeMs / HOUR) * HOUR] = [measurement.temperature, measurement.windKmh, measurement.stationName];
  write(place, entry, nowMs);
}

/**
 * Stunden der letzten 24 Stunden, für die es Vorhersage und Messung gibt, neueste zuerst.
 * @returns {{ pairs: Array<{ ms: number, forecast: number, measured: number, diff: number, leadHours: number, station: string }>, meanError: number | null }}
 */
export function getVerificationHistory(place, nowMs = Date.now()) {
  const { f, m } = read(place);
  const pairs = Object.keys(m).map(Number)
    .filter((ms) => ms > nowMs - 24 * HOUR && f[ms])
    .sort((a, b) => b - a)
    .map((ms) => ({
      ms, forecast: f[ms][0], measured: m[ms][0], diff: round1(m[ms][0] - f[ms][0]),
      leadHours: Math.max(1, Math.round((ms - f[ms][2]) / HOUR)), station: m[ms][2]
    }));
  const meanError = pairs.length >= MIN_PAIRS ? round1(pairs.reduce((sum, p) => sum + Math.abs(p.diff), 0) / pairs.length) : null;
  return { pairs, meanError };
}

/** Passt die Beobachtung zum Wettercode der Vorhersage? */
export function observationMatches(condition, code) {
  if (!finite(code)) return null;
  const groups = {
    clear: [0, 1], partlyCloudy: [1, 2], cloudy: [2, 3], fog: [45, 48], thunderstorm: [95, 96, 99],
    rain: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 68, 69, 80, 81, 82], snow: [68, 69, 71, 73, 75, 77, 85, 86]
  };
  return Boolean(groups[condition]?.includes(code));
}

export function saveObservation(place, condition, forecastCode, nowMs = Date.now()) {
  if (!OBSERVATIONS[condition]) return null;
  const entry = read(place);
  const observation = { ms: nowMs, condition, matches: observationMatches(condition, forecastCode), code: finite(forecastCode) ? forecastCode : null };
  entry.o = [observation, ...entry.o.filter((o) => nowMs - o.ms > OBSERVATION_MAX_AGE_MS)].slice(0, 20);
  write(place, entry, nowMs);
  return observation;
}

export function clearObservation(place, nowMs = Date.now()) {
  const entry = read(place);
  entry.o = entry.o.filter((o) => nowMs - o.ms > OBSERVATION_MAX_AGE_MS);
  write(place, entry, nowMs);
}

/** Eigene Meldung der letzten drei Stunden oder null. */
export function getObservation(place, nowMs = Date.now()) {
  return read(place).o.find((o) => nowMs - o.ms <= OBSERVATION_MAX_AGE_MS) || null;
}
