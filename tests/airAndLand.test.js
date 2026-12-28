import test from 'node:test';
import assert from 'node:assert/strict';
import { airQualityAt, buildAirQualityUrl, describeAirQuality, parseAirQuality } from '../core/airQuality.js';
import { buildLandUrl, describeLand, findCalmWindows, findDryWindows } from '../core/landData.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const DAY = '2026-07-01';
const clockOf = (ms) => new Date(ms + 7200000).toISOString().slice(5, 16);

test('Luftqualität: Stufen der Europäischen Umweltagentur', () => {
  assert.deepEqual([0, 20, 21, 60, 80, 100, 101].map((v) => describeAirQuality(v).label), ['Gut', 'Gut', 'Ordentlich', 'Mäßig', 'Schlecht', 'Sehr schlecht', 'Äußerst schlecht']);
  assert.equal(describeAirQuality(null), null);
  assert.equal(describeAirQuality(-1), null);
});

test('Luftwerte gelten für die nächstliegende Stunde; ist sie zu weit weg, gibt es keine', () => {
  const time = hoursOf(DAY, 2);
  const data = { utc_offset_seconds: 7200, hourly: { time, european_aqi: series(time, (i) => i), pm2_5: series(time, 7), ozone: series(time, null) } };
  const air = parseAirQuality(data, { nowMs: at(`${DAY}T14:20`) });
  assert.deepEqual([air.aqi.index, air.pollutants.pm25, air.pollutants.ozone], [14, 7, null]);
  assert.equal(airQualityAt(air, { nowMs: at(`${DAY}T20:40`) }).aqi.index, 21, 'dieselbe Antwort, später betrachtet');
  assert.equal(parseAirQuality(data, { nowMs: at('2026-07-05T12:00') }), null);
  assert.equal(parseAirQuality({ hourly: { time: [] } }), null);
  assert.equal(airQualityAt(null), null);
  assert.match(buildAirQualityUrl(47.7265, 10.3139), /latitude=47\.73&longitude=10\.31&hourly=european_aqi.*birch_pollen/);
});

/** Bodenwerte ab dem 24. Juni; der 1. Juli ist Tag 7 */
function land(hourly = {}) {
  const time = hoursOf('2026-06-24', 15);
  return {
    utc_offset_seconds: 7200, fetchedAtMs: at(`${DAY}T10:00`),
    hourly: {
      time, precipitation: series(time, 0), et0_fao_evapotranspiration: series(time, 0.1), soil_temperature_0cm: series(time, 15), soil_temperature_6cm: series(time, 14),
      soil_moisture_3_to_9cm: series(time, (i) => (i < 100 ? 0.35 : 0.3)), ...hourly
    }
  };
}
const NOW = at(`${DAY}T12:10`);

test('trockene Zeiten beginnen und enden an der richtigen Stunde', () => {
  const weather = forecast({ day: DAY, days: 2, hourly: {
    precipitation: series(hoursOf(DAY, 2, 1), 0, { ...during([15, 16], 2), ...during([30], 1) }),
    precipitation_probability: series(hoursOf(DAY, 2, 1), 10, during([40], 80)), wind_gusts_10m: series(hoursOf(DAY, 2, 1), 20, during([16], 90))
  } });
  const windows = findDryWindows(weather, { minHours: 3, nowMs: NOW });
  // Regen von 15 bis 17 Uhr, morgen von 6 bis 7 Uhr und ab 16 Uhr eine unsichere Stunde
  assert.deepEqual(windows.map((w) => [clockOf(w.startMs), clockOf(w.endMs), w.hours, w.isOpenEnd]), [
    ['07-01T12:00', '07-01T15:00', 3, false], ['07-01T17:00', '07-02T06:00', 13, false], ['07-02T07:00', '07-02T16:00', 9, false], ['07-02T17:00', '07-03T00:00', 7, true]
  ]);
  assert.equal(windows[1].gusts.max, 20, 'die Böe aus der Regenstunde davor gehört nicht dazu');
  assert.equal(windows[1].risk.max, 10);
  assert.deepEqual(findDryWindows(null), []);
});

test('windarme Zeiten in den nächsten 36 Stunden', () => {
  const time = hoursOf(DAY, 3, 1);
  const wind = series(time, 30, Object.fromEntries([18, 19, 20, 21, 40, 41, 60, 61, 62].map((i) => [i, 10])));
  const windows = findCalmWindows(forecast({ day: DAY, days: 3, hourly: { wind_speed_10m: wind } }), { nowMs: NOW });
  assert.deepEqual(windows.map((w) => [clockOf(w.startMs), clockOf(w.endMs)]), [['07-01T18:00', '07-01T21:00']], 'zu kurz oder zu weit weg zählt nicht');
});

test('Regen je Tag: Mengen bis Mitternacht gehören zum Vortag, ab heute gilt die Vorhersage', () => {
  const time = land().hourly.time;
  const data = land({ precipitation: series(time, (i, t) => ({ '2026-06-30T00:00': 4, '2026-06-30T10:00': 1.5 }[t] ?? 0)) });
  const weather = forecast({ day: DAY, days: 2, daily: { precipitation_sum: [3.2, null] } });
  const result = describeLand({ land: data, forecast: weather, nowMs: NOW });
  const day = (key) => result.rain.days.find((d) => d.dateKey === key);
  assert.deepEqual([day('2026-06-29').mm, day('2026-06-30').mm, day(DAY).mm, day('2026-07-02').mm], [4, 1.5, 3.2, null]);
  assert.equal(result.rain.past7d, 5.5);
  assert.deepEqual([result.evaporation.past7d, result.balance.past7d], [16.8, -11]);
  assert.deepEqual([result.soil.surface, result.soil.moisturePct, result.soil.moistureChangePct], [15, 30, -5]);
  assert.equal(result.soil.frost, null);
  assert.equal(result.fetchedAtMs, data.fetchedAtMs);
});

test('Bodenfrost: Beginn, Ende und tiefster Wert', () => {
  const time = land().hourly.time;
  const frosty = land({ soil_temperature_0cm: series(time, (i, t) => ({ '2026-07-02T03:00': -0.5, '2026-07-02T04:00': -1.8, '2026-07-02T05:00': 0 }[t] ?? 5)) });
  const { frost } = describeLand({ land: frosty, forecast: forecast({ day: DAY, days: 2 }), nowMs: NOW }).soil;
  assert.deepEqual([clockOf(frost.startMs), clockOf(frost.endMs), frost.lowest, frost.isNow], ['07-02T03:00', '07-02T05:00', -1.8, false]);
  const now = land({ soil_temperature_0cm: series(time, -2) });
  assert.equal(describeLand({ land: now, forecast: forecast({ day: DAY, days: 2 }), nowMs: NOW }).soil.frost.isNow, true);
});

test('die Bodenwerte werden mit der Höhe des Ortes abgefragt, sofern sie bekannt ist', () => {
  assert.equal(new URL(buildLandUrl({ lat: 47.7265, lon: 10.3139, elevation: 673.6 })).searchParams.get('elevation'), '674');
  assert.equal(new URL(buildLandUrl({ lat: 47.7265, lon: 10.3139, elevation: null })).searchParams.get('elevation'), null);
});
