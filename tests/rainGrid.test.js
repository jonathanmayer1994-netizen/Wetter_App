import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { openNetcdf } = await import('../core/netcdf.js');
const { NO_RAIN_VALUE, RAIN_RASTER, readRainFile } = await import('../features/map/rainFile.js');
const { RainRaster, rainUrl, rasterWindow, sampleRain } = await import('../features/map/rainGrid.js');
const { modelRate, precipitationAt } = await import('../features/map/precipLayer.js');
const { precipTier, solidTier } = await import('../features/map/precipColors.js');
const { sampleLayer } = await import('../features/map/pointGrid.js');
const { VIEW_POINTS, rememberLoad, viewPoints } = await import('../features/map/modelGrid.js');

let net = null;
afterEach(() => { net?.restore(); net = null; });
const HOUR = 60 * 60 * 1000;
const near = (value, expected, tolerance) => assert.ok(Math.abs(value - expected) <= tolerance, `${value} statt ${expected}`);

// --- Datei des Dienstes ---

// Echter Abruf vom 28.12.2026: GeoSphere Austria, CC BY 4.0, 47,4 bis 47,6° Nord, 10,2 bis 10,45° Ost, 12 bis 16 Uhr UTC
const bytes = readFileSync(new URL('./fixtures/rain-1km.nc', import.meta.url));
const buffer = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);

test('eine echte Datei wird Zahl für Zahl richtig gelesen', () => {
  const file = openNetcdf(buffer());
  const { shape, data } = file.read('tp');
  assert.deepEqual(shape, [5, 22, 19]);
  // Vergleichswerte aus h5py
  const sums = [0, 1, 2, 3, 4].map((hour) => data.subarray(hour * 418, (hour + 1) * 418).reduce((a, v) => a + Number(v), 0));
  assert.deepEqual(sums, [245951, 196822, 225963, 318705, 274716]);
  assert.deepEqual([...data.filter((_, i) => i % 418 === 5)], [886, 781, 832, 1105, 974]);
  near(file.read('lat').data[0], 47.403, 1e-9);
  assert.throws(() => file.read('gibt-es-nicht'), /fehlt/);
  assert.throws(() => openNetcdf(new ArrayBuffer(100)), /Keine NetCDF/);
  assert.throws(() => openNetcdf(buffer().slice(0, 20000)).read('tp'), 'eine abgebrochene Übertragung ergibt keine Zahlen');
});

test('jeder Wert ist die Menge der Stunde, die zu seinem Zeitpunkt endet', () => {
  const rain = readRainFile(buffer());
  assert.deepEqual([rain.row0, rain.col0, rain.rows, rain.cols, rain.hours], [489, 383, 22, 19, 5]);
  assert.equal(new Date(rain.startMs).toISOString(), '2026-12-28T11:00:00.000Z', 'die Menge von 12 Uhr beginnt um 11 Uhr');
  // Die Mengen sind nicht aufsummiert: Von 12 auf 13 Uhr sinken sie, eine Differenz wäre falsch
  assert.deepEqual([0, 1, 2, 3, 4].map((hour) => rain.rates[hour * 418 + 5]), [89, 78, 83, 111, 97]);
});

// --- Felder laden ---

const bounds = { south: 47.45, north: 47.55, west: 10.25, east: 10.4 };

/** Antwort des Dienstes, schon gelesen: überall `rateOf(Beginn der Stunde)` in 0,01 mm/h */
function answerFor(url, rateOf) {
  const query = new URL(url).searchParams;
  const [south, west, north, east] = query.get('bbox').split(',').map(Number);
  const cellsIn = (from, to, start, step, count) => Array.from({ length: count }, (_, i) => i).filter((i) => start + i * step >= from && start + i * step <= to);
  const rows = cellsIn(south, north, RAIN_RASTER.lat0, RAIN_RASTER.latStep, RAIN_RASTER.rows);
  const cols = cellsIn(west, east, RAIN_RASTER.lon0, RAIN_RASTER.lonStep, RAIN_RASTER.cols);
  const [first, last] = ['start', 'end'].map((key) => Date.parse(`${query.get(key)}:00Z`));
  const hours = (last - first) / HOUR + 1;
  const size = rows.length * cols.length;
  return {
    row0: rows[0], col0: cols[0], rows: rows.length, cols: cols.length, hours, startMs: first - HOUR,
    rates: Uint16Array.from({ length: hours * size }, (_, i) => rateOf(first - HOUR + Math.floor(i / size) * HOUR))
  };
}

function rasterWith(rateOf) {
  const queue = [];
  net = mockFetch([['nwp-v2-1h-1km', (url) => { queue.push(url); return {}; }]]);
  return new RainRaster(async () => answerFor(queue.shift(), rateOf));
}

/** Wartet, bis der Reihe nach alle Stunden da sind. */
async function loadAll(raster, area, ms) {
  raster.wanted = { bounds: area, ms };
  await raster.load();
  while (raster.isLoading) await new Promise((resolve) => { setImmediate(resolve); });
}

test('geladen wird erst um die Zeit der Leiste, dann der Rest, und nichts doppelt', async () => {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const raster = rasterWith((ms) => (ms === now + 5 * HOUR ? 240 : 0));
  await loadAll(raster, bounds, now + 5 * HOUR);
  assert.equal(net.calls.length, 2, 'die nächsten Stunden, dann alle übrigen');
  const start = new URL(net.calls[0]).searchParams.get('start');
  assert.equal(Date.parse(`${start}:00Z`), now + 5 * HOUR, 'die Stunde vor der Leiste endet zu diesem Zeitpunkt');
  assert.ok(raster.hasDataFor(bounds));
  const rateAt = (ms) => sampleRain(raster.windowAt(ms, bounds), 47.5, 10.3);
  assert.deepEqual([rateAt(now + 5 * HOUR), rateAt(now + 5.9 * HOUR), rateAt(now + 6 * HOUR), rateAt(now + 4 * HOUR)], [2.4, 2.4, 0, 0], 'der Wert gilt ab Beginn seiner Stunde');
  assert.equal(raster.storedValues, 64 * 64 * new Set([...raster.tiles.keys()].map((key) => key.slice(0, key.lastIndexOf(':')))).size, 'trockene Stunden brauchen keinen Speicher');

  await loadAll(raster, bounds, now + 20 * HOUR);
  assert.equal(net.calls.length, 2, 'alles schon da');
  await loadAll(raster, { ...bounds, east: 11.6 }, now);
  const west = Number(new URL(net.calls[2]).searchParams.get('bbox').split(',')[1]);
  assert.ok(west > 10.4, 'beim Verschieben kommt nur der neue Teil dazu');
});

test('außerhalb des Rasters wird nichts abgefragt, nach einem Ausfall wartet die Karte', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const raster = rasterWith(() => 0);
  await loadAll(raster, { south: 6, north: 8, west: 80, east: 82 }, Date.now());
  assert.equal(net.calls.length, 0);
  assert.equal(raster.windowAt(Date.now(), { south: 6, north: 8, west: 80, east: 82 }), null);
  net.restore();
  net = mockFetch([['nwp-v2-1h-1km', 503]]);
  await loadAll(raster, bounds, Date.now());
  await loadAll(raster, bounds, Date.now());
  assert.deepEqual([net.calls.length, raster.windowAt(Date.now(), bounds), raster.hasDataFor(bounds)], [1, null, false]);
});

test('gesendet werden nur Grenzen ganzer Felder, nie der genaue Ausschnitt', async () => {
  const raster = rasterWith(() => 0);
  await loadAll(raster, bounds, Date.now());
  await loadAll(raster, { south: 47.4567, north: 47.5432, west: 10.2612, east: 10.3987 }, Date.now());
  assert.equal(net.calls.length, 2, 'ein anderer Ausschnitt im selben Feld fragt nicht neu');
  const [south, , north] = new URL(net.calls[0]).searchParams.get('bbox').split(',').map(Number);
  near((north - south) / RAIN_RASTER.latStep % 64, 63 + 2 / 3, 0.2);
  assert.match(rainUrl({ row0: 0, row1: 1, col0: 0, col1: 1 }, 0, HOUR), /bbox=42\.999,5\.027,43\.014,5\.050&.*start=1970-01-01T01:00&end=1970-01-01T01:00$/);
});

test('fehlt eine Angabe, bleibt die Stelle ohne Wert statt trocken', () => {
  const window = { row0: 10, col0: 10, rows: 2, cols: 3, values: Uint16Array.from([100, 200, NO_RAIN_VALUE, 100, 200, 0]) };
  const at = (row, col) => sampleRain(window, RAIN_RASTER.lat0 + row * RAIN_RASTER.latStep, RAIN_RASTER.lon0 + col * RAIN_RASTER.lonStep);
  near(at(10.5, 10.5), 1.5, 1e-6);
  assert.ok(Number.isNaN(at(10.5, 11.5)) && Number.isNaN(at(9, 10)));
  assert.equal(rasterWindow({ south: 60, north: 61, west: 10, east: 11 }), null);
});

// --- Zusammenspiel mit dem Modellgitter ---

const flat = (value) => ({ lattice: { step: 4, lonStep: 8, row0: 10, col0: 0, rows: 4, cols: 4 }, points: [], layers: { rate: new Float32Array(16).fill(value), elevation: new Float32Array(16), seaWetBulb: new Float32Array(16).fill(8) } });

test('im 1-km-Raster zählt das Raster, an seinem Rand geht es ohne Kante in das Modell über', () => {
  const whole = { row0: 0, col0: 0, rows: RAIN_RASTER.rows, cols: RAIN_RASTER.cols, values: new Uint16Array(RAIN_RASTER.rows * RAIN_RASTER.cols).fill(400) };
  const at = (lat, lon) => precipitationAt(lat, lon, { a: { radarPath: '', field: /** @type {any} */ (flat(2)), rain: whole } }, 0);
  assert.deepEqual([at(47.5, 10.3).rate, at(47.5, 10.3).source], [4, 'raster']);
  assert.deepEqual([at(47.5, 23.5).rate, at(47.5, 23.5).source], [2, 'model']);
  const east = RAIN_RASTER.lon0 + (RAIN_RASTER.cols - 1) * RAIN_RASTER.lonStep;
  const steps = [0.5, 0.3, 0.2, 0.1, 0.001].map((distance) => at(47.5, east - distance).rate);
  assert.ok(steps.every((rate, i) => rate >= 2 && rate <= 4 && (i === 0 || rate <= steps[i - 1])) && steps[0] === 4 && steps[4] < 2.1, steps.join());
});

test('die kleinste Menge des Modells liegt nicht auf der Grenze zum Trockenen', () => {
  assert.deepEqual([modelRate(0), modelRate(0.05), modelRate(0.2), modelRate(4)].map((v) => Math.round(v * 1000) / 1000), [0, 0.1, 0.2, 4]);
  assert.equal(precipTier(modelRate(0.049)), 0);
  assert.equal(modelRate(0.1).toFixed(1), '0.1');
  assert.ok(Number.isNaN(modelRate(NaN)));
  for (let v = 0; v < 0.3; v += 0.01) assert.ok(modelRate(v + 0.01) > modelRate(v), 'steigt immer');
});

test('ein einzelner nasser Gitterpunkt wird rund statt eckig und bleibt so hoch, wie er ist', () => {
  const values = new Float32Array(25);
  values[12] = 4;
  const field = /** @type {any} */ ({ lattice: { step: 1, lonStep: 1, row0: 45, col0: 8, rows: 5, cols: 5 }, points: [], layers: { rate: values } });
  const at = (lat, lon) => sampleLayer(field, 'rate', lat, lon);
  assert.equal(at(47, 10), 4);
  const [straight, diagonal] = [at(47, 10.5), at(47 + Math.SQRT1_2 / 2, 10 + Math.SQRT1_2 / 2)];
  assert.ok(diagonal / straight > 0.85, `in der Raute wäre es deutlich weniger: ${diagonal} und ${straight}`);
  for (let lat = 45; lat <= 49; lat += 0.13) for (let lon = 8; lon <= 12; lon += 0.13) assert.ok(at(lat, lon) >= 0 && at(lat, lon) <= 4);
});

test('Flächen aus einem Zug gibt es nur ohne Grenze dazwischen', () => {
  assert.deepEqual(solidTier(1, 2, 0, 0.03, 0.01), [1, 1]);
  assert.deepEqual(solidTier(3, 4, 0.9, 1, 0.01), [2, 3]);
  for (const mixed of [[0, 1, 0, 0], [2, 3, 0, 0], [1, 2, 0.1, 0.5], [0, 0, 0, 0]]) assert.equal(solidTier(mixed[0], mixed[1], mixed[2], mixed[3], 0.01), null, mixed.join());
});

test('das Modellgitter wird gröber, wenn das Budget der freien Abrufe verbraucht ist', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const [inside, outside] = [bounds, { south: 6, north: 8, west: 80, east: 82 }];
  localStorage.clear();
  assert.deepEqual([viewPoints(inside, now), viewPoints(outside, now)], [VIEW_POINTS.usual, VIEW_POINTS.rain], 'im 1-km-Raster reichen weniger Punkte');
  for (let i = 0; i < 6; i++) rememberLoad(240, now);
  assert.equal(viewPoints(outside, now), VIEW_POINTS.few);
  assert.equal(viewPoints(outside, now + 1.1 * HOUR), VIEW_POINTS.rain, 'nach einer Stunde wieder fein');
  localStorage.setItem('bw_map_points_v1', '{"kaputt":');
  assert.equal(viewPoints(outside, now + 3 * HOUR), VIEW_POINTS.rain, 'ein kaputter Speicher stört nicht');
  localStorage.clear();
});
