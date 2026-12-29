import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { inflateZlib } from '../core/inflate.js';
import {
  RADAR_COLS, RADAR_ROWS, buildRadarUrl, closestRadarFrame, decodeRadarFrame, isInRadarCoverage, latLonToRadarGrid, parseRadarResponse
} from '../core/dwdRadar.js';
import { fetchRainRadar, parsePointRadar, radarRateAt } from '../core/rainRadar.js';
import { DwdRadarStore } from '../features/map/dwdRadarStore.js';
import { latToNormY, lonToNormX } from '../features/map/mapMercator.js';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
const { carrySampler, carryShare, isCarryFrame, radarCarryAt } = await import('../features/map/radarCarry.js');
const { buildRainMoment } = await import('../features/map/rainField.js');
const { PACK_D2 } = await import('../features/map/rainPackSource.js');
const { rainSampler } = await import('../features/map/rainSampler.js');
const { ICON_D2 } = await import('../features/map/rainSources.js');

test('das eigene Entpacken liefert dasselbe wie zlib und erkennt kaputte Daten', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const samples = [
    Buffer.alloc(0), Buffer.from('a'), Buffer.alloc(100000),
    Buffer.from('Schneefallgrenze '.repeat(3000)),
    Buffer.from(Array.from({ length: 200000 }, () => Math.floor(random() * 256))),
    Buffer.from(Array.from({ length: 200000 }, () => (random() < 0.9 ? 0 : Math.floor(random() * 30))))
  ];
  const ways = [{ level: 0 }, { level: 1 }, { level: 9 }, { strategy: zlib.constants.Z_FIXED }, { strategy: zlib.constants.Z_HUFFMAN_ONLY }];
  for (const sample of samples) {
    for (const way of ways) {
      assert.ok(Buffer.from(inflateZlib(zlib.deflateSync(sample, way), sample.length)).equals(sample), `${sample.length} ${JSON.stringify(way)}`);
    }
  }
  const whole = zlib.deflateSync(samples[3]);
  assert.throws(() => inflateZlib(whole.subarray(0, whole.length >> 1), samples[3].length));
  assert.throws(() => inflateZlib(whole, samples[3].length - 1));
  assert.throws(() => inflateZlib(new Uint8Array(20), 10));
});

test('das Raster trifft die vom DWD genannten Eckpunkte', () => {
  const corners = [
    [55.86208711, 1.463301510, -0.5, -0.5], [55.84543856, 18.73161645, 1099.5, -0.5],
    [45.68460578, 16.58086935, 1099.5, 1199.5], [45.69642538, 3.566994635, -0.5, 1199.5]
  ];
  for (const [lat, lon, col, row] of corners) {
    const g = latLonToRadarGrid(lat, lon);
    assert.ok(Math.abs(g.col - col) < 0.01 && Math.abs(g.row - row) < 0.01, `${lat}, ${lon}: ${g.col}, ${g.row}`);
  }
});

test('die Abdeckung reicht über Deutschland und den Rand, nicht bis in die Südalpen', () => {
  for (const [name, lat, lon] of [['Kempten', 47.73, 10.32], ['Berlin', 52.52, 13.4], ['Innsbruck', 47.27, 11.39], ['Hamburg', 53.55, 10]]) {
    assert.equal(isInRadarCoverage(lat, lon), true, name);
  }
  for (const [name, lat, lon] of [['Cortina', 46.54, 12.14], ['Wien', 48.2, 16.37], ['Genf', 46.2, 6.14], ['New York', 40.7, -74]]) {
    assert.equal(isInRadarCoverage(lat, lon), false, name);
  }
  assert.equal(isInRadarCoverage(NaN, 10), false);
});

/** Gepacktes Radarbild mit Werten (0,01 mm je 5 Minuten) an einzelnen Orten */
function frameWith(points, reach = 2) {
  const raw = new Uint16Array(RADAR_COLS * RADAR_ROWS);
  for (const [lat, lon, value] of points) {
    const g = latLonToRadarGrid(lat, lon);
    for (let dr = -reach; dr <= reach; dr++) for (let dc = -reach; dc <= reach; dc++) raw[(Math.round(g.row) + dr) * RADAR_COLS + Math.round(g.col) + dc] = value;
  }
  return zlib.deflateSync(Buffer.from(raw.buffer)).toString('base64');
}

test('Radar der Karte: mm je Stunde, trocken ist 0 und ohne Radar gibt es keinen Wert', async () => {
  const data = frameWith([[47.73, 10.32, 50], [52.52, 13.4, 500], [46.54, 12.14, 50]]);
  assert.equal(decodeRadarFrame(data).length, RADAR_COLS * RADAR_ROWS);
  DwdRadarStore.setFrames([{ path: 'p', data }]);
  assert.ok(Number.isNaN(DwdRadarStore.rateAt(47.73, 10.32, 'p')), 'noch nicht entpackt');
  await new Promise((resolve) => DwdRadarStore.setOnReady(resolve));

  const rates = [[47.73, 10.32, 6], [52.52, 13.4, 60], [50.1, 8.7, 0]];
  for (const [lat, lon, rate] of rates) assert.ok(Math.abs(DwdRadarStore.rateAt(lat, lon, 'p') - rate) < 0.01, `${lat}, ${lon}`);
  assert.ok(Number.isNaN(DwdRadarStore.rateAt(46.54, 12.14, 'p')), 'außerhalb zählt auch ein gelieferter Wert nicht');
  assert.ok(Number.isNaN(DwdRadarStore.rateAt(47.73, 10.32, 'unbekannt')));

  const view = DwdRadarStore.prepareView('p', lonToNormX(5.5), lonToNormX(15.5), latToNormY(55.5), latToNormY(46.5));
  for (const [lat, lon, rate] of rates) assert.ok(Math.abs(DwdRadarStore.rateInView(view, lonToNormX(lon), latToNormY(lat)) - rate) < 0.01, `Ausschnitt ${lat}, ${lon}`);
  assert.equal(DwdRadarStore.prepareView('unbekannt', 0, 1, 0, 1), null);
});

test('ein kaputtes Radarbild wird übergangen, das nächste trotzdem entpackt', async (t) => {
  t.mock.method(console, 'warn', () => {});
  DwdRadarStore.setFrames([{ path: 'kaputt', data: 'AAAA' }, { path: 'gut', data: frameWith([[47.73, 10.32, 10]]) }]);
  DwdRadarStore.request('kaputt');
  DwdRadarStore.request('gut');
  assert.equal(await new Promise((resolve) => DwdRadarStore.setOnReady(resolve)), 'gut');
  assert.equal(DwdRadarStore.request('kaputt'), false);
  assert.ok(Math.abs(DwdRadarStore.rateAt(47.73, 10.32, 'gut') - 1.2) < 0.01);
});

test('nach dem Ende der Radar-Vorhersage zieht ihr letztes Bild weiter und verliert an Gewicht', async () => {
  const HOUR = 60 * 60 * 1000;
  const endMs = Date.parse('2026-12-28T12:00:00Z');
  // Ein Regengebiet zieht in einer Stunde um 0,6 Längengrade nach Osten
  const frame = (path, timeMs, lon) => ({ path, timeMs, isNowcast: true, data: frameWith([[51, lon, 50]], 25) });
  DwdRadarStore.setFrames([frame('vorher', endMs - HOUR, 9), frame('zuletzt', endMs, 9.6)]);
  assert.equal(radarCarryAt(endMs + HOUR), null, 'noch nicht entpackt');
  await new Promise((resolve) => { DwdRadarStore.setOnReady((path) => { if (path === 'vorher') resolve(undefined); }); });

  const carry = radarCarryAt(endMs + HOUR);
  const rateAt = carrySampler(carry, [51, 60], [9, 10.2, 11.5], new Map());
  assert.ok(Math.abs(rateAt(0, 1) - 6) < 0.05, `eine Stunde weiter: ${rateAt(0, 1)}`);
  assert.equal(rateAt(0, 0), 0, 'an der alten Stelle ist es trocken');
  assert.ok(Number.isNaN(rateAt(1, 1)), 'ohne Radar kein Wert');
  assert.ok(isCarryFrame('zuletzt', endMs + HOUR) && !isCarryFrame('zuletzt', endMs + 4 * HOUR) && !isCarryFrame('anderes', endMs + HOUR));
  assert.equal(radarCarryAt(endMs - HOUR), null, 'vorher gilt das Radar selbst');
  assert.equal(radarCarryAt(endMs + 3 * HOUR), null);
  assert.equal(carryShare(0), 1);
  assert.ok(carryShare(0.25) > carryShare(1) && carryShare(1) > carryShare(2.4) && carryShare(2.4) < 0.1 && carryShare(2.7) === 0);

  // Das Raster des Modells ist trocken: Der Regen kommt allein aus dem Radarbild
  const { rows, cols } = ICON_D2.raster;
  const dry = { source: ICON_D2, now: { row0: 0, col0: 0, rows, cols, values: new Uint16Array(rows * cols) }, next: null, part: 0, startMs: endMs + HOUR };
  const sampler = rainSampler({ layers: [dry], motion: null, carry }, [51], [10.2]);
  assert.ok(Math.abs(sampler.rateAt(0, 0) - 6 * carry.share) < 0.05 && sampler.hasRadar);
  const alone = rainSampler({ layers: [], motion: null, carry }, [51], [10.2]);
  assert.ok(Math.abs(alone.rateAt(0, 0) - 6) < 0.05 && alone.coverage === carry.share, 'solange die Raster laden, steht nicht nichts da');

  // Mit den 15-Minuten-Läufen behält der Schauer seine Stärke, solange das Radarbild überwiegt, und er steht nicht zweimal da
  const early = radarCarryAt(endMs + 0.5 * HOUR);
  const shower = { ...dry.now, values: new Uint16Array(rows * cols) };
  const [row, col] = [Math.round((52.2 - ICON_D2.raster.lat0) / 0.02), Math.round((10.8 - ICON_D2.raster.lon0) / 0.03)];
  for (let r = row - 2; r <= row + 2; r++) shower.values.fill(300, r * cols + col - 2, r * cols + col + 3);
  const area = { south: 50.5, north: 52.5, west: 9, east: 11 };
  const layer = { source: PACK_D2, now: shower, next: null, part: 0, startMs: endMs + 0.375 * HOUR };
  const sharp = rainSampler(buildRainMoment([layer], area, early), [51, 52.2], [9.9, 10.8]);
  assert.ok(sharp.rateAt(0, 0) > 5.4, `statt ${6 * early.share}: ${sharp.rateAt(0, 0)}`);
  const sum = sharp.rateAt(1, 1);
  assert.ok(sum >= 0 && sum <= 3.2, `ein Schauer nur im Modell wird nie stärker als dort: ${sum}`);

  DwdRadarStore.setFrames([]);
  assert.equal(radarCarryAt(endMs + HOUR), null, 'nach einem Ausfall des Radars');
});

test('Messung und Radarvorhersage bleiben getrennt und gelten nur für ihren Zeitpunkt', () => {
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

// --- Regen am Ort ---

const RUN = Date.parse('2026-07-01T12:00:00Z');
const MINUTE = 60 * 1000;

/** Antwort für einen Ort: Messung bis zum Lauf, danach Vorhersage; `raw(minuten)` in 0,01 mm je 5 Minuten */
const pointAnswer = (raw, from = -60, to = 120) => ({
  latlon_position: { x: 1.2, y: 0.9 },
  radar: Array.from({ length: (to - from) / 5 + 1 }, (_, i) => from + i * 5).map((minutes) => ({
    timestamp: new Date(RUN + minutes * MINUTE).toISOString(),
    source: `RADOLAN::RV::${new Date(RUN).toISOString()}`,
    precipitation_5: [[0, 0, 0], [0, raw(minutes), 0], [0, 0, 0]]
  }))
});

test('Radar am Ort: Messung und Vorhersage in mm je Stunde', () => {
  const radar = parsePointRadar(pointAnswer((minutes) => (minutes > 0 && minutes <= 30 ? 25 : 0)), RUN + 8 * MINUTE);
  assert.equal(radar.steps.length, 37);
  assert.deepEqual([radar.steps[12].isForecast, radar.steps[13].isForecast], [false, true]);
  assert.equal(radarRateAt(radar, RUN + 10 * MINUTE), 3, '0,25 mm in 5 Minuten sind 3 mm/h');
  assert.equal(radarRateAt(radar, RUN), 0);
  assert.equal(radarRateAt(radar, RUN + 4 * 60 * MINUTE), null);
  assert.equal(radarRateAt(null, RUN), null);
});

test('ein alter oder lückenhafter Radarlauf gilt nicht', () => {
  assert.equal(parsePointRadar(pointAnswer(() => 0), RUN + 26 * MINUTE), null, 'älter als 25 Minuten');
  assert.equal(parsePointRadar(pointAnswer(() => null), RUN), null);
  assert.equal(parsePointRadar(pointAnswer(() => 0, -10, 10), RUN), null, 'weniger als sechs Schritte');
  assert.equal(parsePointRadar({ radar: [] }, RUN), null);
  assert.equal(parsePointRadar(null, RUN), null);
});

test('Radar wird nur dort abgefragt, wo es misst, und mit gerundeter Position', async () => {
  const web = mockFetch([['brightsky', pointAnswer(() => 0)]]);
  try {
    assert.equal(await fetchRainRadar({ lat: 48.2, lon: 16.37 }, { nowMs: RUN }), null);
    assert.equal(web.calls.length, 0);
    assert.equal((await fetchRainRadar({ lat: 47.7265123, lon: 10.3139456 }, { nowMs: RUN + 2 * MINUTE })).runMs, RUN);
    assert.match(String(web.calls[0]), /lat=47\.727&lon=10\.314&distance=1000&format=plain&date=2026-07-01T10:55Z&last_date=2026-07-01T14:05Z$/);
  } finally {
    web.restore();
  }
});
