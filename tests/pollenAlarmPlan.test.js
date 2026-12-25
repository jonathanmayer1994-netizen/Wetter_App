import test from 'node:test';
import assert from 'node:assert/strict';
import { planPollenAlarm, pollenAlarmUrls } from '../core/pollenAlarmPlan.js';

const DAYS = ['2026-05-04', '2026-05-05', '2026-05-06', '2026-05-07'];
const hours = (days) => days.flatMap((d) => Array.from({ length: 24 }, (_, i) => `${d}T${String(i).padStart(2, '0')}:00`));
const forecast = (birch, days = DAYS, extra = {}) => {
  const time = hours(days);
  return { timezone: 'Europe/Berlin', utc_offset_seconds: 7200, hourly: { time, birch_pollen: time.map((t) => birch[t.slice(0, 13)] ?? birch[t.slice(0, 10)] ?? 0) }, ...extra };
};
const config = { locName: 'Kempten', threshold: 2, elevation: 700, profile: { enabled: true, allergens: ['birch'], sensitivity: 'normal' } };
const at = (iso) => Date.parse(`${iso}:00+02:00`);
const plan = (air, now, previous = [], cfg = config) => planPollenAlarm({ config: cfg, air, previous, nowMs: at(now) });
const summary = (p) => p.upcoming.map((e) => [new Date(e.fireAtMs).toISOString(), e.level]);

test('the coming days are planned ahead for 6 a.m. local time', () => {
  const p = plan(forecast({ '2026-05-05T13': 80, '2026-05-07': 300 }), '2026-05-04T20:00');
  assert.deepEqual(summary(p), [['2026-05-05T04:00:00.000Z', 2], ['2026-05-07T04:00:00.000Z', 4]]);
  assert.match(p.upcoming[0].title, /Birke: mäßige/);
  assert.match(p.upcoming[0].body, /Kempten: am stärksten 13–14 Uhr/);
  assert.equal(p.checkedUntil, '2026-05-07');
});

test('today: at 6 a.m. when it is still night, at once during the day, not at all after 10 p.m.', () => {
  const air = forecast({ '2026-05-04': 80 }, [DAYS[0]]);
  assert.deepEqual(summary(plan(air, '2026-05-04T03:00')), [['2026-05-04T04:00:00.000Z', 2]]);
  assert.equal(plan(air, '2026-05-04T09:30').upcoming[0].fireAtMs, at('2026-05-04T09:30'));
  assert.deepEqual(plan(air, '2026-05-04T22:30').upcoming, []);
});

test('an alarm already delivered this morning is repeated only at a higher level', () => {
  const first = plan(forecast({ '2026-05-04': 80 }, [DAYS[0]]), '2026-05-03T20:00');
  assert.equal(first.upcoming.length, 1);
  const same = plan(forecast({ '2026-05-04': 80 }, [DAYS[0]]), '2026-05-04T08:00', first.entries);
  assert.deepEqual([same.upcoming.length, same.entries.length], [0, 1]);
  const higher = plan(forecast({ '2026-05-04': 150 }, [DAYS[0]]), '2026-05-04T08:00', same.entries);
  assert.equal(higher.upcoming[0].level, 3);
  assert.equal(plan(forecast({ '2026-05-04': 150 }, [DAYS[0]]), '2026-05-04T09:00', higher.entries).upcoming.length, 0);
});

test('a plan that was never delivered is replaced by the newer forecast', () => {
  const first = plan(forecast({ '2026-05-05': 80 }), '2026-05-04T12:00');
  assert.deepEqual(plan(forecast({}), '2026-05-04T18:00', first.entries).entries, []);
});

test('threshold, clock change and places without data', () => {
  assert.deepEqual(plan(forecast({ '2026-05-05': 80 }), '2026-05-04T12:00', [], { ...config, threshold: 3 }).upcoming, []);
  const spring = forecast({ '2026-03-29': 80 }, ['2026-03-28', '2026-03-29'], { utc_offset_seconds: 3600 });
  assert.deepEqual(summary(plan(spring, '2026-03-28T13:00')), [['2026-03-29T04:00:00.000Z', 2]]);
  const none = { timezone: 'America/New_York', utc_offset_seconds: -14400, hourly: { time: hours(DAYS), birch_pollen: hours(DAYS).map(() => null) } };
  assert.deepEqual(plan(none, '2026-05-04T12:00'), { entries: [], upcoming: [], checkedUntil: null });
});

test('requests contain only rounded coordinates', () => {
  const urls = pollenAlarmUrls({ lat: 47.72649, lon: 10.31391 });
  for (const url of Object.values(urls)) assert.match(url, /^https:\/\/[a-z-]+\.open-meteo\.com\/v1\/[a-z-]+\?latitude=47\.73&longitude=10\.31&/);
  assert.equal(pollenAlarmUrls({ lat: NaN, lon: 1 }), null);
});
