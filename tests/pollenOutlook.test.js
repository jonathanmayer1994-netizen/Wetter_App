import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPollenOutlook, describePollenOutlook } from '../core/pollenEngine.js';

const DAY = '2026-06-08';
const time = Array.from({ length: 24 }, (_, i) => `${DAY}T${String(i).padStart(2, '0')}:00`);
const series = (map, fill = 0) => time.map((_, i) => map[i] ?? fill);
const aq = (fields) => ({ time, ...Object.fromEntries(['alder', 'birch', 'grass', 'mugwort', 'ragweed'].map((k) => [`${k}_pollen`, fields[k] || series({})])) });
const ALL = { enabled: true, allergens: ['alder', 'birch', 'grass', 'mugwort', 'ragweed'], sensitivity: 'normal' };

test('the peak that is still ahead counts, past hours do not', () => {
  const data = aq({ grass: series({ 8: 200, 16: 70, 17: 90 }) });
  const o = buildPollenOutlook(data, { dateKey: DAY, fromHour: 10, profile: ALL });
  assert.deepEqual([o.top.key, o.level, o.peakStart, o.peakEnd, o.calmFrom], ['grass', 3, 16, 18, 18]);
  assert.equal(buildPollenOutlook(data, { dateKey: DAY, fromHour: 18, profile: ALL }).level, 0);
});

test('sensitive profile warns earlier, rain is matched by time and lowers the level', () => {
  const data = aq({ birch: series({ 12: 40 }) });
  const run = (extra) => buildPollenOutlook(data, { dateKey: DAY, profile: ALL, ...extra }).level;
  assert.equal(run({}), 1);
  assert.equal(run({ profile: { ...ALL, sensitivity: 'sensitive' } }), 2);
  const strong = aq({ birch: series({ 12: 80 }) });
  const rain = { time: [`2026-06-07T23:00`, `${DAY}T12:00`], precipitation: [0, 3], weather_code: [0, 63] };
  assert.equal(buildPollenOutlook(strong, { dateKey: DAY, profile: ALL }).level, 2);
  assert.equal(buildPollenOutlook(strong, { dateKey: DAY, profile: ALL, weatherHourly: rain }).level, 1);
});

test('no data is reported as no data, not as all clear', () => {
  const empty = { time, birch_pollen: time.map(() => null) };
  assert.equal(buildPollenOutlook(empty, { dateKey: DAY, profile: ALL }), null);
  assert.equal(buildPollenOutlook(aq({}), { dateKey: '2026-06-09', profile: ALL }), null);
  assert.match(describePollenOutlook(null, 'New York').body, /keine Pollendaten/);
  assert.match(describePollenOutlook(buildPollenOutlook(aq({}), { dateKey: DAY, profile: ALL }), 'Kempten').title, /Kein Pollenflug/);
});

test('message names further allergens and never promises calm while another one is still high', () => {
  const data = aq({ birch: series({ 10: 130, 11: 130 }), grass: series({}, 30) });
  const o = buildPollenOutlook(data, { dateKey: DAY, fromHour: 6, profile: ALL });
  assert.equal(o.calmFrom, null);
  const { title, body } = describePollenOutlook(o, 'Kempten');
  assert.equal(title, '🌿 Birke: hohe Pollenbelastung');
  assert.equal(body, 'Kempten: am stärksten 10–12 Uhr, bis 130 Pollen/m³. Dazu Gräser (mäßig).');
});
