import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MicroEngine } from '../microEngine.js';

test('station registry only lists networks whose measurements are fetched', () => {
  const networks = new Set(MicroEngine.STATION_REGISTRY.map((s) => s.network));
  assert.deepEqual([...networks].sort(), ['DWD', 'ZAMG']);
  const ids = Object.fromEntries(MicroEngine.STATION_REGISTRY.filter((s) => s.zamgId).map((s) => [s.name, s.zamgId]));
  assert.equal(ids['Kitzbühel'], '11279');
  assert.equal(ids['Rudolfshütte / Weißsee'], '11138');
  assert.equal(new Set(Object.values(ids)).size, Object.values(ids).length);
});

test('a failing station service never returns model data as a station', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => String(url).includes('open-meteo')
    ? new Response(JSON.stringify({ current: { temperature_2m: 5 } }))
    : new Response('{}', { status: 404 });
  try {
    assert.equal(await MicroEngine.fetchStationData(47.45, 12.39, { elevation: 772 }, false, 'AT', { forceRefresh: true }), null);
  } finally { globalThis.fetch = orig; }
});

test('webcams are links without embedded images', () => {
  for (const place of ['Zugspitze', 'Grünten', 'Zermatt', 'Innsbruck', 'Irgendwo']) {
    const cams = MicroEngine.getMountainWebcams(place);
    assert.ok(cams.length > 0, place);
    for (const cam of cams) {
      assert.match(cam.streamUrl, /^https:\/\//);
      assert.deepEqual(Object.keys(cam).filter((k) => /thumb|highres/i.test(k)), []);
    }
  }
});

test('user-facing pages name no unused data services or false claims', () => {
  for (const file of ['index.html', 'privacy.html', 'support.html', 'manifest.json']) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /Esri|arcgis|RainViewer|Blitzortung|LAWIS|ARPAV|10m[- ]DEM|garantiert 100|Developer Account/i, file);
  }
});

test('without an official bulletin the report contains no danger level of its own', () => {
  const time = Array.from({ length: 48 }, (_, i) => new Date(Date.now() + (i - 12) * 3600000).toISOString().slice(0, 16));
  const fill = (v) => time.map(() => v);
  const hourly = { time, temperature_2m: fill(-8), snowfall: fill(4), snow_depth: fill(2), wind_speed_10m: fill(60), wind_gusts_10m: fill(95), wind_direction_10m: fill(270), precipitation: fill(3), freezing_level_height: fill(700), cloud_cover: fill(100), relative_humidity_2m: fill(95), weather_code: fill(75) };
  const av = MicroEngine.computeAvalancheReport(47.42, 10.34, 2224, { hourly, current: {}, daily: {} }, null);
  assert.equal(av.isOfficialBulletin, false);
  for (const key of ['dangerLevel', 'morningDangerLevel', 'afternoonDangerLevel', 'criticalElevation']) assert.equal(av[key], null, key);
  assert.deepEqual([av.problems, av.criticalAspects], [[], []]);
  assert.match(av.dangerTitle, /Kein amtlicher/);
  assert.match(av.serviceLink.url, /^https:/);
});
