import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAltitudeProfile } from '../core/physics/altitudeProfile.js';
import { buildCurrentConditions } from '../core/physics/currentConditions.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const time = hoursOf('2026-07-01', 2, 1);
const NOW = at('2026-07-01T14:10');
/** Luftschichten eines Sommertags: 6,5 °C Abnahme je Kilometer */
const layers = Object.fromEntries([[925, 780], [850, 1520], [800, 2030], [700, 3120]].flatMap(([hpa, z]) => [
  [`temperature_${hpa}hPa`, series(time, 18 - 6.5 * (z - 780) / 1000)], [`relative_humidity_${hpa}hPa`, series(time, 70)],
  [`wind_speed_${hpa}hPa`, series(time, z / 100)], [`wind_direction_${hpa}hPa`, series(time, 270)], [`geopotential_height_${hpa}hPa`, series(time, z)]
]));
const mountain = (hourly = {}, rest = {}) => forecast({ days: 2, hourly: { ...layers, temperature_2m: series(time, 6), freezing_level_height: series(time, 3400), snowfall_height: series(time, 3000), ...hourly }, ...rest });
const profile = (hourly) => computeAltitudeProfile({ weatherData: mountain(hourly), peakElevation: 2500, nowMs: NOW });

test('Höhenprofil: oben die Werte des Ortes, darunter die freie Luft', () => {
  const [first] = profile();
  assert.equal(first.time, '2026-07-01T14:00');
  const [peak, ...air] = first.levels;
  assert.deepEqual([peak.z, peak.isPlace, peak.temp], [2500, true, 6]);
  assert.ok(air.length >= 2 && air.every((l, i) => l.z < (i ? air[i - 1].z : 2500)), 'von oben nach unten');
  for (const level of air) assert.ok(Math.abs(level.temp - (18 - 6.5 * (level.z - 780) / 1000)) < 0.4, `${level.z} m: ${level.temp}`);
  assert.equal(peak.freezingDiff, -900);
});

test('Niederschlag, Böen und Schneefallgrenze gelten für die Stunde, in der es niederschlägt', () => {
  const wet = { precipitation: series(time, 0, during([15], 2)), wind_gusts_10m: series(time, 20, during([15], 70)), weather_code: series(time, 1, during([15], 63)), snowfall_height: series(time, 1450) };
  const [dry, rainy] = profile(wet);
  assert.deepEqual([dry.precip, dry.snowLevel, dry.levels[0].gusts, dry.levels[0].phase], [0, null, 20, 'dry']);
  assert.deepEqual([rainy.precip, rainy.snowLevel, rainy.levels[0].gusts, rainy.weatherCode], [2, 1450, 70, 63]);
  assert.deepEqual(rainy.levels.slice(1, 4).map((l) => [l.z, l.phase]), [[2000, 'snow'], [1500, 'sleet'], [1000, 'rain']], 'über der Schneefallgrenze Schnee, um sie herum beides, darunter Regen');
});

test('„Jetzt“ ist die laufende Stunde mit den aktuellen Werten des Ortes', () => {
  const hourly = { precipitation: series(time, 0, during([14], 3)), wind_gusts_10m: series(time, 20, during([14], 40)), freezing_level_height: series(time, 3400, { 15: 3200 }) };
  const current = { time: '2026-07-01T14:30', temperature_2m: 5.4, apparent_temperature: 3.1, wind_speed_10m: 33, wind_gusts_10m: 61, wind_direction_10m: 270 };
  const [now, next] = computeAltitudeProfile({ weatherData: mountain(hourly, { current }), peakElevation: 2500, nowMs: at('2026-07-01T14:40') });
  assert.deepEqual([now.time, now.precip, next.time, next.precip], ['2026-07-01T14:00', 3, '2026-07-01T15:00', 0], 'der Regen von 14 bis 15 Uhr fällt gerade');
  const { temp, feltTemp, wind, gusts, windDirText } = now.levels[0];
  assert.deepEqual([temp, feltTemp, wind, gusts, windDirText], [5.4, 3.1, 33, 61, 'W']);
  assert.equal(now.freezingLevel, 3200, 'die Luft darunter: nächstliegende volle Stunde');
});

test('ohne Höhe oder ohne Luftschichten gibt es keine erfundenen Stufen', () => {
  assert.equal(computeAltitudeProfile({ weatherData: mountain(), peakElevation: null, nowMs: NOW }), null);
  const bare = computeAltitudeProfile({ weatherData: forecast({ days: 2 }), peakElevation: 2500, nowMs: NOW });
  assert.equal(bare[0].levels.length, 1);
  assert.deepEqual([bare[0].freezingLevel, bare[0].levels[0].freeAirWind, bare[0].levels[0].freezingDiff], [null, null, null]);
});

test('aktuelle Lage: Werte des Dienstes unverändert, fehlende aus der laufenden Stunde', () => {
  const current = { time: '2026-07-01T14:00', temperature_2m: 6.4, precipitation: 0.5, precip_rate: 2, snowfall: 0, weather_code: 63, is_day: 1 };
  const hourly = { wind_gusts_10m: series(time, 20, during([14], 55)), wind_speed_10m: series(time, 8, { 14: 31 }), snowfall_height: series(time, 3000, { 15: 2800 }) };
  const { conditions, atmosphere } = buildCurrentConditions({ weatherData: mountain(hourly, { current }), elevation: 2500, isMountain: true, nowMs: NOW });
  assert.equal(conditions.temperature, 6.4);
  assert.deepEqual([conditions.windGustsKmH, conditions.windSpeedKmH], [55, 31], 'Böen der laufenden Stunde, Wind der nächsten vollen');
  assert.ok(conditions.freeAirWindKmH > 20 && conditions.freeAirWindKmH < 30);
  assert.deepEqual([atmosphere.freezingLevelMeters, atmosphere.snowLevelMeters], [3400, 2900], 'Schneefallgrenze für die ganze laufende Stunde');
});

test('aktuelle Lage im Tal: kein Höhenwind, Fehlendes bleibt leer', () => {
  const weather = forecast({ days: 2, hourly: { wind_speed_10m: series(time, null), snowfall_height: series(time, 900) } });
  const { conditions, atmosphere } = buildCurrentConditions({ weatherData: weather, elevation: 674, isMountain: false, nowMs: NOW });
  assert.deepEqual([conditions.freeAirWindKmH, conditions.windSpeedKmH, atmosphere.inversion], [null, null, null]);
  const expired = buildCurrentConditions({ weatherData: weather, elevation: 674, isMountain: false, nowMs: at('2026-07-09T12:00') });
  assert.deepEqual([expired.conditions.temperature, expired.atmosphere.snowLevelMeters], [null, null], 'eine abgelaufene Vorhersage sagt nichts über jetzt');
});
