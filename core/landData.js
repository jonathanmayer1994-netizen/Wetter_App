/**
 * BEST WEATHER — Regen, Boden und trockene Zeiten für Garten, Feld und Hof
 *
 * Bodenwerte und die Mengen der letzten Tage kommen von Open-Meteo und stammen aus dem Wettermodell, nicht aus einem
 * Regenmesser. Alles ab jetzt rechnet mit derselben Vorhersage wie der Rest der App.
 */

import { resilientFetch } from '../httpClient.js';
import { staysDry } from './conditions.js';
import { sumPast24h } from './forecast.js';
import { finite, sumNextHours } from './metrics.js';
import { closestTimeIndex, locationTimeMs, toLocationDateKey } from './timeUtils.js';

const HOUR = 60 * 60 * 1000;
const TTL_MS = 3 * HOUR;
const FIELDS = ['precipitation', 'soil_temperature_0cm', 'soil_temperature_6cm', 'soil_moisture_3_to_9cm', 'et0_fao_evapotranspiration'];
/** Fünf Meter je Sekunde: Bis dahin gilt Spritzen und Ausbringen als vertretbar (gute fachliche Praxis im Pflanzenschutz). */
const CALM_WIND_KMH = 18;

export function buildLandUrl({ lat, lon, elevation }) {
  const params = new URLSearchParams({
    latitude: lat.toFixed(3), longitude: lon.toFixed(3), hourly: FIELDS.join(','), past_days: '7', forecast_days: '8', timezone: 'auto'
  });
  if (finite(elevation)) params.set('elevation', String(Math.round(elevation)));
  return `https://api.open-meteo.com/v1/forecast?${params}`;
}

/** Bodenwerte von vor sieben bis in sieben Tagen, mit dem Zeitpunkt des Abrufs. */
export async function fetchLandData(place, /** @type {LoadOptions} */ { signal } = {}) {
  let fetchedAtMs = Date.now();
  const data = await resilientFetch(buildLandUrl(place), { ttlMs: TTL_MS, signal, onMeta: (meta) => { fetchedAtMs = meta.fetchedAt; } });
  if (!data?.hourly?.time?.length) throw new Error('Bodenwerte unvollständig');
  return { ...data, fetchedAtMs };
}

/** Summe über Indizes [from, to); null, wenn mehr als ein Zehntel der Werte fehlt. */
function sumRange(series, from, to) {
  const values = (series || []).slice(Math.max(0, from), to).filter(finite);
  return from >= 0 && values.length >= (to - from) * 0.9 ? Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10 : null;
}

/**
 * Zusammenhängende Abschnitte ab jetzt, in denen jede Stunde die Bedingung erfüllt. Mengen sind mit dem Ende der Stunde
 * gestempelt, deshalb beginnt ein Abschnitt an der Stunde davor.
 */
function findSpans(hourly, from, until, isMatch) {
  const spans = [];
  let start = -1;
  for (let i = from + 1; i <= until; i++) {
    const matches = i < until && isMatch(i);
    if (matches && start < 0) start = i - 1;
    else if (!matches && start >= 0) {
      spans.push({ start, end: i - 1, hours: i - 1 - start });
      start = -1;
    }
  }
  return spans;
}

const rangeOf = (series, start, end) => {
  const values = (series || []).slice(start, end + 1).filter(finite);
  return values.length ? { min: Math.min(...values), max: Math.max(...values), mean: values.reduce((a, b) => a + b, 0) / values.length } : null;
};

/** Trockene Zeiten der nächsten zehn Tage, ab `minHours` Stunden Länge. */
export function findDryWindows(forecast, { minHours = 6, nowMs = Date.now() } = {}) {
  const hourly = forecast?.hourly;
  const offset = forecast?.utc_offset_seconds;
  if (!hourly?.time?.length) return [];
  const now = closestTimeIndex(hourly.time, offset, nowMs);
  return findSpans(hourly, now, hourly.time.length, (i) => staysDry(hourly, i)).filter((s) => s.hours >= minHours).map(({ start, end, hours }) => ({
    startMs: locationTimeMs(hourly.time[start], offset),
    endMs: locationTimeMs(hourly.time[end], offset),
    hours,
    /** Das Ende der Vorhersage ist nicht das Ende der Trockenheit. */
    isOpenEnd: end === hourly.time.length - 1,
    temp: rangeOf(hourly.temperature_2m, start, end),
    humidity: rangeOf(hourly.relative_humidity_2m, start, end),
    gusts: rangeOf(hourly.wind_gusts_10m, start + 1, end),
    risk: rangeOf(hourly.precipitation_probability, start + 1, end)
  }));
}

/** Windarme, trockene Zeiten in den nächsten 36 Stunden. */
export function findCalmWindows(forecast, { nowMs = Date.now() } = {}) {
  const hourly = forecast?.hourly;
  const offset = forecast?.utc_offset_seconds;
  if (!hourly?.time?.length) return [];
  const now = closestTimeIndex(hourly.time, offset, nowMs);
  const isCalm = (i) => finite(hourly.wind_speed_10m?.[i]) && Math.max(hourly.wind_speed_10m[i], hourly.wind_speed_10m[i - 1] ?? 0) <= CALM_WIND_KMH && staysDry(hourly, i);
  return findSpans(hourly, now, Math.min(hourly.time.length, now + 37), isCalm).filter((s) => s.hours >= 2)
    .map(({ start, end, hours }) => ({ startMs: locationTimeMs(hourly.time[start], offset), endMs: locationTimeMs(hourly.time[end], offset), hours }));
}

/** Regen je Kalendertag: bisherige Tage aus den Bodenwerten, ab heute aus der Vorhersage. */
function rainByDay(land, forecast, todayKey) {
  const past = new Map();
  land.hourly.time.forEach((t, i) => {
    // Die Menge bis 00:00 Uhr gehört noch zum Vortag
    const key = toLocationDateKey(locationTimeMs(t, land.utc_offset_seconds) - 1, land.utc_offset_seconds);
    const mm = land.hourly.precipitation?.[i];
    if (key < todayKey && finite(mm)) past.set(key, [...(past.get(key) || []), mm]);
  });
  const days = [...past].filter(([, values]) => values.length >= 23)
    .map(([dateKey, values]) => ({ dateKey, mm: Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10, isPast: true }));
  (forecast.daily?.time || []).forEach((t, i) => {
    const dateKey = String(t).slice(0, 10);
    const mm = forecast.daily.precipitation_sum?.[i];
    if (dateKey >= todayKey && days.length < 14) days.push({ dateKey, mm: finite(mm) ? mm : null, isPast: false });
  });
  return days;
}

/**
 * Alles für die Landansicht zu einem Zeitpunkt.
 * @param {{ land: any, forecast: any, nowMs?: number }} input
 */
export function describeLand({ land, forecast, nowMs = Date.now() }) {
  const h = land.hourly;
  const offset = land.utc_offset_seconds;
  const now = closestTimeIndex(h.time, offset, nowMs);
  const hour = closestTimeIndex(forecast.hourly.time, forecast.utc_offset_seconds, nowMs);
  const todayKey = toLocationDateKey(nowMs, offset);
  const past7d = sumRange(h.precipitation, now - 167, now + 1);
  const evaporated = sumRange(h.et0_fao_evapotranspiration, now - 167, now + 1);
  const evaporating = sumRange(h.et0_fao_evapotranspiration, now + 1, now + 169);
  const next7d = sumNextHours(forecast.hourly.precipitation, hour, 168);
  const balance = (rain, loss) => (rain === null || loss === null ? null : Math.round(rain - loss));
  const at = (key, i) => (finite(h[key]?.[i]) ? h[key][i] : null);
  const moisture = at('soil_moisture_3_to_9cm', now);
  const moistureBefore = at('soil_moisture_3_to_9cm', now - 168);
  const surface = h.soil_temperature_0cm || [];
  const frost = findSpans(h, now - 1, Math.min(h.time.length, now + 49), (i) => finite(surface[i]) && surface[i] <= 0)[0];
  return {
    fetchedAtMs: land.fetchedAtMs,
    rain: { past24h: sumPast24h(forecast, 'precipitation', nowMs), past7d, next24h: sumNextHours(forecast.hourly.precipitation, hour, 24), next7d, days: rainByDay(land, forecast, todayKey) },
    evaporation: { past7d: evaporated, next7d: evaporating },
    balance: { past7d: balance(past7d, evaporated), next7d: balance(next7d, evaporating) },
    soil: {
      surface: at('soil_temperature_0cm', now),
      depth6cm: at('soil_temperature_6cm', now),
      moisturePct: moisture === null ? null : Math.round(moisture * 100),
      moistureChangePct: moisture === null || moistureBefore === null ? null : Math.round((moisture - moistureBefore) * 100),
      frost: frost ? {
        startMs: locationTimeMs(h.time[frost.start + 1], offset),
        endMs: locationTimeMs(h.time[frost.end], offset),
        isNow: frost.start + 1 <= now,
        lowest: rangeOf(surface, frost.start + 1, frost.end).min
      } : null,
      hours: Array.from({ length: 49 }, (_, i) => now + i).filter((i) => i < h.time.length)
        .map((i) => ({ time: h.time[i], surface: at('soil_temperature_0cm', i), depth6cm: at('soil_temperature_6cm', i) }))
    }
  };
}
