/**
 * BEST WEATHER — Höhenprofil: Wetter am Gipfel und in der freien Luft darunter
 *
 * Die Gipfelzeile sind die Vorhersagewerte des Ortes. Die Stufen darunter kommen aus den
 * Druckflächen des Modells, ohne Zuschläge für Tal, Hang, Föhn oder Hangwind.
 */

import { altitudeSteps, findInversion, heightDuring, interpolateLayer, pressureLayers } from '../alpinePhysics.js';
import { currentValues, hourAt } from '../conditions.js';
import { describeDirection, finite } from '../metrics.js';
import { closestTimeIndex, runningTimeIndex } from '../timeUtils.js';
import { phaseFromCode } from './precipAndComfort.js';
import { phaseDuring, wetPhase } from './snowAtHeight.js';

const at = (h, key, i) => (finite(h[key]?.[i]) ? h[key][i] : null);
const round = (v, factor = 1) => (finite(v) ? Math.round(v * factor) / factor : null);

/**
 * Bis zu 25 Stunden ab jetzt; je Stunde die Stufen von oben nach unten. Die erste ist die laufende Stunde: am Ort mit den
 * aktuellen Werten, in der Luft darunter mit denen der nächstliegenden vollen Stunde. Niederschlag und Schneefallgrenze
 * gelten für die ganze Stunde, damit Gipfel, Stufen und Grenze zueinander passen.
 */
export function computeAltitudeProfile({ weatherData, peakElevation, nowMs = Date.now() }) {
  const h = weatherData?.hourly;
  if (!Array.isArray(h?.time) || !finite(peakElevation)) return null;

  const peakZ = Math.round(peakElevation);
  const steps = altitudeSteps(peakZ);
  const offset = weatherData.utc_offset_seconds;
  const running = Math.max(0, runningTimeIndex(h.time, offset, nowMs));
  const current = currentValues(weatherData, nowMs);
  const profiles = [];

  for (let hour = running; hour < Math.min(running + 25, h.time.length); hour++) {
    const isNow = hour === running;
    const i = isNow ? closestTimeIndex(h.time, offset, nowMs) : hour;
    const own = (key) => (isNow && finite(current?.[key]) ? current[key] : at(h, key, i));
    const freezingLevelMeters = at(h, 'freezing_level_height', i);
    const snowLevelMeters = heightDuring(h, 'snowfall_height', hour + 1);
    const layers = pressureLayers(h, i);
    const { rate: precip, code, gusts, snowCm } = hourAt(h, hour);
    const isWet = precip !== null && precip >= 0.1;
    const peakAir = interpolateLayer(layers, peakZ);

    const describe = (level) => ({
      ...level,
      temp: round(level.temp, 10),
      wind: round(level.wind),
      windDir: round(level.windDir),
      windDirText: describeDirection(level.windDir)?.code ?? null,
      freezingDiff: freezingLevelMeters === null ? null : Math.round(level.z - freezingLevelMeters)
    });

    const levels = [describe({
      z: peakZ,
      isPlace: true,
      temp: own('temperature_2m'),
      feltTemp: own('apparent_temperature'),
      wind: own('wind_speed_10m'),
      gusts: round(isNow && finite(current?.wind_gusts_10m) ? current.wind_gusts_10m : gusts),
      windDir: own('wind_direction_10m'),
      freeAirWind: round(peakAir?.wind),
      pressureHpa: round(own('surface_pressure')) ?? peakAir?.pressure ?? null,
      phase: isWet ? (phaseFromCode(code, { precipMm: precip, snowCm }) ?? phaseDuring(weatherData, hour + 1)) : 'dry'
    })];

    for (const z of steps) {
      const air = interpolateLayer(layers, z);
      if (!air) continue;
      levels.push(describe({
        z, isPlace: false, temp: air.temp, feltTemp: null, wind: air.wind, gusts: null,
        windDir: air.dir, freeAirWind: null, pressureHpa: air.pressure,
        phase: isWet ? wetPhase({ elevation: z, snowLine: snowLevelMeters, freezingLevel: freezingLevelMeters, tempC: air.temp }) : 'dry'
      }));
    }

    const inversion = findInversion(h, i);
    profiles.push({
      offset: hour - running,
      rawIndex: hour,
      time: h.time[hour],
      weatherCode: code,
      isDay: h.is_day?.[i] === 0 ? false : (h.is_day?.[i] === 1 ? true : null),
      precip,
      freezingLevel: freezingLevelMeters,
      snowLevel: isWet ? snowLevelMeters : null,
      inversionActive: Boolean(inversion),
      levels
    });
  }
  return profiles;
}
