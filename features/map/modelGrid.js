/**
 * BEST WEATHER — Wettermodell für den Kartenausschnitt (Open-Meteo)
 * Temperatur und Feuchte werden auf Meereshöhe umgerechnet, damit die Karte sie an die Geländehöhe anpassen kann.
 */

import { computeWetBulbTemp } from '../../core/alpinePhysics.js';
import { LAPSE_RATE, WET_BULB_LAPSE_RATE, phaseFromCode, wetBulbForPhase } from '../../core/physics/precipAndComfort.js';
import { phaseDuring, precipAs } from '../../core/physics/snowAtHeight.js';
import { PointGrid, num } from './pointGrid.js';

const HOUR = 60 * 60 * 1000;
/** Je Punkt fallen 1,2 Abfragen an: Das begrenzt den Verbrauch eines Kartenausschnitts auf gut 50. */
const MAX_VIEW_POINTS = 45;
/** Etwa ganz Europa. Weiter heraus reichten diese Punkte nicht mehr für den Ausschnitt. */
export const MIN_MAP_ZOOM = 4;

/** Werte eines Punktes; Mengen, Böen und Wettercode gelten für die Stunde, die zum Zeitstempel endet. */
export function pointValuesAt(point, ms) {
  const { times, hourly } = point;
  const last = times.length - 1;
  if (!times.length || ms < times[0] - HOUR || ms > times[last]) return null;
  const next = times.findIndex((t) => t > ms);
  const after = next < 0 ? last : next;
  const before = Math.max(0, after - 1);
  const share = after === before ? 0 : (ms - times[before]) / (times[after] - times[before]);
  const between = (key) => num(hourly[key][before]) * (1 - share) + num(hourly[key][after]) * share;

  const wind = (i) => {
    const speed = num(hourly.wind_speed_10m[i]);
    const rad = (num(hourly.wind_direction_10m[i]) * Math.PI) / 180;
    return [-speed * Math.sin(rad), -speed * Math.cos(rad)];
  };
  const [u0, v0] = wind(before);
  const [u1, v1] = wind(after);

  const temp = between('temperature_2m');
  const humidity = between('relative_humidity_2m');
  const elevation = num(point.elevation);
  const rate = num(hourly.precipitation[after]);
  const { code, snowCm } = precipAs(phaseDuring(point, after), hourly.weather_code[after], hourly.precipitation[after], hourly.snowfall[after]);
  let wetBulb = NaN;
  if (Number.isFinite(temp) && Number.isFinite(humidity)) {
    const pressure = 1013.25 * Math.pow(Math.max(0.2, 1 - 2.25577e-5 * (Number.isFinite(elevation) ? elevation : 0)), 5.25588);
    wetBulb = computeWetBulbTemp(temp, humidity, pressure);
    // Nennt das Modell die Niederschlagsart, gilt sie an diesem Punkt; das Gelände verschiebt sie nur mit der Höhe
    const phase = rate >= 0.1 ? phaseFromCode(code, { precipMm: rate, snowCm }) : null;
    if (phase) wetBulb = wetBulbForPhase(phase, wetBulb);
  }
  return {
    lat: point.lat, lon: point.lon, elevation, temp, humidity, rate, snowCm: num(snowCm), code: code ?? null,
    clouds: between('cloud_cover'), lowClouds: between('cloud_cover_low'), pressure: between('pressure_msl'),
    u: u0 * (1 - share) + u1 * share, v: v0 * (1 - share) + v1 * share, speed: between('wind_speed_10m'),
    gusts: num(hourly.wind_gusts_10m[after]), cape: between('cape'),
    seaTemp: temp + elevation * LAPSE_RATE, seaWetBulb: wetBulb + elevation * WET_BULB_LAPSE_RATE
  };
}

export const ModelGrid = new PointGrid({
  label: 'Wettermodell',
  endpoint: 'https://api.open-meteo.com/v1/forecast',
  hourly: [
    'temperature_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'weather_code', 'cloud_cover', 'cloud_cover_low',
    'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cape'
  ],
  layers: ['rate', 'temp', 'seaTemp', 'seaWetBulb', 'elevation', 'clouds', 'lowClouds', 'pressure', 'u', 'v', 'speed', 'gusts', 'cape'],
  steps: [0.125, 0.25, 0.5, 1, 2, 4, 8, 16],
  maxPoints: MAX_VIEW_POINTS,
  // Die Modelle rechnen höchstens stündlich neu
  ttlMs: HOUR,
  staleMs: 6 * HOUR,
  valuesAt: pointValuesAt
});
