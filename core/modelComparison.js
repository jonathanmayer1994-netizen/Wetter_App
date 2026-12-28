/**
 * BEST WEATHER — Vergleich dreier Wettermodelle
 *
 * Zeigt, wie weit unabhängige Modelle auseinanderliegen und damit, wie sicher eine Vorhersage ist.
 * Der Vergleich verändert die Vorhersage nicht; gewichtet werden Modelle nur in localTemperature.js.
 */

import { resilientFetch } from '../httpClient.js';
import { isInSwitzerland } from './measurements.js';
import { closestTimeIndex } from './timeUtils.js';

const HOUR = 60 * 60 * 1000;
const GLOBAL_MODELS = [
  { id: 'ecmwf_ifs', name: 'ECMWF IFS', origin: 'Europäisches Wetterzentrum', resolution: '9 km' },
  { id: 'gfs_seamless', name: 'GFS', origin: 'NOAA, USA', resolution: '13 km' }
];

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => Math.round(v * 10) / 10;

/** Hochauflösendes Modell des Wetterdienstes, in dessen Gebiet der Ort liegt. */
export function regionalModelFor(lat, lon) {
  if (isInSwitzerland(lat, lon)) return { id: 'meteoswiss_icon_seamless', name: 'ICON-CH', origin: 'MeteoSchweiz', resolution: '1 bis 2 km' };
  if (lat >= 42 && lat <= 51.2 && lon >= -5.2 && lon <= 7) return { id: 'meteofrance_seamless', name: 'AROME / ARPEGE', origin: 'Météo-France', resolution: '1 bis 11 km' };
  if (lat >= 49.8 && lat <= 61 && lon >= -11 && lon <= 1.9) return { id: 'ukmo_seamless', name: 'UKV / UKMO', origin: 'Met Office', resolution: '2 bis 10 km' };
  return { id: 'icon_seamless', name: 'ICON', origin: 'Deutscher Wetterdienst', resolution: '2 bis 11 km' };
}

/** Bringt die Antwort in Reihen je Modell ab der aktuellen Stunde; Eintrag i beschreibt die Stunde ab times[i]. */
export function parseModelComparison(data, models, nowMs = Date.now()) {
  const h = data?.hourly;
  if (!Array.isArray(h?.time)) return null;
  const start = closestTimeIndex(h.time, data.utc_offset_seconds, nowMs);
  const times = h.time.slice(start);
  const series = (key, id, shift = 0) => times.map((_, i) => {
    const value = h[`${key}_${id}`]?.[start + i + shift];
    return finite(value) ? value : null;
  });
  const parsed = models.map((model) => ({
    ...model,
    temp: series('temperature_2m', model.id),
    // Die Menge der Stunde, die bei times[i] beginnt, steht bei Open-Meteo an ihrem Ende
    precip: series('precipitation', model.id, 1),
    wind: series('wind_speed_10m', model.id)
  })).filter((m) => m.temp.some((v) => v !== null));
  if (parsed.length < 2) return null;

  const day = parsed.map((m) => {
    const slice = (values) => values.slice(0, 24).filter(finite);
    return {
      id: m.id,
      temp: m.temp[0],
      precip24h: slice(m.precip).length ? round1(slice(m.precip).reduce((a, b) => a + b, 0)) : null,
      wind24h: slice(m.wind).length ? Math.round(Math.max(...slice(m.wind))) : null
    };
  });
  const range = (values) => {
    const known = values.filter(finite);
    return known.length >= 2 ? { min: Math.min(...known), max: Math.max(...known) } : null;
  };
  const tempGaps = Array.from({ length: 24 }, (_, i) => range(parsed.map((m) => m.temp[i]))).filter(Boolean).map((r) => r.max - r.min);
  const spread = {
    temp: tempGaps.length ? round1(tempGaps.reduce((a, b) => a + b, 0) / tempGaps.length) : null,
    precip: range(day.map((d) => d.precip24h)),
    wind: range(day.map((d) => d.wind24h))
  };
  return {
    parsedAtMs: nowMs, utcOffsetSeconds: data.utc_offset_seconds, times, models: parsed, day, spread,
    agreement: rateAgreement(spread.temp, spread.precip)
  };
}

/** Übereinstimmung aus mittlerem Temperaturabstand (°C) und Spanne der Regenmenge (mm). */
export function rateAgreement(tempGap, precipRange) {
  const rainGap = precipRange ? precipRange.max - precipRange.min : 0;
  if (!finite(tempGap)) return null;
  if (tempGap > 3 || rainGap > 8) return { level: 'low', label: 'Modelle weichen deutlich ab' };
  if (tempGap > 1.5 || rainGap > 3) return { level: 'medium', label: 'Modelle weichen etwas ab' };
  return { level: 'high', label: 'Modelle sind sich einig' };
}

/** Übereinstimmung an einem Kalendertag des Ortes, sofern mindestens zwei Modelle ihn abdecken. */
export function agreementForDay(comparison, dateKey) {
  if (!comparison) return null;
  const idx = comparison.times.map((t, i) => (String(t).slice(0, 10) === dateKey ? i : -1)).filter((i) => i >= 0);
  const gaps = [];
  for (const i of idx) {
    const temps = comparison.models.map((m) => m.temp[i]).filter(finite);
    if (temps.length >= 2) gaps.push(Math.max(...temps) - Math.min(...temps));
  }
  if (gaps.length < 2) return null;
  const sums = comparison.models
    .filter((m) => idx.filter((i) => finite(m.precip[i])).length >= idx.length * 0.8)
    .map((m) => idx.reduce((sum, i) => sum + (m.precip[i] || 0), 0));
  const tempGap = round1(gaps.reduce((a, b) => a + b, 0) / gaps.length);
  const rating = rateAgreement(tempGap, sums.length >= 2 ? { min: Math.min(...sums), max: Math.max(...sums) } : null);
  return rating && { ...rating, tempGap };
}

export async function fetchModelComparison({ lat, lon, elevation }, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now() } = {}) {
  const models = [regionalModelFor(lat, lon), ...GLOBAL_MODELS];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${Number(lat).toFixed(3)}&longitude=${Number(lon).toFixed(3)}` +
    `${finite(elevation) ? `&elevation=${Math.round(elevation)}` : ''}&hourly=temperature_2m,precipitation,wind_speed_10m&models=${models.map((m) => m.id).join(',')}&forecast_days=10&timezone=auto`;
  const data = await resilientFetch(url, { ttlMs: 3 * HOUR, signal, forceRefresh, optional: true });
  return parseModelComparison(data, models, nowMs);
}
