import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTerrarium, pickTileTemplate, shadeRelief } from '../features/map/baseMap.js';
import { estimateUvIndex } from '../core/solarEngine.js';
import { MicroEngine } from '../microEngine.js';
import { clearPersistentHttpCache } from '../httpClient.js';

test('tile template is only accepted from the expected host', () => {
  const ok = 'https://tiles.openfreemap.org/planet/20261217/{z}/{x}/{y}.pbf';
  assert.equal(pickTileTemplate({ tiles: [ok] }), ok);
  for (const bad of [null, {}, { tiles: [] }, { tiles: ['https://example.com/{z}/{x}/{y}.pbf'] }, { tiles: ['http://tiles.openfreemap.org/{z}/{x}/{y}.pbf'] }]) {
    assert.ok(!pickTileTemplate(bad), JSON.stringify(bad));
  }
});

test('terrain heights and relief shading', () => {
  const elev = decodeTerrarium(new Uint8ClampedArray([128, 0, 0, 255, 131, 232, 128, 255]));
  assert.deepEqual([...elev], [0, 1000.5]);
  const flat = shadeRelief(new Float32Array(16).fill(500), 4, 30, 1, 'multiply');
  assert.equal(flat.length, 64);
  assert.equal(new Set(Array.from({ length: 16 }, (_, i) => flat[i * 4])).size, 1, 'flat ground is shaded evenly');
});

test('UV estimate: zero at night, high at noon in summer, lower under clouds', () => {
  assert.equal(estimateUvIndex(Date.parse('2026-06-21T23:00:00Z'), 47.4, 10.3), 0);
  const noon = estimateUvIndex(Date.parse('2026-06-21T11:20:00Z'), 47.4, 10.3);
  assert.ok(noon > 6 && noon < 10, String(noon));
  assert.ok(estimateUvIndex(Date.parse('2026-06-21T11:20:00Z'), 47.4, 10.3, 0, 100) < noon);
});

test('fallback forecast skips hours without core values instead of inventing them', async () => {
  const realFetch = globalThis.fetch;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const weather = Array.from({ length: 240 }, (_, i) => ({
    timestamp: new Date(start.getTime() + i * 3600000).toISOString(), source_id: 1, temperature: 5, precipitation: 0, cloud_cover: 50,
    wind_speed: 10, wind_direction: 90, pressure_msl: i >= 10 && i < 13 ? null : 1000, relative_humidity: 80, dew_point: 2, visibility: null, wind_gust_speed: 20
  }));
  clearPersistentHttpCache();
  globalThis.fetch = async (url) => (String(url).includes('brightsky.dev/weather')
    ? new Response(JSON.stringify({ weather, sources: [{ id: 1, height: 500 }] }))
    : new Response('{}', { status: 404 }));
  try {
    const res = await MicroEngine.fetchFallbackForecastMultiProvider(47.7, 10.3, { elevation: 500 });
    const data = res.weatherData || res;
    assert.ok(data.hourly.pressure_msl.every((p) => p === 1000), 'no default pressure of 1013');
    assert.ok(data.hourly.wind_direction_10m.every((d) => d === 90));
    assert.ok(data.hourly.visibility.every((v) => v === null), 'missing visibility stays missing');
  } finally { globalThis.fetch = realFetch; }
});
