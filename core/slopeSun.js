/**
 * BEST WEATHER — Sonne auf einem Hang
 *
 * Der Wetterdienst liefert direkte und diffuse Strahlung. Daraus folgt die Einstrahlung für jede Neigung und Richtung;
 * das Ergebnis weicht im Mittel höchstens etwa 3 W/m² von den Hangwerten ab, die Open-Meteo selbst berechnet
 * (24 Hänge an sechs Orten, Dezember 2026). Der Schatten umliegender Berge ist nicht enthalten.
 */

import { finite } from './metrics.js';
import { getSolarPosition } from './solarEngine.js';
import { locationTimeMs } from './timeUtils.js';

const RAD = Math.PI / 180;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Anteil des Lichts, den der Boden zurückwirft (wie bei Open-Meteo; Schnee wirft mehr zurück). */
const ALBEDO = 0.2;
const SAMPLES_PER_HOUR = 12;

/** Richtung zur Sonne als Vektor nach Osten, Norden und oben. */
function sunVector(ms, lat, lon) {
  const { subSolarLat, subSolarLon } = getSolarPosition(ms, lat, lon);
  const d = subSolarLat * RAD;
  const h = (lon - subSolarLon) * RAD;
  const p = lat * RAD;
  return {
    east: -Math.cos(d) * Math.sin(h),
    north: Math.cos(p) * Math.sin(d) - Math.sin(p) * Math.cos(d) * Math.cos(h),
    up: Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(h)
  };
}

/** Anteil der direkten Strahlung, der den Hang trifft; 0, wenn die Sonne hinter ihm oder unter dem Horizont steht. */
function sunOnSlope(sun, { tilt, facing }) {
  if (sun.up <= 0) return 0;
  const b = tilt * RAD;
  const g = facing * RAD;
  return Math.max(0, Math.sin(b) * (Math.sin(g) * sun.east + Math.cos(g) * sun.north) + Math.cos(b) * sun.up);
}

/**
 * Mittlere Einstrahlung auf den Hang in der Stunde, die bei `hourly.time[index]` endet, in W/m².
 * @param {any} forecast
 * @param {{ lat: number, lon: number }} place
 * @param {{ tilt: number, facing: number }} slope Neigung in Grad, Richtung nach Kompass
 * @param {number} index
 */
export function slopeIrradiance(forecast, { lat, lon }, slope, index) {
  const h = forecast.hourly;
  const [direct, diffuse, global] = [h.direct_normal_irradiance?.[index], h.diffuse_radiation?.[index], h.shortwave_radiation?.[index]];
  if (!finite(direct) || !finite(diffuse) || !finite(global)) return null;
  const end = locationTimeMs(h.time[index], forecast.utc_offset_seconds);
  let share = 0;
  let sunny = 0;
  for (let i = 0; i < SAMPLES_PER_HOUR; i++) {
    const sun = sunVector(end - HOUR + ((i + 0.5) * HOUR) / SAMPLES_PER_HOUR, lat, lon);
    if (sun.up <= 0) continue;
    share += sunOnSlope(sun, slope);
    sunny++;
  }
  const sky = (1 + Math.cos(slope.tilt * RAD)) / 2;
  return Math.round((sunny ? (direct * share) / sunny : 0) + diffuse * sky + ALBEDO * global * (1 - sky));
}

/**
 * Zeiten eines Tages, in denen die Sonne bei freiem Himmel auf den Hang scheinen kann; ein Nordhang hat im Sommer zwei.
 * @param {number} dayStartMs Mitternacht am Ort
 * @returns {Array<{ startMs: number, endMs: number }>}
 */
export function sunnySpans(dayStartMs, { lat, lon }, slope) {
  const spans = [];
  let start = 0;
  for (let ms = dayStartMs; ms <= dayStartMs + 24 * HOUR; ms += 5 * MINUTE) {
    // Unter etwa drei Grad streift das Licht den Hang nur
    const isSunny = ms < dayStartMs + 24 * HOUR && sunOnSlope(sunVector(ms, lat, lon), slope) > 0.05;
    if (isSunny && !start) start = ms;
    else if (!isSunny && start) {
      if (ms - start >= 20 * MINUTE) spans.push({ startMs: start, endMs: ms });
      start = 0;
    }
  }
  return spans;
}
