/**
 * BEST WEATHER — Wetterzustand und Werte eines Zeitpunkts
 *
 * Eine Quelle für Symbol und Text in Kopfbereich, Stundenleiste und Tagesansicht. Regenmengen werden
 * überall in mm pro Stunde angegeben: Open-Meteo nennt je nach Raster die Menge von 15 oder 60 Minuten.
 */

import { WMO_CODES } from './constants.js';
import { glazeLevel, isPrecipCode, phaseFromCode, phaseFromSnowShare, snowAmount, snowShareOf } from './physics/precipAndComfort.js';
import { phaseDuring } from './physics/snowAtHeight.js';
import { closestTimeIndex, locationTimeMs } from './timeUtils.js';

const MINUTE = 60 * 1000;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Ab dieser Rate (mm/h) gilt es als nass. */
export const WET_RATE = 0.1;
/** Ab diesen Raten (mm/h) heißt Regen in Worten und auf der Karte mäßig und stark, wie beim Deutschen Wetterdienst. */
export const MODERATE_RATE = 2.5;
export const HEAVY_RATE = 10;
/** Rechnet das Modell trocken, aber mehr als jede zweite Variante mit Regen, taugt die Stunde nicht zum Planen. */
const MAX_RAIN_RISK = 50;

/** Bleibt es in der Stunde, die bei `hourly.time[i]` endet, voraussichtlich trocken? */
export const staysDry = (hourly, i) => finite(hourly.precipitation?.[i]) && hourly.precipitation[i] < WET_RATE && !(hourly.precipitation_probability?.[i] > MAX_RAIN_RISK);

const CURRENT_KEYS = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day', 'snowfall', 'weather_code', 'cloud_cover', 'pressure_msl',
  'surface_pressure', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'precipitation'
];
/** Diese Werte stempelt Open-Meteo mit dem Ende der Stunde, die sie beschreiben. */
const DURING_HOUR = new Set(['snowfall', 'weather_code', 'wind_gusts_10m', 'precipitation']);

/**
 * Werte für jetzt: die aktuellen des Dienstes, solange sie höchstens 30 Minuten alt sind, sonst aus der Vorhersage:
 * Temperatur und Wind der nächstliegenden Stunde, Mengen, Böen und Wettercode der laufenden. null, wenn die Vorhersage
 * den Zeitpunkt nicht mehr abdeckt. `precip_rate` ist die Niederschlagsrate in mm/h.
 */
export function currentValues(weather, nowMs = Date.now()) {
  const offset = weather?.utc_offset_seconds;
  const cur = weather?.current;
  if (cur && finite(cur.temperature_2m) && (!cur.time || Math.abs(locationTimeMs(cur.time, offset) - nowMs) <= 30 * MINUTE)) return cur;
  const h = weather?.hourly;
  const i = closestTimeIndex(h?.time, offset, nowMs);
  if (!h?.time?.[i] || Math.abs(locationTimeMs(h.time[i], offset) - nowMs) > 45 * MINUTE || !finite(h.temperature_2m?.[i])) return null;
  const running = sectionIndex(h.time, offset, nowMs, 60 * MINUTE);
  /** @type {Record<string, any>} */
  const values = { time: h.time[i] };
  for (const key of CURRENT_KEYS) values[key] = h[key]?.[DURING_HOUR.has(key) ? running : i] ?? null;
  values.precip_rate = values.precipitation;
  return values;
}

/** Wert einer Reihe zwischen zwei Zeitpunkten; Mengen (z. B. Regen) dürfen so nicht berechnet werden. */
function interpolate(series, times, offset, ms) {
  if (!series) return null;
  const after = times.findIndex((t) => locationTimeMs(t, offset) >= ms);
  if (after < 0) return null;
  const t1 = locationTimeMs(times[after], offset);
  if (t1 === ms || after === 0) return finite(series[after]) && Math.abs(t1 - ms) <= 60 * MINUTE ? series[after] : null;
  const t0 = locationTimeMs(times[after - 1], offset);
  const [a, b] = [series[after - 1], series[after]];
  if (!finite(a) || !finite(b)) return finite(a) ? a : (finite(b) ? b : null);
  return a + ((ms - t0) / (t1 - t0)) * (b - a);
}

/** Index des Abschnitts, in dem der Zeitpunkt liegt. Open-Meteo stempelt Mengen mit dem Ende des Abschnitts. */
function sectionIndex(times, offset, ms, lengthMs) {
  const i = (times || []).findIndex((t) => locationTimeMs(t, offset) > ms);
  return i >= 0 && locationTimeMs(times[i], offset) - ms <= lengthMs ? i : -1;
}

/**
 * Wetter der Stunde, die bei `hourly.time[i]` beginnt. Temperatur und Wind gelten zu Beginn der Stunde. Mengen,
 * Wahrscheinlichkeit, Böen und Wettercode stehen erst im folgenden Eintrag, weil Open-Meteo sie mit dem Ende der Stunde stempelt.
 */
export function hourAt(hourly, i) {
  const value = (key, k) => (finite(hourly[key]?.[k]) ? hourly[key][k] : null);
  const clouds = [value('cloud_cover', i), value('cloud_cover', i + 1)].filter(finite);
  const sunSec = value('sunshine_duration', i + 1);
  return {
    temp: value('temperature_2m', i), wind: value('wind_speed_10m', i), windDeg: value('wind_direction_10m', i),
    cloudCover: clouds.length ? clouds.reduce((a, b) => a + b, 0) / clouds.length : null,
    gusts: value('wind_gusts_10m', i + 1), pop: value('precipitation_probability', i + 1), rate: value('precipitation', i + 1),
    snowCm: value('snowfall', i + 1), code: value('weather_code', i + 1), sunMinutes: sunSec === null ? null : sunSec / 60,
    isDay: hourly.is_day?.[i] !== 0 || hourly.is_day?.[i + 1] === 1
  };
}

/**
 * Vorhersage für einen beliebigen Zeitpunkt; nutzt das 15-Minuten-Raster, soweit es reicht. `snowShare` ist der Anteil
 * Schnee in dieser Stunde, `wetPhase` die Niederschlagsart, falls es entgegen der Vorhersage nass ist.
 */
export function forecastAt(weather, ms) {
  const h = weather?.hourly;
  const offset = weather?.utc_offset_seconds;
  if (!h?.time) return null;
  const quarter = weather.minutely_15;
  const q = sectionIndex(quarter?.time, offset, ms, 15 * MINUTE);
  const hourEnd = sectionIndex(h.time, offset, ms, 60 * MINUTE);
  const nearest = closestTimeIndex(h.time, offset, ms);
  const value = (key) => interpolate(h[key], h.time, offset, ms);
  const quarterValue = (key) => (q >= 0 && finite(quarter[key]?.[q]) ? quarter[key][q] : null);
  const quarterRain = quarterValue('precipitation');
  const hourRain = hourEnd >= 0 ? (h.precipitation?.[hourEnd] ?? null) : null;
  const rate = quarterRain !== null ? Math.round(quarterRain * 40) / 10 : hourRain;
  const snowShare = hourEnd >= 0 ? snowShareOf(h.snowfall?.[hourEnd], hourRain) : null;
  return {
    ms, rate, snowShare,
    wetPhase: hourEnd >= 0 ? phaseDuring(weather, hourEnd) : null,
    temp: q >= 0 ? (interpolate(quarter.temperature_2m, quarter.time, offset, ms) ?? value('temperature_2m')) : value('temperature_2m'),
    wind: value('wind_speed_10m'),
    gusts: hourEnd >= 0 ? (h.wind_gusts_10m?.[hourEnd] ?? null) : null,
    windDeg: h.wind_direction_10m?.[nearest] ?? null,
    pop: hourEnd >= 0 ? (h.precipitation_probability?.[hourEnd] ?? null) : null,
    snowCm: snowAmount(rate, snowShare),
    code: quarterValue('weather_code') ?? (hourEnd >= 0 ? (h.weather_code?.[hourEnd] ?? null) : null),
    cloudCover: value('cloud_cover'),
    sunMinutes: hourEnd >= 0 && finite(h.sunshine_duration?.[hourEnd]) ? h.sunshine_duration[hourEnd] / 60 : null,
    isDay: h.is_day?.[nearest] !== 0
  };
}

/**
 * Wetter am Ort zu einem Zeitpunkt, für Stundenleiste und Karte gleich. Rund um jetzt gelten die aktuellen Werte.
 * Ein trockenes Radar macht aus einem Regencode wieder Bewölkung und umgekehrt.
 * @param {number | null} [radarRate] gemessene oder vom Radar vorhergesagte Rate in mm/h
 */
export function weatherAt(weather, ms, radarRate = null, nowMs = Date.now()) {
  const point = forecastAt(weather, ms);
  if (!point) return null;
  const cur = Math.abs(ms - nowMs) < 3 * MINUTE ? currentValues(weather, nowMs) : null;
  const merged = cur ? {
    ...point,
    temp: cur.temperature_2m, wind: cur.wind_speed_10m ?? point.wind, gusts: cur.wind_gusts_10m ?? point.gusts,
    windDeg: cur.wind_direction_10m ?? point.windDeg, code: cur.weather_code ?? point.code,
    rate: cur.precip_rate ?? point.rate, snowShare: snowShareOf(cur.snowfall, cur.precipitation) ?? point.snowShare,
    cloudCover: cur.cloud_cover ?? point.cloudCover, isDay: cur.is_day === null ? point.isDay : cur.is_day !== 0
  } : point;
  const rate = radarRate ?? merged.rate;
  return { ...merged, rate, snowCm: snowAmount(rate, merged.snowShare), ...(radarRate === null ? {} : { fromRadar: true }) };
}

/**
 * Symbol und Text eines Zustands.
 * @param {{ code: number | null, rate?: number | null, snowCm?: number | null, cloudCover?: number | null, sunMinutes?: number | null, isDay?: boolean,
 *   wetPhase?: import('./physics/precipAndComfort.js').PrecipPhase | null }} values wetPhase: Niederschlagsart, falls der Code keine nennt
 * @returns {{ icon: string, label: string, phase: import('./physics/precipAndComfort.js').PrecipPhase, sunMin: number, isWet: boolean }}
 */
export function describeConditions({ code, rate = null, snowCm = null, cloudCover = null, sunMinutes = null, isDay = true, wetPhase = null }) {
  const sunMin = isDay && finite(sunMinutes) ? Math.round(Math.max(0, Math.min(60, sunMinutes))) : 0;
  const wmo = WMO_CODES[code];
  /** @param {import('./physics/precipAndComfort.js').PrecipPhase} [phase] */
  const result = (icon, label, phase = 'dry', sun = sunMin) => ({ icon, label, phase, sunMin: sun, isWet: phase !== 'dry' });

  const byAmounts = phaseFromCode(code, { precipMm: rate, snowCm });
  // Auch im Gewitter schneit es weit oben; ohne Schneemenge sagt das nur die Höhe
  if (code >= 95) return result(wmo?.icon || '⛈️', wmo?.label || 'Gewitter', (snowCm === null && wetPhase) || byAmounts || 'rain', 0);
  if (glazeLevel(code, rate, snowCm) === 2) return result(wmo.icon, wmo.label, 'freezing_rain', 0);

  const isWet = finite(rate) ? rate >= WET_RATE : isPrecipCode(code);
  if (isWet) {
    const phase = byAmounts || wetPhase || phaseFromSnowShare(snowShareOf(snowCm, rate) ?? 0);
    const isSunny = sunMin >= 15;
    if (phase === 'sleet') return result('🌨️', 'Schneeregen', phase);
    if (phase === 'snow') return result(!isSunny && rate >= 1.5 ? '❄️' : '🌨️', isSunny ? 'Sonne und Schnee' : (wmo?.label.includes('chnee') ? wmo.label : 'Schneefall'), phase);
    if (isSunny) return result('🌦️', 'Sonne und Schauer', phase);
    const label = rate >= HEAVY_RATE ? 'Starker Regen' : (rate >= MODERATE_RATE ? 'Regen' : 'Leichter Regen');
    return result(isDay && rate < 0.5 ? '🌦️' : '🌧️', label, phase);
  }

  // Helle Sonne schließt den Nebelcode einer ganzen Stunde aus
  if ((code === 45 || code === 48) && sunMin < 45) return result('🌫️', wmo.label, 'dry', 0);

  const clouds = finite(cloudCover) ? cloudCover : ({ 0: 5, 1: 25, 2: 55 }[code] ?? 90);
  if (!isDay) return clouds <= 30 ? result('🌙', 'Klar') : (clouds <= 75 ? result('🌙☁️', 'Teils bewölkt') : result('☁️', 'Bedeckt'));
  if (sunMin >= 40) return result('☀️', 'Sonnig');
  if (sunMin >= 20) return result('🌤️', 'Überwiegend sonnig');
  if (sunMin >= 8) return result('⛅', 'Teils sonnig');
  if (clouds <= 25) return result('☀️', 'Sonnig');
  if (clouds <= 55) return result('🌤️', 'Heiter');
  return clouds <= 80 ? result('⛅', 'Wolkig') : result('☁️', 'Bedeckt');
}

/** Zustand für jetzt; gemeinsam für Kopfbereich, Kachel „Jetzt“, Bergansicht und Tischuhr. Das Radar am Ort geht dem Modell vor. */
export function describeNow(weather, radarRate = null, nowMs = Date.now()) {
  return describeConditions(weatherAt(weather, nowMs, radarRate, nowMs) || { code: weather.current?.weather_code ?? null });
}

/** "0,8 mm/h", auch für sehr kleine Mengen verständlich. */
export function formatRate(rate, { withUnit = true } = {}) {
  if (!finite(rate)) return '–';
  const unit = withUnit ? ' mm/h' : '';
  if (rate > 0 && rate < 0.1) return `<\u20090,1${unit}`;
  return `${rate.toLocaleString('de-DE', { minimumFractionDigits: rate < 10 ? 1 : 0, maximumFractionDigits: rate < 10 ? 1 : 0 })}${unit}`;
}
