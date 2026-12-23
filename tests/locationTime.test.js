import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { closestTimeIndex, locationTimeMs } from '../core/timeUtils.js';
import { MicroEngine } from '../microEngine.js';
import { clearPersistentHttpCache } from '../httpClient.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const hours = Array.from({ length: 24 }, (_, i) => `2026-12-23T${String(i).padStart(2, '0')}:00`);

test('the current hour follows the offset of the location, not of the device', () => {
  const now = Date.parse('2026-12-23T12:04:00Z');
  assert.equal(closestTimeIndex(hours, 0, now), 12);
  assert.equal(closestTimeIndex(hours, 3600, now), 13, 'Berlin');
  assert.equal(closestTimeIndex(hours, -5 * 3600, now), 7, 'New York');
  assert.equal(closestTimeIndex(hours, 3600, now, 6), 5, 'limit');
  assert.equal(closestTimeIndex(null, 3600, now), 0);
  assert.equal(locationTimeMs('2026-12-23T07:00', -5 * 3600), now - 4 * 60000);
});

test('live snapshot for New York uses the New York hour', () => {
  const now = Date.parse('2026-12-23T12:04:00Z');
  const snap = MicroEngine.deriveLiveSnapshotFromHourly({
    utc_offset_seconds: -5 * 3600,
    hourly: { time: hours, temperature_2m: hours.map((_, i) => i) }
  }, null, null, now);
  assert.equal(snap.idx, 7);
  assert.equal(snap.current.temperature_2m, 7);
});

test('air quality is requested and indexed in local time', async () => {
  clearPersistentHttpCache();
  const offset = 5 * 3600;
  const localNow = new Date(Date.now() + offset * 1000);
  const dateKey = localNow.toISOString().slice(0, 10);
  const time = Array.from({ length: 24 }, (_, i) => `${dateKey}T${String(i).padStart(2, '0')}:00`);
  let requested = '';
  globalThis.fetch = async (url) => {
    requested = String(url);
    return new Response(JSON.stringify({ utc_offset_seconds: offset, hourly: { time, uv_index: time.map((_, i) => i) } }));
  };
  const res = await MicroEngine.fetchAirQualityAndUV(41.3, 69.2, 450);
  assert.match(requested, /timezone=auto/);
  const expected = Math.min(23, Math.round(localNow.getUTCHours() + localNow.getUTCMinutes() / 60));
  assert.equal(res.uv.current, expected);
});

test('GeoSphere station request uses the valid gust parameter FFX', async () => {
  clearPersistentHttpCache();
  let requested = '';
  globalThis.fetch = async (url) => {
    if (!String(url).includes('geosphere')) return new Response('{}', { status: 404 });
    requested = String(url);
    return new Response(JSON.stringify({ features: [{ properties: { parameters: { TL: { data: [3.4] }, FF: { data: [2] }, FFX: { data: [10] } } } }] }));
  };
  const res = await MicroEngine.fetchStationData(47.27, 11.39, { elevation: 580 }, false, 'AT');
  assert.match(requested, /parameters=TL,RR,RRM,FF,FFX&/);
  assert.equal(res.current.temperature, 3.4);
  assert.equal(res.current.wind_gusts_10m, 36);
});

test('thunderstorm risk comes from the forecast only and never contains strikes', () => {
  const now = Date.parse('2026-07-01T12:00:00Z');
  const time = Array.from({ length: 24 }, (_, i) => `2026-07-01T${String(i).padStart(2, '0')}:00`);
  const at = (codes, cape) => MicroEngine.computeThunderstormRisk({
    utc_offset_seconds: 0,
    current: { weather_code: codes[12] },
    hourly: { time, weather_code: codes, cape: time.map(() => cape) }
  }, now);
  const calm = time.map(() => 1);
  assert.deepEqual(at(calm, 100), { level: 'none', activeNow: false, expected: false, maxCape: 100 });
  assert.equal(at(calm, 1200).level, 'elevated');
  assert.equal(at(calm.map((c, i) => (i === 14 ? 95 : c)), 0).level, 'expected');
  assert.equal(at(calm.map((c, i) => (i === 12 ? 96 : c)), 0).level, 'active');
  assert.equal(at(calm.map((c, i) => (i === 2 ? 95 : c)), 0).level, 'none', 'past storm');
  assert.equal(MicroEngine.computeLightningActivity, undefined);
});
