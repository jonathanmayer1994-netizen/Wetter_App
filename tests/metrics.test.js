import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateHaversineDistanceKm, escapeHtml, formatTemp, formatTempDelta } from '../core/domUtils.js';
import {
  describeBeaufort, describeDirection, describeHumidity, describeMoon, describePressureTrend, describeSun, describeUv, formatDuration, formatHeight,
  formatNumber, formatPressure, getCivilTwilight, meanDirection, placeWithHeight, sumNextHours
} from '../core/metrics.js';
import { at, forecast, hoursOf, series } from './helpers/weather.js';

const THIN = '\u202F';

test('Zahlen und Temperaturen in deutscher Schreibweise; Fehlendes wird nie zu 0', () => {
  assert.equal(formatTemp(5.46, { decimals: 1 }), `5,5${THIN}°C`);
  assert.equal(formatTemp(-0.4), `0${THIN}°C`, 'kein „-0“');
  assert.equal(formatTemp(20, { unit: 'fahrenheit', withUnit: false }), '68°');
  assert.equal(formatTempDelta(10, { unit: 'fahrenheit', signed: true, decimals: 0 }), `+18${THIN}°F`, 'ein Unterschied wird ohne die 32 umgerechnet');
  for (const missing of [null, undefined, NaN, '']) {
    assert.equal(formatTemp(missing), '–');
    assert.equal(formatTempDelta(missing), '–');
    assert.equal(formatNumber(missing), '–');
  }
  assert.deepEqual([formatNumber(1234.56, 1), formatPressure(1013.2), formatHeight(2962), formatHeight(null), formatDuration(9.533)], ['1.234,6', '1013', '2.962 m', '', '9 h 32 min']);
  assert.equal(placeWithHeight({ name: 'Kempten', elevation: null }), 'Kempten');
});

test('fremde Texte können kein HTML einschleusen', () => {
  assert.equal(escapeHtml('<img src=x onerror="a(\'b\')">&'), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  assert.equal(escapeHtml(null), '');
});

test('Entfernungen', () => {
  const km = calculateHaversineDistanceKm(48.137, 11.575, 47.421, 10.985);
  assert.ok(km > 85 && km < 98, `München bis Zugspitze ${km}`);
  assert.equal(calculateHaversineDistanceKm(48, 11, 48, null), Infinity);
});

test('UV-Index nach WHO mit Schutzhinweis nach dem Bundesamt für Strahlenschutz', () => {
  assert.deepEqual([0, 2.4, 2.5, 5, 6, 8, 11].map((uv) => describeUv(uv).label), ['Niedrig', 'Niedrig', 'Mittel', 'Mittel', 'Hoch', 'Sehr hoch', 'Extrem']);
  assert.deepEqual([2, 3, 7, 8].map((uv) => describeUv(uv).protection), [0, 1, 1, 2]);
  assert.equal(describeUv(null), null);
});

test('Windrichtung und Windstärke', () => {
  assert.deepEqual([0, 11, 12, 180, 350, -90].map((d) => describeDirection(d).code), ['N', 'N', 'NNO', 'S', 'N', 'W']);
  assert.ok(Math.min(meanDirection([350, 10]), 360 - meanDirection([350, 10])) < 1, 'über Nord gemittelt');
  assert.equal(meanDirection([0, 180]), null, 'gegensätzliche Winde haben keine Hauptrichtung');
  assert.deepEqual([0, 5, 28, 62, 118].map((v) => describeBeaufort(v).force), [0, 1, 4, 8, 12]);
  assert.equal(describeBeaufort(undefined), null);
});

test('Feuchte: Aussagen richten sich nach dem Taupunkt', () => {
  assert.match(describeHumidity({ temperature: 10, humidity: 97, dewPoint: 9.5 }).text, /fast gesättigt/);
  assert.match(describeHumidity({ temperature: 28, humidity: 65, dewPoint: 21 }).text, /Sehr schwül/);
  assert.equal(describeHumidity({ temperature: 20, humidity: 25, dewPoint: -1 }).text, 'Trockene Luft');
  assert.deepEqual(describeHumidity({ temperature: null, humidity: null, dewPoint: null }), { rh: null, dewPoint: null, spread: null, text: '' });
});

test('Luftdruck: Änderung in drei Stunden, auch über Mitternacht hinweg', () => {
  const past = hoursOf('2026-06-30');
  const weather = { ...forecast({ hourly: { pressure_msl: series(hoursOf('2026-07-01', 1, 1), 1010) } }), _past: { time: past, pressure_msl: series(past, 1014) } };
  assert.deepEqual([describePressureTrend(weather, at('2026-07-01T01:10')).delta, describePressureTrend(weather, at('2026-07-01T01:10')).label], [-4, 'fällt stark']);
  assert.equal(describePressureTrend(weather, at('2026-07-01T12:00')).label, 'gleichbleibend');
  assert.equal(describePressureTrend(forecast(), at('2026-07-01T01:10')), null, 'ohne Werte von vor drei Stunden keine Aussage');
});

test('Summe der nächsten Stunden zählt ab der folgenden Stunde und nur aus fast vollständigen Reihen', () => {
  const rain = [9, 1, 1, 1, 1, 1, 1, 9];
  assert.equal(sumNextHours(rain, 0, 6), 6);
  assert.equal(sumNextHours([9, 1, null, 1, 1, 1, 1], 0, 6), 5);
  assert.equal(sumNextHours([9, 1, null, null, 1, 1, 1], 0, 6), null);
});

test('Sonne und Dämmerung', () => {
  const daily = { sunrise: ['2026-07-01T05:30'], sunset: ['2026-07-01T21:30'] };
  const noon = describeSun(daily, 0, 7200, at('2026-07-01T13:30'));
  assert.deepEqual([noon.isUp, noon.progress, noon.daylightHours, noon.sunrise], [true, 0.5, 16, '05:30']);
  assert.equal(describeSun(daily, 0, 7200, at('2026-07-01T23:00')).isUp, false);
  assert.equal(describeSun({ sunrise: [null], sunset: [null] }, 0, 7200), null);
  const { dawn, dusk } = getCivilTwilight('2026-07-01', 47.73, 10.31, 7200);
  assert.ok(dawn > '04:35' && dawn < '04:55' && dusk > '21:45' && dusk < '22:05', `${dawn} ${dusk}`);
  assert.deepEqual(getCivilTwilight('2026-06-21', 69.6, 18.9, 7200), { dawn: '–', dusk: '–' }, 'Mitternachtssonne');
});

test('Mondphasen zu bekannten Terminen', () => {
  // Vollmond 24.12.2026 01:28 UTC, Neumond 9.12.2026 00:52 UTC, erstes Viertel 17.12.2026 05:43 UTC
  const moon = (iso) => describeMoon(Date.parse(iso));
  assert.deepEqual([moon('2026-12-24T01:28Z').name, moon('2026-12-24T01:28Z').illumination], ['Vollmond', 100]);
  assert.deepEqual([moon('2026-12-09T00:52Z').name, moon('2026-12-09T00:52Z').illumination], ['Neumond', 0]);
  const quarter = moon('2026-12-17T05:43Z');
  assert.ok(quarter.name === 'Erstes Viertel' && Math.abs(quarter.illumination - 50) <= 1);
});
