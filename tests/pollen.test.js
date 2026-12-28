import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePollenSeries, buildPollenOutlook, classifySpeciesLevel, describePollenOutlook, normalizePollenProfile, pollenRatioForSpecies } from '../core/pollenEngine.js';
import { planPollenAlarm, pollenAlarmUrls } from '../core/pollenAlarmPlan.js';
import { hoursOf } from './helpers/weather.js';

const DAY = '2026-06-08';
const time = hoursOf(DAY);
const series = (map, fill = 0) => time.map((_, i) => map[i] ?? fill);
const air = (fields) => ({ time, ...Object.fromEntries(['alder', 'birch', 'grass', 'mugwort', 'ragweed'].map((k) => [`${k}_pollen`, fields[k] || series({})])) });
const ALL = { enabled: true, allergens: ['alder', 'birch', 'grass', 'mugwort', 'ragweed'], sensitivity: 'normal' };

test('Klassen nach MeteoSchweiz, „empfindlich“ ab zwei Dritteln der Grenze', () => {
  const levels = (key, values, sensitivity) => values.map((v) => classifySpeciesLevel(key, v, sensitivity).level);
  assert.deepEqual(levels('birch', [0, 1, 10, 11, 69, 70, 299, 300]), [0, 1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(levels('grass', [19, 20, 50, 150]), [1, 2, 3, 4]);
  assert.deepEqual(levels('birch', [47, 200], 'sensitive'), [3, 4]);
  assert.equal(classifySpeciesLevel('birch', null).level, 0);
  assert.equal(pollenRatioForSpecies('birch', 300), 1);
  assert.equal(pollenRatioForSpecies('birch', 0), 0);
});

test('ein beschädigtes Profil fällt auf alle Allergene zurück', () => {
  assert.equal(normalizePollenProfile(null).allergens.length, 5);
  assert.deepEqual(normalizePollenProfile({ allergens: ['birch', 'x'], sensitivity: 'x' }), { enabled: true, allergens: ['birch'], sensitivity: 'normal' });
});

test('jetzt und die nächsten Stunden: nur gewählte Allergene, Regen nach Uhrzeit zugeordnet', () => {
  const data = air({ birch: series({ 10: 80, 11: 90, 12: 200, 13: 40, 14: 5 }), grass: series({}, 160) });
  const weatherHourly = { time: ['2026-06-08T09:00', '2026-06-08T10:00', '2026-06-08T11:00'], precipitation: [0, 0, 1.2], weather_code: [1, 1, 95] };
  const now = analyzePollenSeries(data, { currentIdx: 10, profile: { ...ALL, allergens: ['birch'] }, weatherHourly });
  assert.deepEqual([now.personalMaxLevel, now.personalLabel, now.peakWindow], [3, 'Hoch', '12 bis 15 Uhr']);
  assert.deepEqual(now.items.map((p) => [p.key, p.isSelected]), [['grass', false], ['birch', true]]);
  assert.deepEqual([now.isRaining, now.thunderstormAsthma, now.cleanWindow], [true, true, 'ab 14 Uhr']);
  const abroad = analyzePollenSeries({ time, birch_pollen: series({}, null) }, { currentIdx: 10 });
  assert.equal(abroad.hasData, false, 'außerhalb Europas gibt es keine Pollendaten');
});

test('es zählt der Höhepunkt, der noch bevorsteht', () => {
  const data = air({ grass: series({ 8: 200, 16: 70, 17: 90 }) });
  const o = buildPollenOutlook(data, { dateKey: DAY, fromHour: 10, profile: ALL });
  assert.deepEqual([o.top.key, o.level, o.peakStart, o.peakEnd, o.calmFrom], ['grass', 3, 16, 18, 18]);
  assert.equal(buildPollenOutlook(data, { dateKey: DAY, fromHour: 18, profile: ALL }).level, 0);
});

test('keine Daten heißt keine Daten und nicht Entwarnung', () => {
  assert.equal(buildPollenOutlook({ time, birch_pollen: series({}, null) }, { dateKey: DAY, profile: ALL }), null);
  assert.equal(buildPollenOutlook(air({}), { dateKey: '2026-06-09', profile: ALL }), null);
  assert.match(describePollenOutlook(null, 'New York').body, /keine Pollendaten/);
  assert.match(describePollenOutlook(buildPollenOutlook(air({}), { dateKey: DAY, profile: ALL }), 'Kempten').title, /Kein Pollenflug/);
});

test('die Meldung nennt weitere Allergene und verspricht keine Ruhe, solange eines noch fliegt', () => {
  const o = buildPollenOutlook(air({ birch: series({ 10: 130, 11: 130 }), grass: series({}, 30) }), { dateKey: DAY, fromHour: 6, profile: ALL });
  assert.equal(o.calmFrom, null);
  assert.deepEqual(describePollenOutlook(o, 'Kempten'), {
    title: '🌿 Birke: hohe Pollenbelastung', body: 'Kempten: am stärksten von 10 bis 12 Uhr, höchstens 130 Pollen/m³. Dazu Gräser (mäßig).'
  });
});

// --- Vorausplanung der iOS-App ---------------------------------------------------------------------------

const DAYS = ['2026-05-04', '2026-05-05', '2026-05-06', '2026-05-07'];
const allHours = (days) => days.flatMap((d) => hoursOf(d));
const prediction = (birch, days = DAYS, extra = {}) => {
  const hours = allHours(days);
  return { timezone: 'Europe/Berlin', utc_offset_seconds: 7200, hourly: { time: hours, birch_pollen: hours.map((t) => birch[t.slice(0, 13)] ?? birch[t.slice(0, 10)] ?? 0) }, ...extra };
};
const config = { locName: 'Kempten', threshold: 2, elevation: 700, profile: { enabled: true, allergens: ['birch'], sensitivity: 'normal' } };
const at = (iso) => Date.parse(`${iso}:00+02:00`);
const plan = (forecast, now, previous = [], cfg = config) => planPollenAlarm({ config: cfg, air: forecast, previous, nowMs: at(now) });
const summary = (p) => p.upcoming.map((e) => [new Date(e.fireAtMs).toISOString(), e.level]);

test('die nächsten Tage werden für 6 Uhr Ortszeit geplant', () => {
  const p = plan(prediction({ '2026-05-05T13': 60, '2026-05-07': 300 }), '2026-05-04T20:00');
  assert.deepEqual(summary(p), [['2026-05-05T04:00:00.000Z', 2], ['2026-05-07T04:00:00.000Z', 4]]);
  assert.match(p.upcoming[0].title, /Birke: mäßige/);
  assert.match(p.upcoming[0].body, /Kempten: am stärksten von 13 bis 14 Uhr/);
  assert.equal(p.checkedUntil, '2026-05-07');
});

test('heute: nachts um 6 Uhr, tagsüber sofort, nach 22 Uhr gar nicht', () => {
  const today = prediction({ '2026-05-04': 60 }, [DAYS[0]]);
  assert.deepEqual(summary(plan(today, '2026-05-04T03:00')), [['2026-05-04T04:00:00.000Z', 2]]);
  assert.equal(plan(today, '2026-05-04T09:30').upcoming[0].fireAtMs, at('2026-05-04T09:30'));
  assert.deepEqual(plan(today, '2026-05-04T22:30').upcoming, []);
});

test('eine zugestellte Meldung kommt nur bei höherer Stufe noch einmal', () => {
  const today = (value) => prediction({ '2026-05-04': value }, [DAYS[0]]);
  const first = plan(today(60), '2026-05-03T20:00');
  assert.equal(first.upcoming.length, 1);
  const same = plan(today(60), '2026-05-04T08:00', first.entries);
  assert.deepEqual([same.upcoming.length, same.entries.length], [0, 1]);
  const higher = plan(today(150), '2026-05-04T08:00', same.entries);
  assert.equal(higher.upcoming[0].level, 3);
  assert.equal(plan(today(150), '2026-05-04T09:00', higher.entries).upcoming.length, 0);
});

test('eine nie zugestellte Planung wird durch die neue Vorhersage ersetzt', () => {
  const first = plan(prediction({ '2026-05-05': 80 }), '2026-05-04T12:00');
  assert.deepEqual(plan(prediction({}), '2026-05-04T18:00', first.entries).entries, []);
});

test('Schwelle, Zeitumstellung und Orte ohne Daten', () => {
  assert.deepEqual(plan(prediction({ '2026-05-05': 60 }), '2026-05-04T12:00', [], { ...config, threshold: 3 }).upcoming, []);
  const spring = prediction({ '2026-03-29': 60 }, ['2026-03-28', '2026-03-29'], { utc_offset_seconds: 3600 });
  assert.deepEqual(summary(plan(spring, '2026-03-28T13:00')), [['2026-03-29T04:00:00.000Z', 2]]);
  const none = { timezone: 'America/New_York', utc_offset_seconds: -14400, hourly: { time: allHours(DAYS), birch_pollen: allHours(DAYS).map(() => null) } };
  assert.deepEqual(plan(none, '2026-05-04T12:00'), { entries: [], upcoming: [], checkedUntil: null });
});

test('die Abfrage enthält nur gerundete Koordinaten', () => {
  for (const url of Object.values(pollenAlarmUrls({ lat: 47.72649, lon: 10.31391 }))) {
    assert.match(url, /^https:\/\/[a-z-]+\.open-meteo\.com\/v1\/[a-z-]+\?latitude=47\.73&longitude=10\.31&/);
  }
  assert.equal(pollenAlarmUrls({ lat: NaN, lon: 1 }), null);
});
