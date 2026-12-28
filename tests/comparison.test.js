import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { agreementForDay, parseModelComparison, rateAgreement, regionalModelFor } from '../core/modelComparison.js';
import { installStorage } from './helpers/browser.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const storage = installStorage();
Object.defineProperties(globalThis.localStorage, { length: { get: () => storage.size }, key: { value: (i) => [...storage.keys()][i] ?? null } });
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const {
  clearObservation, compareWithMeasurement, getObservation, getVerificationHistory, observationMatches, rememberForecast, rememberMeasurement, saveObservation
} = await import('../core/verification.js');
const { dailySums } = await import('../features/modelCard.js');
beforeEach(() => storage.clear());

const NOW = at('2026-07-01T14:10');
const PLACE = { lat: 47.7265, lon: 10.3139, elevation: 674 };
const time = hoursOf('2026-07-01', 3);
const MODELS = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase(), origin: '', resolution: '' }));

/** Antwort mit drei Modellen; `changes` ersetzt Reihen, z. B. `{ temperature_2m_b: … }` */
const answer = (changes = {}) => ({
  utc_offset_seconds: 7200,
  hourly: { time, ...Object.fromEntries(MODELS.flatMap(({ id }) => [[`temperature_2m_${id}`, series(time, 20)], [`precipitation_${id}`, series(time, 0)], [`wind_speed_10m_${id}`, series(time, 10)]])), ...changes }
});
const parse = (changes) => parseModelComparison(answer(changes), MODELS, NOW);

test('der Vergleich beginnt jetzt und ordnet Regen der Stunde zu, in der er fällt', () => {
  // Regen von 13 bis 14 Uhr ist vorbei, Regen von 14 bis 15 Uhr nicht
  const comparison = parse({ precipitation_a: series(time, 0, { ...during([13], 5), ...during([14], 2) }), precipitation_b: series(time, 0, during([37], 4)), precipitation_c: series(time, 0, during([38], 9)) });
  assert.equal(comparison.times[0], '2026-07-01T14:00');
  assert.deepEqual(comparison.day.map((d) => d.precip24h), [2, 4, 0], 'die nächsten 24 Stunden enden morgen um 14 Uhr');
  assert.deepEqual(comparison.spread.precip, { min: 0, max: 4 });
  assert.deepEqual(dailySums(comparison).map((d) => d.sums[0]), [2, 0, 0]);
});

test('Regen bis Mitternacht zählt zum Vortag', () => {
  const comparison = parse({ precipitation_a: series(time, 0, during([23], 6)) });
  assert.deepEqual(dailySums(comparison).slice(0, 2).map((d) => d.sums[0]), [6, 0]);
  assert.equal(agreementForDay(comparison, '2026-07-01').level, 'medium');
  assert.equal(agreementForDay(comparison, '2026-07-02').level, 'high');
});

test('fehlt ein Modell, vergleichen die übrigen; unter zwei gibt es keinen Vergleich', () => {
  const two = parse({ temperature_2m_c: series(time, null), precipitation_c: series(time, null) });
  assert.deepEqual(two.models.map((m) => m.id), ['a', 'b']);
  assert.equal(parse({ temperature_2m_b: undefined, temperature_2m_c: series(time, null) }), null);
  const short = parse({ temperature_2m_b: series(time, (i) => (i < 30 ? 20 : null)), temperature_2m_c: series(time, (i) => (i < 30 ? 20 : null)), precipitation_b: series(time, (i) => (i < 30 ? 0 : null)) });
  assert.equal(agreementForDay(short, '2026-07-03'), null, 'ein Tag mit nur einem Modell sagt nichts über Einigkeit');
  assert.equal(short.models[1].temp.at(-1), null);
  assert.equal(agreementForDay(null, '2026-07-01'), null);
});

test('Übereinstimmung aus Temperaturabstand und Regenspanne', () => {
  assert.deepEqual([[0.8, null], [2, null], [4, null], [0.5, { min: 0, max: 5 }], [0.5, { min: 0, max: 12 }]].map(([gap, rain]) => rateAgreement(gap, rain).level), ['high', 'medium', 'low', 'medium', 'low']);
  assert.equal(rateAgreement(null, { min: 0, max: 0 }), null);
});

test('das regionale Modell passt zum Ort', () => {
  const names = [[47.73, 10.31], [46.8, 8.2], [45.9, 6.9], [51.5, -0.1], [40.7, -74]].map(([lat, lon]) => regionalModelFor(lat, lon).name);
  assert.deepEqual(names, ['ICON', 'ICON-CH', 'AROME / ARPEGE', 'UKV / UKMO', 'ICON']);
});

test('Messung und Vorhersage gelten für denselben Zeitpunkt', () => {
  const weather = forecast({ hourly: { temperature_2m: series(hoursOf('2026-07-01', 1, 1), (i) => i) } });
  const measured = { timeMs: at('2026-07-01T14:30'), temperature: 16, windKmh: 11, stationName: 'Kempten' };
  assert.deepEqual(compareWithMeasurement(weather, measured).map((r) => [r.id, r.measured, r.forecast, r.diff]), [['temperature', 16, 14.5, 1.5], ['wind', 11, 8, 3]]);
  assert.deepEqual(compareWithMeasurement(weather, { ...measured, temperature: null, windKmh: null }), []);
  assert.deepEqual(compareWithMeasurement(null, measured), []);
});

test('verglichen wird, was wirklich vorher vorhergesagt war', () => {
  const weather = (value) => forecast({ hourly: { temperature_2m: series(hoursOf('2026-07-01', 1, 1), value) } });
  rememberForecast(PLACE, weather(20), NOW);
  rememberForecast(PLACE, weather(25), NOW + 2 * 3600000);
  for (const [hour, value] of [[16, 21], [17, 19], [18, 22]]) rememberMeasurement(PLACE, { timeMs: at(`2026-07-01T${hour}:04`), temperature: value, windKmh: 5, stationName: 'Kempten' }, NOW + 5 * 3600000);
  const { pairs, meanError } = getVerificationHistory(PLACE, NOW + 5 * 3600000);
  assert.deepEqual(pairs.map((p) => [p.forecast, p.measured, p.diff, p.leadHours]), [[20, 22, 2, 4], [20, 19, -1, 3], [20, 21, 1, 2]], 'die spätere Vorhersage ersetzt die frühere nicht');
  assert.equal(meanError, 1.3);
  assert.deepEqual(getVerificationHistory({ lat: 1, lon: 1 }, NOW), { pairs: [], meanError: null });
});

test('der Vergleich merkt sich höchstens 15 Orte und räumt alte Einträge weg', () => {
  storage.set('bw_vfy_crowd_alt', '1');
  for (let i = 0; i < 18; i++) rememberForecast({ lat: 40 + i, lon: 10 }, forecast(), NOW + i);
  const keys = [...storage.keys()].filter((k) => k.startsWith('bw_vfy'));
  assert.equal(keys.length, 15);
  assert.ok(keys.includes('bw_vfy2_57.00,10.00') && !keys.includes('bw_vfy2_40.00,10.00') && !keys.includes('bw_vfy_crowd_alt'));
  rememberForecast(PLACE, forecast(), NOW + 80 * 3600000);
  assert.deepEqual(getVerificationHistory(PLACE, NOW + 80 * 3600000).pairs, []);
});

test('eigene Beobachtung: passt sie zur Vorhersage, und wie lange gilt sie', () => {
  assert.deepEqual([observationMatches('clear', 1), observationMatches('rain', 63), observationMatches('rain', 3), observationMatches('snow', 85), observationMatches('rain', null)], [true, true, false, true, null]);
  assert.equal(saveObservation(PLACE, 'unbekannt', 1, NOW), null);
  saveObservation(PLACE, 'rain', 3, NOW);
  saveObservation(PLACE, 'cloudy', 3, NOW + 60000);
  assert.deepEqual([getObservation(PLACE, NOW + 120000).condition, getObservation(PLACE, NOW + 120000).matches], ['cloudy', true], 'die neue ersetzt die von eben');
  assert.equal(getObservation(PLACE, NOW + 4 * 3600000), null);
  clearObservation(PLACE, NOW + 120000);
  assert.equal(getObservation(PLACE, NOW + 120000), null);
});
