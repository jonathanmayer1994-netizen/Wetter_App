import test from 'node:test';
import assert from 'node:assert/strict';

import { describeRainStep } from '../features/rainChart.js';

const MINUTE = 60 * 1000;
const nowMs = Date.parse('2026-07-01T12:00:00Z');
const data = { source: 'radar', weather: null, nowMs, offset: 7200 };
const at = (minutes, rate, extra = {}) => describeRainStep({ ms: nowMs + minutes * MINUTE, rate, isForecast: minutes > 0 }, { ...data, ...extra });

test('das Feld nennt Ortszeit, Abstand, Regen und Herkunft', () => {
  assert.deepEqual(at(20, 0.8), { time: '14:20 Uhr', distance: 'in 20 min', origin: 'Radar-Vorhersage', icon: '🌧️', label: 'Leichter Regen', rate: '0,8 mm/h' });
});

test('ab 0,1 mm/h ist es nass, darunter trocken', () => {
  assert.equal(at(5, 0.1).label, 'Leichter Regen');
  assert.deepEqual([at(5, 0).label, at(5, 0).rate], ['Kein Niederschlag', '0,0 mm/h']);
});

test('ein fehlender Wert gilt nicht als trocken', () => {
  assert.deepEqual([at(5, null).label, at(5, null).rate], ['Keine Angabe', '–']);
});

test('gemessenes und vorhergesagtes Radar sind unterschieden, rund um jetzt steht „jetzt“', () => {
  assert.deepEqual([at(-4, 1).origin, at(-4, 1).distance], ['Radar-Messung', 'vor 4 min']);
  assert.deepEqual([at(-2, 1).distance, at(2, 1).distance, at(3, 1).distance], ['jetzt', 'jetzt', 'in 3 min']);
  assert.deepEqual([at(59, 1).distance, at(60, 1).distance, at(95, 1).distance], ['in 59 min', 'in 1 h', 'in 1 h 35 min']);
});

test('das Modell nennt den ganzen Abschnitt, auch über Mitternacht', () => {
  const model = at(37.5, 1, { source: 'model' });
  assert.deepEqual([model.time, model.distance, model.origin], ['14:30 bis 14:45 Uhr', 'in 30 min', 'Wettermodell']);
  assert.equal(at(-2.5, 1, { source: 'model' }).distance, 'jetzt');
  assert.equal(at(7.5, 1, { source: 'model', offset: 11.75 * 3600 }).time, '23:45 bis 00:00 Uhr');
});
