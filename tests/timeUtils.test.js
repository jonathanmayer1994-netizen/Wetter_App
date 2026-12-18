import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOpenMeteoTimeMs,
  addCalendarDays,
  toLocationDateKey,
  toLocationClockHM
} from '../core/timeUtils.js';

test('parseOpenMeteoTimeMs respects explicit utcOffsetSeconds for local wall-clock strings', () => {
  const ms = parseOpenMeteoTimeMs('2026-07-01T12:00', 7200); // CEST +02:00
  assert.equal(new Date(ms).toISOString(), '2026-07-01T10:00:00.000Z');
});

test('parseOpenMeteoTimeMs preserves explicit Z and offset suffixes', () => {
  assert.equal(
    new Date(parseOpenMeteoTimeMs('2026-01-15T08:30:00Z', 3600)).toISOString(),
    '2026-01-15T08:30:00.000Z'
  );
  assert.equal(
    new Date(parseOpenMeteoTimeMs('2026-01-15T09:30:00+01:00', 0)).toISOString(),
    '2026-01-15T08:30:00.000Z'
  );
});

test('parseOpenMeteoTimeMs returns NaN on invalid input', () => {
  assert.ok(Number.isNaN(parseOpenMeteoTimeMs('')));
  assert.ok(Number.isNaN(parseOpenMeteoTimeMs(null)));
  assert.ok(Number.isNaN(parseOpenMeteoTimeMs('not-a-date')));
});

test('addCalendarDays handles spring and fall DST transitions without skipping or repeating days', () => {
  assert.equal(addCalendarDays('2026-03-28', 1), '2026-03-29');
  assert.equal(addCalendarDays('2026-03-29', 1), '2026-03-30');
  assert.equal(addCalendarDays('2026-10-24', 1), '2026-10-25');
  assert.equal(addCalendarDays('2026-10-25', 1), '2026-10-26');
  assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');
});

test('toLocationDateKey and toLocationClockHM format using location offset', () => {
  const utcMs = Date.UTC(2026, 11, 18, 23, 30); // 2026-12-18 23:30 UTC
  assert.equal(toLocationDateKey(utcMs, 3600), '2026-12-19'); // 00:30 CET next day
  assert.equal(toLocationClockHM(utcMs, 3600), '00:30');
  assert.equal(toLocationDateKey(utcMs, -18000), '2026-12-18'); // 18:30 EST same day
  assert.equal(toLocationClockHM(utcMs, -18000), '18:30');
});
