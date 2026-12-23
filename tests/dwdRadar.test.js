import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { inflateZlib } from '../core/inflate.js';
import {
  RADAR_COLS, RADAR_ROWS, buildRadarUrl, closestRadarFrame, decodeRadarFrame,
  isInRadarCoverage, latLonToRadarGrid, parseRadarResponse
} from '../core/dwdRadar.js';
import { DwdRadarStore } from '../features/map/dwdRadarStore.js';

test('inflate matches zlib for stored, fixed and dynamic blocks', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const samples = [
    Buffer.alloc(0), Buffer.from('a'), Buffer.alloc(100000),
    Buffer.from('Schneefallgrenze '.repeat(3000)),
    Buffer.from(Array.from({ length: 200000 }, () => Math.floor(rnd() * 256))),
    Buffer.from(Array.from({ length: 200000 }, () => (rnd() < 0.9 ? 0 : Math.floor(rnd() * 30))))
  ];
  for (const s of samples) {
    for (const opts of [{ level: 0 }, { level: 1 }, { level: 9 }, { strategy: zlib.constants.Z_FIXED }, { strategy: zlib.constants.Z_HUFFMAN_ONLY }]) {
      assert.ok(Buffer.from(inflateZlib(zlib.deflateSync(s, opts), s.length)).equals(s), `${s.length} ${JSON.stringify(opts)}`);
    }
  }
  const ok = zlib.deflateSync(samples[3]);
  assert.throws(() => inflateZlib(ok.subarray(0, ok.length >> 1), samples[3].length));
  assert.throws(() => inflateZlib(ok, samples[3].length - 1));
  assert.throws(() => inflateZlib(new Uint8Array(20), 10));
});

test('projection reproduces the documented corners of the DWD grid', () => {
  const corners = [
    [55.86208711, 1.463301510, -0.5, -0.5], [55.84543856, 18.73161645, 1099.5, -0.5],
    [45.68460578, 16.58086935, 1099.5, 1199.5], [45.69642538, 3.566994635, -0.5, 1199.5]
  ];
  for (const [lat, lon, col, row] of corners) {
    const g = latLonToRadarGrid(lat, lon);
    assert.ok(Math.abs(g.col - col) < 0.01 && Math.abs(g.row - row) < 0.01, `${lat},${lon} -> ${g.col},${g.row}`);
  }
});

test('coverage includes Germany and its rim but not the southern Alps', () => {
  for (const [name, lat, lon] of [['Kempten', 47.73, 10.32], ['Berlin', 52.52, 13.4], ['Innsbruck', 47.27, 11.39], ['Hamburg', 53.55, 10]]) {
    assert.equal(isInRadarCoverage(lat, lon), true, name);
  }
  for (const [name, lat, lon] of [['Cortina', 46.54, 12.14], ['Wien', 48.2, 16.37], ['Genf', 46.2, 6.14], ['New York', 40.7, -74]]) {
    assert.equal(isInRadarCoverage(lat, lon), false, name);
  }
});

function frameWith(points) {
  const raw = new Uint16Array(RADAR_COLS * RADAR_ROWS);
  for (const [lat, lon, v] of points) {
    const g = latLonToRadarGrid(lat, lon);
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) raw[(Math.round(g.row) + dr) * RADAR_COLS + Math.round(g.col) + dc] = v;
  }
  return zlib.deflateSync(Buffer.from(raw.buffer)).toString('base64');
}

test('store returns rates in mm/h, "no data" outside coverage and nothing before decoding', async () => {
  const data = frameWith([[47.73, 10.32, 50], [52.52, 13.4, 500], [46.54, 12.14, 50]]);
  assert.equal(decodeRadarFrame(data).length, RADAR_COLS * RADAR_ROWS);
  DwdRadarStore.setFrames([{ path: 'p', data }]);
  assert.equal(DwdRadarStore.sampleAtLatLon(47.73, 10.32, 'p').hasTile, false);
  await new Promise((resolve) => DwdRadarStore.setOnReady(resolve));

  assert.ok(Math.abs(DwdRadarStore.sampleAtLatLon(47.73, 10.32, 'p').rateMmH - 6) < 0.01, '0.5 mm / 5 min = 6 mm/h');
  assert.ok(Math.abs(DwdRadarStore.sampleAtLatLon(52.52, 13.4, 'p').rateMmH - 60) < 0.01);
  assert.deepEqual(DwdRadarStore.sampleAtLatLon(50.1, 8.7, 'p'), { hasTile: true, rateMmH: 0, rvSnowMask: 0, dbz: 0 });
  assert.equal(DwdRadarStore.sampleAtLatLon(46.54, 12.14, 'p').hasTile, false);

  const nw = DwdRadarStore.latLonToNormXY(55.5, 5.5);
  const se = DwdRadarStore.latLonToNormXY(46.5, 15.5);
  const m = DwdRadarStore.buildViewportTileMatrix('p', nw.nx, se.nx, nw.ny, se.ny);
  for (const [lat, lon, mm] of [[47.73, 10.32, 6], [52.52, 13.4, 60], [50.1, 8.7, 0]]) {
    const n = DwdRadarStore.latLonToNormXY(lat, lon);
    assert.ok(Math.abs(DwdRadarStore.sampleAtNormXYWithMatrix(m, n.nx, n.ny).rateMmH - mm) < 0.01, `${lat},${lon}`);
  }
  assert.equal(DwdRadarStore.buildViewportTileMatrix('unknown', 0, 1, 0, 1), null);
});

test('frames keep measurement and nowcast apart and never reach beyond their time', () => {
  const run = '2026-12-23T12:05:00+00:00';
  const frames = parseRadarResponse({ radar: [
    { timestamp: '2026-12-23T12:10:00+00:00', source: `RADARCOMP::RV::${run}`, precipitation_5: 'x' },
    { timestamp: run, source: `RADARCOMP::RV::${run}`, precipitation_5: 'x' },
    { timestamp: 'kaputt', source: 'x', precipitation_5: 'x' }
  ] });
  assert.deepEqual(frames.map((f) => f.isNowcast), [false, true]);
  assert.equal(closestRadarFrame(frames, Date.parse('2026-12-23T12:12:00Z')).isNowcast, true);
  assert.equal(closestRadarFrame(frames, Date.parse('2026-12-23T12:40:00Z')), null);
  assert.deepEqual(parseRadarResponse(null), []);
  assert.match(buildRadarUrl(Date.parse('2026-12-23T12:07:41Z')), /date=2026-12-23T11:00Z&last_date=2026-12-23T14:10Z$/);
});
