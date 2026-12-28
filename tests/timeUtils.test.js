import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addCalendarDays, closestTimeIndex, describeMoment, describeSpan, locationTimeMs, parseOpenMeteoTimeMs, runningTimeIndex, shortDate, shortWeekday, toLocationClockHM, zonedClockHM, zonedDateKey,
  toLocationDateKey
} from '../core/timeUtils.js';
import { at, hoursOf } from './helpers/weather.js';

const iso = (ms) => new Date(ms).toISOString();

test('Zeitstempel ohne Zone gelten in der Ortszeit, mit Zone wörtlich, Unsinn ergibt NaN', () => {
  assert.equal(iso(parseOpenMeteoTimeMs('2026-07-01T12:00', 7200)), '2026-07-01T10:00:00.000Z');
  assert.equal(iso(parseOpenMeteoTimeMs('2026-01-15T08:30:00Z', 3600)), '2026-01-15T08:30:00.000Z');
  assert.equal(iso(parseOpenMeteoTimeMs('2026-01-15T09:30:00+01:00', 0)), '2026-01-15T08:30:00.000Z');
  for (const bad of ['', null, 'heute']) assert.ok(Number.isNaN(parseOpenMeteoTimeMs(bad)), String(bad));
});

test('Kalendertage zählen über Zeitumstellung und Jahreswechsel richtig weiter', () => {
  for (const [from, to] of [['2026-03-28', '2026-03-29'], ['2026-03-29', '2026-03-30'], ['2026-10-25', '2026-10-26'], ['2026-12-31', '2027-01-01']]) {
    assert.equal(addCalendarDays(from, 1), to);
  }
  assert.equal(addCalendarDays('2027-01-01', -1), '2026-12-31');
});

test('Datum und Uhrzeit gehören zum Ort, nicht zum Gerät', () => {
  const ms = Date.UTC(2026, 11, 18, 23, 30);
  assert.deepEqual([toLocationDateKey(ms, 3600), toLocationClockHM(ms, 3600)], ['2026-12-19', '00:30']);
  assert.deepEqual([toLocationDateKey(ms, -18000), toLocationClockHM(ms, -18000)], ['2026-12-18', '18:30']);
});

test('die nächstliegende und die laufende Stunde richten sich nach dem Ort', () => {
  const hours = hoursOf('2026-12-23');
  const now = Date.parse('2026-12-23T12:40:00Z');
  assert.equal(closestTimeIndex(hours, 3600, now), 14, 'Berlin 13:40, am nächsten liegt 14 Uhr');
  assert.equal(runningTimeIndex(hours, 3600, now), 13, 'es läuft die Stunde ab 13 Uhr');
  assert.equal(runningTimeIndex(hours, -5 * 3600, now), 7, 'New York');
  assert.equal(closestTimeIndex(hours, 3600, now, 6), 5, 'Grenze der Suche');
  assert.equal(closestTimeIndex(null, 3600, now), 0);
  assert.equal(runningTimeIndex(hours, 3600, now + 48 * 3600000), -1, 'nach dem Ende der Reihe');
  assert.equal(locationTimeMs('2026-12-23T07:00', -5 * 3600), Date.parse('2026-12-23T12:00:00Z'));
});

test('Zeitangaben in Worten', () => {
  const now = at('2026-07-01T14:20');
  const say = (local) => describeMoment(at(local), 7200, now);
  assert.equal(say('2026-07-01T15:00'), 'heute 15 Uhr');
  assert.equal(say('2026-07-02T06:15'), 'morgen 6:15 Uhr');
  assert.equal(say('2026-07-04T06:00'), 'Sa 6 Uhr');
  assert.equal(say('2026-07-11T06:00'), 'Sa, 11.7., 6 Uhr');
  assert.equal(describeSpan(at('2026-07-01T15:00'), at('2026-07-01T19:00'), 7200, now), 'heute 15 bis 19 Uhr');
  assert.equal(describeSpan(at('2026-07-01T22:00'), at('2026-07-02T04:00'), 7200, now), 'heute 22 Uhr bis morgen 4 Uhr');
});

test('kurze Daten sehen in jedem Browser gleich aus', () => {
  assert.deepEqual(['2027-01-03', '2026-11-24'].map(shortDate), ['So, 3.1.', 'Di, 24.11.']);
  assert.equal(shortWeekday('2026-12-31'), 'Do');
});

test('Datum und Uhrzeit einer Zeitzone stimmen über die Zeitumstellung hinweg', () => {
  // In der Nacht zum 25. Oktober 2026 endet in Deutschland die Sommerzeit
  const [before, after] = ['2026-10-24T22:30:00Z', '2026-10-25T23:30:00Z'].map(Date.parse);
  assert.deepEqual([zonedDateKey(before, 'Europe/Berlin'), zonedClockHM(before, 'Europe/Berlin')], ['2026-10-25', '00:30']);
  assert.deepEqual([zonedDateKey(after, 'Europe/Berlin'), zonedClockHM(after, 'Europe/Berlin')], ['2026-10-26', '00:30']);
  assert.deepEqual([zonedDateKey(before, 'America/Denver'), zonedClockHM(before, 'America/Denver')], ['2026-10-24', '16:30']);
  assert.match(zonedClockHM(before, 'Kein/Ort'), /^\d\d:30$/);
});
