/**
 * BEST WEATHER — Temperatur am Ort, an Messungen angepasst
 *
 * Einzige Stelle, an der eine Messung die Vorhersage verändert, und nur die Temperatur (mit gefühlter Temperatur und Taupunkt).
 * Regen, Schnee, Wind, Wettercode und Warnungen bleiben, wie der Dienst sie liefert. Gerechnet wird in modelBlend.js.
 * Ohne vergleichbare Station, ohne genug Messwerte oder bei einem Ausfall gilt unverändert die Vorhersage des Dienstes.
 */

import { resilientFetch } from '../httpClient.js';
import { RELOAD_AFTER_MS } from './apiBudget.js';
import { FORECAST_TTL_MS } from './forecast.js';
import { regionalModelFor } from './modelComparison.js';
import { BASE_MODEL, BLEND, computeAdjustment } from './modelBlend.js';
import { computeDewPoint } from './physics/precipAndComfort.js';
import { fetchStationHistory } from './stationHistory.js';
import { locationTimeMs } from './timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const PREVIOUS_RUNS_URL = 'https://previous-runs-api.open-meteo.com/v1/forecast';

/**
 * Etwas kürzer als die Vorhersage: Lädt sie neu, kommen auch die Modelle neu. Sonst gehörte die Korrektur bis zu eine Stunde lang zu
 * einem älteren Lauf als die Werte, die sie verändert.
 */
const RUNS_TTL_MS = FORECAST_TTL_MS - 5 * MINUTE;

/**
 * Modelle, mit denen die Regel geprüft ist. Jedes deckt die ganze Welt oder einen Teil ab; wo es nichts liefert, zählt es nicht.
 * AIFS, das KI-Modell des ECMWF, steht statt dessen IFS: Es war an 81 Flughäfen genauer, vor allem ab dem dritten Tag, und beide
 * zusammen brachten nicht mehr. Für Regen und Wind taugt es hier nicht, weil es nur alle sechs Stunden einen Wert und keine Böen hat.
 */
const MODELS = [BASE_MODEL, 'icon_seamless', 'ecmwf_aifs025_single', 'gfs_seamless', 'meteofrance_seamless', 'ukmo_seamless', 'gem_seamless', 'metno_seamless'];
export const MODEL_NAMES = Object.freeze({
  best_match: 'Auswahl von Open-Meteo', icon_seamless: 'ICON (DWD)', ecmwf_aifs025_single: 'AIFS (ECMWF)', gfs_seamless: 'GFS (NOAA)',
  meteofrance_seamless: 'ARPEGE/AROME (Météo-France)', ukmo_seamless: 'UKMO (Met Office)', gem_seamless: 'GEM (Kanada)',
  metno_seamless: 'MET Nordic (Norwegen)', meteoswiss_icon_seamless: 'ICON-CH (MeteoSchweiz)'
});

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => (finite(v) ? Math.round(v * 10) / 10 : v);

/** Dieselben Modelle für alle Orte, dazu das feine Modell des Landes, falls es nicht schon dabei ist. */
export function modelsFor(lat, lon) {
  return [...new Set([...MODELS, regionalModelFor(lat, lon).id])];
}

/** Heutige Läufe aller Modelle für Ort und Station in einem Abruf. */
export function modelRunsUrl(place, station, models) {
  const join = (read) => [place, station].map(read).join(',');
  return `${FORECAST_URL}?latitude=${join((p) => Number(p.lat).toFixed(3))}&longitude=${join((p) => Number(p.lon).toFixed(3))}&elevation=${join((p) => Math.round(p.elevation))}` +
    `&hourly=temperature_2m&models=${models.join(',')}&past_days=1&forecast_days=11&timeformat=unixtime&timezone=GMT`;
}

/** Was die Modelle in den letzten zwei Wochen für die Station vorhergesagt hatten, frisch und am Tag davor. */
export function pastRunsUrl(station, models) {
  return `${PREVIOUS_RUNS_URL}?latitude=${station.lat.toFixed(3)}&longitude=${station.lon.toFixed(3)}&elevation=${Math.round(station.elevation)}` +
    `&hourly=temperature_2m,temperature_2m_previous_day1&models=${models.join(',')}&past_days=${BLEND.days + 1}&forecast_days=1&timeformat=unixtime&timezone=GMT`;
}

const seriesOf = (hourly, key, models) => Object.fromEntries(models.filter((m) => hourly?.[`${key}_${m}`]?.some(finite)).map((m) => [m, hourly[`${key}_${m}`]]));

/**
 * Lädt alles Nötige und berechnet die Anpassung; null, wenn es nichts zu lernen gibt.
 * @param {{ lat: number, lon: number, elevation: number | null }} place
 * @param {any} measurement jüngste Messung aus measurements.js
 */
export async function loadLocalTemperature(place, measurement, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now() } = {}) {
  const station = measurement?.station;
  if (!station || !finite(measurement.temperature) || !finite(place.elevation)) return null;
  const models = modelsFor(place.lat, place.lon);
  const [runs, past, observed] = await Promise.all([
    resilientFetch(modelRunsUrl(place, station, models), { ttlMs: RUNS_TTL_MS, minAgeMs: RELOAD_AFTER_MS, staleTtlMs: 6 * HOUR, optional: true, signal, forceRefresh }),
    resilientFetch(pastRunsUrl(station, models), { ttlMs: 6 * HOUR, optional: true, signal }),
    fetchStationHistory(station.historyId, { signal, nowMs })
  ]);
  const [atPlace, atStation] = Array.isArray(runs) ? runs : [];
  if (!atPlace?.hourly?.time || !atStation?.hourly?.time || !past?.hourly?.time) return null;
  const result = computeAdjustment({
    times: atPlace.hourly.time,
    place: seriesOf(atPlace.hourly, 'temperature_2m', models),
    station: seriesOf(atStation.hourly, 'temperature_2m', models),
    history: { times: past.hourly.time, fresh: seriesOf(past.hourly, 'temperature_2m', models), dayAhead: seriesOf(past.hourly, 'temperature_2m_previous_day1', models) },
    observed,
    latest: { timeS: measurement.timeMs / 1000, temperature: measurement.temperature },
    fit: measurement,
    nowS: Math.floor(nowMs / HOUR) * 3600
  });
  return result && { ...result, stationName: measurement.stationName, network: measurement.network, url: measurement.url, distanceKm: measurement.distanceKm };
}

/** Abweichung zu einem Zeitpunkt, linear zwischen den Stunden; außerhalb der berechneten Zeit 0. */
function deltaAt({ times, deltas }, ms) {
  const position = (ms / 1000 - times[0]) / 3600;
  const i = Math.floor(position);
  if (i < 0 || i >= times.length) return 0;
  return deltas[i] + (position - i) * ((deltas[i + 1] ?? deltas[i]) - deltas[i]);
}

/**
 * Neue Vorhersage mit angepasster Temperatur; das Original bleibt unverändert. Unter `_local` steht, woher die Anpassung kommt,
 * und was der Dienst selbst nannte.
 */
export function applyLocalTemperature(weather, adjustment) {
  if (!adjustment || !weather?.hourly?.time || weather._provider) return weather;
  const offset = weather.utc_offset_seconds;
  const { hourly, daily, current, minutely_15: quarters } = weather;
  const shiftSeries = (times, values, deltas) => values?.map((v, i) => (finite(v) ? round1(v + deltas[i]) : v));
  const deltasFor = (times) => times.map((t) => deltaAt(adjustment, locationTimeMs(t, offset)));

  const deltas = deltasFor(hourly.time);
  const temperature = shiftSeries(hourly.time, hourly.temperature_2m, deltas);
  const apparent = shiftSeries(hourly.time, hourly.apparent_temperature, deltas);
  const dew = hourly.dew_point_2m && temperature.map((t, i) => computeDewPoint(t, hourly.relative_humidity_2m?.[i]));

  /** Tageswert des Dienstes, verschoben wie die Stunde, aus der er stammt, und nie milder als die Stundenwerte */
  const perDay = (key, original, shifted, isBetter) => daily[key]?.map((given, d) => {
    const hours = hourly.time.map((t, i) => (String(t).startsWith(String(daily.time[d]).slice(0, 10)) && finite(original?.[i]) ? i : -1)).filter((i) => i >= 0);
    if (!finite(given) || !hours.length) return given;
    const pick = (series) => hours.reduce((best, i) => (isBetter(series[i], series[best]) ? i : best));
    const moved = round1(given + deltas[pick(original)]);
    const extreme = shifted[pick(shifted)];
    return isBetter(extreme, moved) ? extreme : moved;
  });
  const higher = (a, b) => a > b;
  const lower = (a, b) => a < b;

  const nowDelta = current?.time ? deltaAt(adjustment, locationTimeMs(current.time, offset)) : null;
  const { share, anchor, shares, skill, stationName, network, url, distanceKm } = adjustment;
  return {
    ...weather,
    hourly: { ...hourly, temperature_2m: temperature, ...(apparent ? { apparent_temperature: apparent } : {}), ...(dew ? { dew_point_2m: dew } : {}) },
    daily: daily && {
      ...daily,
      temperature_2m_max: perDay('temperature_2m_max', hourly.temperature_2m, temperature, higher),
      temperature_2m_min: perDay('temperature_2m_min', hourly.temperature_2m, temperature, lower),
      apparent_temperature_max: perDay('apparent_temperature_max', hourly.apparent_temperature, apparent, higher),
      apparent_temperature_min: perDay('apparent_temperature_min', hourly.apparent_temperature, apparent, lower)
    },
    minutely_15: quarters?.temperature_2m ? { ...quarters, temperature_2m: shiftSeries(quarters.time, quarters.temperature_2m, deltasFor(quarters.time)) } : quarters,
    current: current && nowDelta !== null ? {
      ...current,
      temperature_2m: finite(current.temperature_2m) ? round1(current.temperature_2m + nowDelta) : current.temperature_2m,
      apparent_temperature: finite(current.apparent_temperature) ? round1(current.apparent_temperature + nowDelta) : current.apparent_temperature
    } : current,
    _local: { share, anchor, shares, skill, stationName, network, url, distanceKm, serviceTemperature: hourly.temperature_2m }
  };
}
