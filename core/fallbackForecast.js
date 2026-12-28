/**
 * BEST WEATHER — Ersatzvorhersage des Deutschen Wetterdienstes
 *
 * Springt ein, wenn Open-Meteo nicht antwortet: MOSMIX-Stationsvorhersage über Bright Sky, im selben
 * Format wie Open-Meteo. Gewählt wird die Station, die nach Entfernung und Höhe am besten passt.
 * Was MOSMIX nicht liefert (UV, Schneehöhe, Nullgradgrenze …), bleibt leer.
 */

import { resilientFetch } from '../httpClient.js';
import { RELOAD_AFTER_MS } from './apiBudget.js';
import { currentValues } from './conditions.js';
import { summarizeDays } from './dayData.js';
import { calculateHaversineDistanceKm } from './domUtils.js';
import { prettyStationName } from './measurements.js';
import { computeApparentTemp, computeDewPoint, phaseFromCode, SNOW_CM_PER_MM, SNOW_SHARE } from './physics/precipAndComfort.js';
import { snowInsteadOfRain } from './physics/snowAtHeight.js';
import { getSunTimes } from './solarEngine.js';
import { addCalendarDays, toLocationDateKey } from './timeUtils.js';

const HOUR = 60 * 60 * 1000;
const MAX_DISTANCE_M = 40000;
const FORECAST_DAYS = 10;
/** Kürzere Datenlücken werden zwischen den Nachbarstunden überbrückt, längere bleiben leer. */
const MAX_GAP_HOURS = 4;
/** Mittlere Temperaturabnahme in °C je 100 m. */
const LAPSE_PER_100M = 0.65;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => (finite(v) ? Math.round(v * 10) / 10 : null);
const saturation = (t) => Math.exp((17.62 * t) / (243.12 + t));

/** Mitteleuropa hat eine Zeitzone; sonst gilt die des Geräts. */
export function guessTimeZone(lat, lon) {
  if (lat >= 43 && lat <= 58 && lon >= 3 && lon <= 19) return 'Europe/Berlin';
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
  } catch (_) {
    return 'Europe/Berlin';
  }
}

/** Zeitverschiebung einer Zeitzone zu einem Zeitpunkt in Sekunden. */
export function utcOffsetOf(timeZone, ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((wall - Math.floor(ms / 60000) * 60000) / 1000);
}

/** Beste MOSMIX-Station: 100 m Höhenunterschied zählen wie 5 km Entfernung. */
export function pickForecastStation(sources, place, nowMs) {
  const cost = (s) => calculateHaversineDistanceKm(place.lat, place.lon, s.lat, s.lon) + Math.abs(s.height - place.elevation) / 20;
  const usable = (sources || []).filter((s) => finite(s?.height) && Date.parse(s.last_record) > nowMs + 5 * 24 * HOUR && s.observation_type === 'forecast');
  const station = usable.sort((a, b) => cost(a) - cost(b))[0];
  if (!station) return null;
  // Die schon vergangenen Stunden des Tages kommen von einer messenden Station, möglichst derselben
  const observing = sources.filter((s) => s.observation_type === 'current' && finite(s.height));
  const observed = observing.find((s) => s.station_name === station.station_name)
    || observing.filter((s) => cost(s) <= 30).sort((a, b) => cost(a) - cost(b))[0];
  const used = [observed, station].filter(Boolean);
  return { ...station, sourceIds: used.map((s) => s.id), heights: Object.fromEntries(used.map((s) => [s.id, s.height])) };
}

/** Wettercode aus Zustand und Mengen; unter 0 °C ist "sleet" gefrierender Regen. */
export function codeFromDwd({ condition, icon, precip, cloud, temp }) {
  const heavy = (light, medium, strong) => (precip >= 4 ? strong : (precip >= 1 ? medium : light));
  switch (condition) {
    case 'thunderstorm': return 95;
    case 'hail': return 96;
    case 'fog': return 45;
    case 'sleet': return temp < 0 ? heavy(66, 67, 67) : heavy(68, 69, 69);
    case 'snow': if (precip >= 0.1) return heavy(71, 73, 75); break;
    default: if (precip >= 0.1) return heavy(61, 63, 65);
  }
  if (icon === 'fog') return 45;
  if (!finite(cloud)) return null;
  return cloud >= 80 ? 3 : (cloud >= 45 ? 2 : (cloud >= 15 ? 1 : 0));
}

function toPoint(row, station, place) {
  const tMs = Date.parse(row.timestamp);
  if (!Number.isFinite(tMs) || !finite(row.temperature)) return null;
  const height = station.heights?.[row.source_id] ?? station.height;
  const temp = row.temperature - ((place.elevation - height) / 100) * LAPSE_PER_100M;
  const rh = finite(row.relative_humidity) ? row.relative_humidity
    : (finite(row.dew_point) ? Math.min(100, Math.round(100 * saturation(row.dew_point) / saturation(row.temperature))) : null);
  const num = (v) => (finite(v) ? v : null);
  const precip = finite(row.precipitation) ? Math.max(0, row.precipitation) : null;
  return {
    tMs, temp, rh, precip,
    pop: num(row.precipitation_probability),
    cloud: num(row.cloud_cover),
    wind: num(row.wind_speed),
    dir: num(row.wind_direction),
    gust: num(row.wind_gust_speed),
    pressure: num(row.pressure_msl),
    visibility: num(row.visibility),
    sunSec: finite(row.sunshine) ? Math.max(0, Math.min(3600, row.sunshine * 60)) : null,
    condition: row.condition,
    icon: row.icon
  };
}

function sampler(points) {
  return (ms) => {
    const after = points.findIndex((p) => p.tMs >= ms);
    if (after < 0) return null;
    if (points[after].tMs === ms) return points[after];
    if (after === 0) return null;
    const a = points[after - 1];
    const b = points[after];
    if (b.tMs - a.tMs > MAX_GAP_HOURS * HOUR) return null;
    const f = (ms - a.tMs) / (b.tMs - a.tMs);
    const near = f < 0.5 ? a : b;
    const mix = (key) => (finite(a[key]) && finite(b[key]) ? a[key] + f * (b[key] - a[key]) : null);
    return {
      ...near, tMs: ms, temp: mix('temp'), rh: mix('rh'), precip: mix('precip'), pop: mix('pop'), cloud: mix('cloud'),
      wind: mix('wind'), gust: mix('gust'), pressure: mix('pressure'), visibility: mix('visibility')
    };
  };
}

const HOURLY_KEYS = [
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature', 'precipitation_probability', 'precipitation', 'snowfall',
  'weather_code', 'pressure_msl', 'surface_pressure', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'cloud_cover',
  'freezing_level_height', 'snowfall_height', 'sunshine_duration'
];

/** Stundenwerte eines Stationspunkts; was fehlt, bleibt null. */
function toHour(p) {
  if (!p) return {};
  const code = codeFromDwd({ condition: p.condition, icon: p.icon, precip: p.precip ?? 0, cloud: p.cloud, temp: p.temp });
  return {
    temperature_2m: round1(p.temp),
    relative_humidity_2m: p.rh === null ? null : Math.round(p.rh),
    dew_point_2m: p.rh === null ? null : computeDewPoint(p.temp, p.rh),
    apparent_temperature: p.rh !== null && p.wind !== null ? computeApparentTemp(p.temp, p.rh, p.wind) : null,
    precipitation_probability: p.pop === null ? null : Math.round(p.pop),
    precipitation: round1(p.precip),
    snowfall: p.precip === null ? null : Math.round(p.precip * (SNOW_SHARE[phaseFromCode(code)] ?? 0) * SNOW_CM_PER_MM * 100) / 100,
    weather_code: code,
    pressure_msl: round1(p.pressure),
    visibility: p.visibility === null ? null : Math.round(p.visibility),
    wind_speed_10m: round1(p.wind),
    wind_direction_10m: p.dir,
    wind_gusts_10m: round1(p.gust),
    cloud_cover: p.cloud === null ? null : Math.round(p.cloud),
    sunshine_duration: p.sunSec
  };
}

/** Baut aus den Stationszeilen eine Vorhersage im Open-Meteo-Format. */
export function buildForecastFromMosmix(rows, station, place, { nowMs = Date.now(), timeZone = guessTimeZone(place.lat, place.lon) } = {}) {
  const heightGap = Math.round(place.elevation - station.height);
  return buildForecastFromRows(rows, station, place, {
    nowMs, timeZone,
    provider: {
      id: 'dwd',
      name: 'Deutscher Wetterdienst',
      url: 'https://www.dwd.de/',
      detail: `Station ${prettyStationName(station.station_name)} (${Math.round(station.height).toLocaleString('de-DE')} m)`,
      calculated: ['Gefühlte Temperatur', ...(Math.abs(heightGap) >= 50 ? [`Umrechnung der Temperatur um ${Math.abs(heightGap).toLocaleString('de-DE')} m Höhe`] : [])]
    }
  });
}

/** Gemeinsam für alle Ersatzdienste: Stundenzeilen mit den Feldnamen von Bright Sky, Mengen am Ende der Stunde gestempelt. */
export function buildForecastFromRows(rows, station, place, { nowMs, timeZone, provider }) {
  const points = (rows || []).map((row) => toPoint(row, station, place)).filter(Boolean).sort((a, b) => a.tMs - b.tMs);
  if (points.length < 24) return null;
  const sampleAt = sampler(points);
  const offset = utcOffsetOf(timeZone, nowMs);
  const today = toLocationDateKey(nowMs, offset);

  /** @type {Record<string, any[]>} */
  const hourly = { time: [], is_day: [], ...Object.fromEntries(HOURLY_KEYS.map((key) => [key, []])) };
  const addHour = (time, isDay, point) => {
    hourly.time.push(time);
    hourly.is_day.push(isDay ? 1 : 0);
    const hour = toHour(point);
    HOURLY_KEYS.forEach((key) => hourly[key].push(hour[key] ?? null));
  };
  const days = { time: [], sunrise: [], sunset: [] };

  for (let d = 0; d <= FORECAST_DAYS; d++) {
    const dateKey = addCalendarDays(today, d);
    const startMs = Date.parse(`${dateKey}T00:00:00Z`) - offset * 1000;
    const hours = Array.from({ length: 24 }, (_, h) => sampleAt(startMs + h * HOUR));
    // Ein Tag ohne Vorhersage wird weggelassen statt aufgefüllt; heute dürfen vergangene Stunden fehlen
    if (d === FORECAST_DAYS || (d > 0 && hours.filter(Boolean).length < 18)) {
      // Mengen und Böen des letzten Abends stehen im Eintrag um 24 Uhr
      addHour(`${dateKey}T00:00`, false, hours[0]);
      break;
    }
    const sun = getSunTimes(dateKey, place.lat, place.lon, offset);
    hours.forEach((point, h) => {
      const time = `${dateKey}T${String(h).padStart(2, '0')}:00`;
      addHour(time, sun.sunriseIso ? time >= sun.sunriseIso && time < sun.sunsetIso : sun.daylightSec > 0, point);
    });
    days.time.push(dateKey);
    days.sunrise.push(sun.sunriseIso);
    days.sunset.push(sun.sunsetIso);
  }

  // Die Station liegt oft tiefer als der Ort: Was dort als Regen fällt, ist oben Schnee
  snowInsteadOfRain({ elevation: place.elevation, hourly });
  const current = currentValues({ utc_offset_seconds: offset, hourly }, nowMs);
  if (!current) return null;

  return {
    latitude: place.lat,
    longitude: place.lon,
    elevation: Math.round(place.elevation),
    timezone: timeZone,
    utc_offset_seconds: offset,
    current,
    hourly,
    daily: summarizeDays(days, hourly),
    _provider: provider
  };
}

/** Lädt die Ersatzvorhersage; null, wenn keine passende Station in der Nähe ist. */
export async function fetchFallbackForecast(place, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now() } = {}) {
  const la = place.lat.toFixed(3);
  const lo = place.lon.toFixed(3);
  const { sources } = await resilientFetch(`https://api.brightsky.dev/sources?lat=${la}&lon=${lo}&max_dist=${MAX_DISTANCE_M}`, {
    ttlMs: 12 * HOUR,
    signal,
    cacheKey: `bw_mosmix_sources_${la}_${lo}`,
    transformResponse: (json) => ({
      sources: (json?.sources || []).filter((s) => ['forecast', 'current'].includes(s.observation_type) && Date.parse(s.last_record) > nowMs - 6 * HOUR)
        .map(({ id, observation_type, lat, lon, height, station_name, last_record }) => ({ id, observation_type, lat, lon, height, station_name, last_record }))
    })
  });
  const station = pickForecastStation(sources, place, nowMs);
  if (!station) return null;
  const timeZone = guessTimeZone(place.lat, place.lon);
  const today = toLocationDateKey(nowMs, utcOffsetOf(timeZone, nowMs));
  // Ein Tag früher beginnen: Die Schnittstelle rechnet in UTC, der Kalendertag des Ortes kann früher anfangen
  const data = await resilientFetch(
    `https://api.brightsky.dev/weather?source_id=${station.sourceIds.join(',')}&date=${addCalendarDays(today, -1)}&last_date=${addCalendarDays(today, FORECAST_DAYS)}`,
    { ttlMs: 60 * 60 * 1000, minAgeMs: RELOAD_AFTER_MS, signal, forceRefresh, onMeta: (m) => { station.fetchedAt = m.fetchedAt; } }
  );
  const forecast = buildForecastFromMosmix(data?.weather, station, place, { nowMs, timeZone });
  if (forecast) forecast._fetchedAt = station.fetchedAt;
  return forecast;
}
