/**
 * BEST WEATHER — Aktuelle Lage am Ort
 *
 * Gibt die Werte des Wettermodells weiter. Open-Meteo rechnet sie bereits auf die Höhe des Ortes um; eigene Zuschläge
 * machten Bergwerte im Vergleich mit Stationen dreimal ungenauer.
 */

import { findInversion, heightDuring, interpolateLayer, pressureLayers } from '../alpinePhysics.js';
import { currentValues } from '../conditions.js';
import { closestTimeIndex, runningTimeIndex } from '../timeUtils.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {{ weatherData: any, elevation: number | null, isMountain: boolean, nowMs?: number }} input
 */
export function buildCurrentConditions({ weatherData, elevation, isMountain, nowMs = Date.now() }) {
  const h = weatherData?.hourly || {};
  const offset = weatherData?.utc_offset_seconds;
  const idx = closestTimeIndex(h.time, offset, nowMs);
  const running = runningTimeIndex(h.time, offset, nowMs);
  const cur = currentValues(weatherData, nowMs) || {};
  // Nennt der Dienst einen aktuellen Wert nicht, gilt der Vorhersagewert dieser Stunde
  const forecast = currentValues({ ...weatherData, current: null }, nowMs) || {};
  const pick = (key) => [cur[key], forecast[key]].find(finite) ?? null;
  const round = (v) => (v === null ? null : Math.round(v));

  return {
    atmosphere: {
      snowLevelMeters: running < 0 ? null : heightDuring(h, 'snowfall_height', running + 1),
      freezingLevelMeters: finite(h.freezing_level_height?.[idx]) ? h.freezing_level_height[idx] : null,
      inversion: isMountain ? findInversion(h, idx) : null
    },
    conditions: {
      temperature: pick('temperature_2m'),
      feltTemp: pick('apparent_temperature'),
      windSpeedKmH: round(pick('wind_speed_10m')),
      windGustsKmH: round(pick('wind_gusts_10m')),
      windDirectionDeg: pick('wind_direction_10m'),
      freeAirWindKmH: isMountain && finite(elevation) ? round(interpolateLayer(pressureLayers(h, idx), elevation)?.wind ?? null) : null
    }
  };
}
