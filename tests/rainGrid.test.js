import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { openNetcdf } = await import('../core/netcdf.js');
const { NO_RAIN_VALUE, RAIN_RASTER, readRainFile } = await import('../features/map/rainFile.js');
const { readGeoTiff, readRainImage } = await import('../features/map/rainImage.js');
const { readRainPattern, restorePattern } = await import('../features/map/rainPattern.js');
const { RainRaster, rainAtCell, rasterWindow } = await import('../features/map/rainGrid.js');
const { findMotion, motionAtCell } = await import('../features/map/rainMotion.js');
const { GEOSPHERE, ICON_D2, ICON_EU, geosphereUrl } = await import('../features/map/rainSources.js');
const { RainField, buildRainMoment, hasRainRaster, layerAt } = await import('../features/map/rainField.js');
const { rainSampler } = await import('../features/map/rainSampler.js');
const { modelRate, precipitationAt } = await import('../features/map/precipLayer.js');
const { precipTier, solidTier } = await import('../features/map/precipColors.js');
const { sampleLayer } = await import('../features/map/pointGrid.js');
const { VIEW_POINTS, rememberLoad, viewPoints } = await import('../features/map/modelGrid.js');
const { state } = await import('../core/state.js');

state.map.rangeHours = 48;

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

// Echter Abruf vom 28.12.2026: Deutscher Wetterdienst, ICON-D2-EPS, CC BY 4.0, Lauf 9 Uhr UTC, Stunde bis 17 Uhr UTC
const image = (name) => {
  const file = readFileSync(new URL(`./fixtures/rain-2km-${name}.tif`, import.meta.url));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
};

test('ein echtes GeoTIFF des DWD wird Zahl für Zahl richtig gelesen', () => {
  const { width, height, west, north, lonStep, latStep, values } = readGeoTiff(image('mean'));
  assert.deepEqual([width, height], [30, 30]);
  // Vergleichswerte aus Python
  assert.deepEqual([values[0], values[5 * 30 + 7], values[899]], [0.03131103515625, 0.1358642578125, 0]);
  near(values.reduce((a, v) => a + v, 0), 129.90130615234375, 1e-9);
  [[west, 10.0147031], [north, 47.8099987], [lonStep, 0.02976266], [latStep, -0.02012188]].forEach(([value, expected]) => near(value, expected, 1e-6));
  assert.throws(() => readGeoTiff(new ArrayBuffer(200)), /Keine TIFF/);
  assert.throws(() => readGeoTiff(image('mean').slice(0, 1500)), 'eine abgebrochene Übertragung ergibt keine Zahlen');
});

test('das Bild wird auf das Raster der App umgerechnet, außerhalb gibt es keine Angabe', () => {
  const { raster } = ICON_D2;
  const [row, col] = [Math.round((47.5 - raster.lat0) / raster.latStep), Math.round((10.4 - raster.lon0) / raster.lonStep)];
  const rain = readRainImage(image('mean'), { raster, area: { row0: row, row1: row + 30, col0: col, col1: col + 1 }, startMs: 5 });
  assert.deepEqual([rain.rows, rain.cols, rain.hours, rain.startMs], [31, 2, 1, 5]);
  const { width, west, north, lonStep, latStep, values } = readGeoTiff(image('mean'));
  const [x, y] = [Math.floor((raster.lon0 + col * raster.lonStep - west) / lonStep - 0.5), Math.floor((raster.lat0 + row * raster.latStep - north) / latStep - 0.5)];
  const around = [0, 1, width, width + 1].map((i) => values[y * width + x + i] * 100);
  assert.ok(rain.rates[0] >= Math.min(...around) - 1 && rain.rates[0] <= Math.max(...around) + 1, `${rain.rates[0]} zwischen ${around}`);
  assert.equal(rain.rates.at(-1), NO_RAIN_VALUE, '48,1° Nord liegt außerhalb der Datei');
});

// --- Regenbild aus dem Ensemble ---

const place = (rows, cols, row0 = 0, col0 = 0) => ({ row0, col0, rows, cols });

test('sind sich alle Läufe einig, bleibt das Mittel unverändert', () => {
  const mean = Uint16Array.from({ length: 60 * 60 }, (_, i) => 200 + (i % 7) * 10);
  assert.deepEqual(restorePattern(mean, new Uint16Array(3600).fill(10000), place(60, 60)), mean);
  assert.ok(restorePattern(new Uint16Array(3600), new Uint16Array(3600), place(60, 60)).every((v) => v === 0));
});

test('verstreute Schauer bekommen die Fläche der Läufe zurück, die Menge bleibt', () => {
  // Überall fällt in einem Viertel der Läufe etwas; am meisten entlang einzelner Streifen
  const mean = Uint16Array.from({ length: 96 * 96 }, (_, i) => 5 + Math.round(20 * Math.max(0, Math.sin(i / 96 / 2) * Math.cos((i % 96) / 9)) ** 2));
  const pattern = restorePattern(mean, new Uint16Array(96 * 96).fill(2500), place(96, 96));
  const wetShare = pattern.filter((v) => v > 0).length / pattern.length;
  assert.ok(wetShare > 0.15 && wetShare < 0.35, `nass sind ${wetShare}`);
  const sum = (values) => values.reduce((a, v) => a + v, 0);
  near(sum(pattern) / sum(mean), 1, 0.25);
  assert.ok(Math.max(...pattern) > Math.max(...mean), 'die Schauer sind kräftiger als das verwischte Mittel');
});

test('Nachbarfelder passen ohne Naht aneinander, Lücken bleiben Lücken', () => {
  const at = (r, c) => [Math.round(60 * Math.max(0, Math.sin(r / 7) * Math.cos(c / 5))), Math.round(5000 + 4000 * Math.sin((r + c) / 11))];
  const cut = (row0, col0, size) => restorePattern(...[0, 1].map((k) => Uint16Array.from({ length: size * size }, (_, i) => at(row0 + Math.floor(i / size), col0 + (i % size))[k])), place(size, size, row0, col0));
  const [whole, part] = [cut(0, 0, 150), cut(30, 41, 90)];
  for (let r = 24; r < 66; r++) for (let c = 24; c < 66; c++) assert.equal(part[r * 90 + c], whole[(r + 30) * 150 + c + 41], `${r}/${c}`);
  const mean = new Uint16Array(900).fill(100);
  mean[450] = NO_RAIN_VALUE;
  const pattern = restorePattern(mean, new Uint16Array(900).fill(10000), place(30, 30));
  assert.deepEqual([pattern[450], pattern[451]], [NO_RAIN_VALUE, 100]);
});

// --- Felder laden ---

const bounds = { south: 47.45, north: 47.55, west: 10.25, east: 10.4 };

/** Raster mit fester Antwort: überall `rateOf(Beginn der Stunde)` in 0,01 mm/h */
function rasterWith(rateOf, tasks = []) {
  return new RainRaster({
    ...GEOSPHERE,
    load: async (task, keep) => {
      tasks.push(task);
      const [rows, cols] = [task.area.row1 - task.area.row0 + 1, task.area.col1 - task.area.col0 + 1];
      for (let ms = task.startMs; ms < task.endMs; ms += HOUR) {
        const rate = rateOf(ms);
        if (rate instanceof Error) throw rate;
        keep(ms, rate === null ? null : { row0: task.area.row0, col0: task.area.col0, rows, cols, startMs: ms, hours: 1, rates: new Uint16Array(rows * cols).fill(rate) });
      }
    }
  });
}

/** Wartet, bis der Reihe nach alle Stunden da sind. */
async function loadAll(raster, area, ms) {
  raster.wanted = { bounds: area, ms };
  await raster.load();
  while (raster.isLoading) await new Promise((resolve) => { setImmediate(resolve); });
}
const rateIn = (raster, ms, area = bounds) => {
  const window = raster.windowAt(ms, area);
  return window && rainAtCell(window, (47.5 - RAIN_RASTER.lat0) / RAIN_RASTER.latStep, (10.3 - RAIN_RASTER.lon0) / RAIN_RASTER.lonStep);
};

test('geladen wird erst um die Zeit der Leiste, dann der Rest, und nichts doppelt', async () => {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const tasks = [];
  const raster = rasterWith((ms) => (ms === now + 5 * HOUR ? 240 : 0), tasks);
  await loadAll(raster, bounds, now + 5 * HOUR);
  assert.equal(tasks.length, 2, 'die nächsten Stunden, dann alle übrigen');
  assert.equal(tasks[0].startMs, now + 4 * HOUR, 'beginnt eine Stunde vor der Leiste');
  assert.deepEqual([5, 5.9, 6, 4].map((hour) => rateIn(raster, now + hour * HOUR)), [2.4, 2.4, 0, 0], 'der Wert gilt ab Beginn seiner Stunde');
  assert.equal(raster.storedBytes, 2 * 64 * 64 * new Set([...raster.tiles.keys()].map((key) => key.slice(0, key.lastIndexOf(':')))).size, 'trockene Stunden brauchen keinen Speicher');

  await loadAll(raster, bounds, now + 20 * HOUR);
  assert.equal(tasks.length, 2, 'alles schon da');
  const fromNow = [];
  await loadAll(rasterWith(() => 0, fromNow), bounds, now);
  assert.deepEqual([fromNow.length, fromNow[0].startMs], [2, now - 2 * HOUR], 'ab jetzt kommt der Rückblick mit und braucht keinen eigenen Abruf');
  await loadAll(raster, { ...bounds, east: 11.6 }, now);
  assert.ok(RAIN_RASTER.lon0 + tasks[2].area.col0 * RAIN_RASTER.lonStep > 10.4, 'beim Verschieben kommt nur der neue Teil dazu');
});

test('außerhalb des Rasters wird nichts abgefragt, nach einem Ausfall wartet die Karte', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const tasks = [];
  const far = { south: 6, north: 8, west: 80, east: 82 };
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const raster = rasterWith((ms) => (ms > now + HOUR ? new Error('Ausfall') : 50), tasks);
  await loadAll(raster, far, now);
  assert.deepEqual([tasks.length, raster.windowAt(now, far)], [0, null]);
  await loadAll(raster, bounds, now);
  await loadAll(raster, bounds, now);
  assert.deepEqual([tasks.length, rateIn(raster, now), rateIn(raster, now + 3 * HOUR)], [1, 0.5, null], 'was vor dem Ausfall kam, bleibt');
});

test('gesendet werden nur Grenzen ganzer Felder, nie der genaue Ausschnitt', async () => {
  const tasks = [];
  const raster = rasterWith(() => 0, tasks);
  await loadAll(raster, bounds, Date.now());
  await loadAll(raster, { south: 47.4567, north: 47.5432, west: 10.2612, east: 10.3987 }, Date.now());
  assert.equal(tasks.length, 2, 'ein anderer Ausschnitt im selben Feld fragt nicht neu');
  assert.deepEqual([tasks[0].area.row0 % 64, (tasks[0].area.row1 + 1) % 64], [0, 0]);
  assert.match(geosphereUrl({ row0: 0, row1: 1, col0: 0, col1: 1 }, 0, HOUR), /bbox=42\.999,5\.027,43\.014,5\.050&.*start=1970-01-01T01:00&end=1970-01-01T01:00$/);
});

// --- Dateien des DWD ---

const area = { row0: 210, row1: 217, col0: 470, col1: 477 };
const tiff = (name) => new Response(image(name), { headers: { 'content-type': 'image/tiff' } });
const missing = () => new Response('<ows:ExceptionReport/>', { headers: { 'content-type': 'application/xml' } });
const subsetOf = (url, name) => new RegExp(`${name}\\((.*?)\\)`).exec(new URL(url).searchParams.getAll('subset').find((s) => s.startsWith(name)))[1].replaceAll('"', '');

test('fehlt der jüngste Lauf noch, kommt der vorige; jede Stunde braucht Mittel und Wahrscheinlichkeit', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-28T14:00:00Z'));
  net = mockFetch([['maps.dwd.de', (url) => (subsetOf(url, 'REFERENCE_TIME') === '2026-12-28T12:00:00.000Z' ? missing() : tiff(url.includes('Probabilities') ? 'chance' : 'mean'))]]);
  const kept = new Map();
  const startMs = Date.parse('2026-12-28T16:00:00Z');
  await ICON_D2.load({ area, startMs, endMs: startMs + 3 * HOUR }, (ms, file) => kept.set(ms, file));
  assert.equal(kept.size, 3);
  assert.equal(net.calls.length, 2 + 3 * 2, 'einmal vergeblich gefragt, dann je Stunde zwei Dateien');
  const last = net.calls.at(-1);
  assert.equal(subsetOf(last, 'REFERENCE_TIME'), '2026-12-28T09:00:00.000Z');
  assert.ok(net.calls.some((url) => subsetOf(url, 'time') === '2026-12-28T17:00:00.000Z'), 'die Stunde ab 16 Uhr ist mit 17 Uhr gestempelt');
  assert.match(subsetOf(last, 'Lat'), /^\d+\.\d{1,3},\d+\.\d{1,3}$/);
  const file = kept.get(startMs);
  assert.deepEqual([file.row0, file.rows, file.cols, file.startMs], [210, 8, 8, startMs]);
  assert.deepEqual(file.rates, readRainPattern(image('mean'), image('chance'), { raster: ICON_D2.raster, area, startMs }).rates);
});

test('ein hängender Abruf wird einmal wiederholt, ein Ausfall gemeldet', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-28T15:00:00Z'));
  let failures = 1;
  net = mockFetch([['maps.dwd.de', () => (failures-- > 0 ? new Error('Zeit abgelaufen') : tiff('mean'))]]);
  const startMs = Date.parse('2026-12-28T16:00:00Z');
  const euArea = { row0: 280, row1: 287, col0: 536, col1: 543 };
  const kept = [];
  await ICON_EU.load({ area: euArea, startMs, endMs: startMs + HOUR }, (ms) => kept.push(ms));
  assert.deepEqual([kept, net.calls.length], [[startMs], 2]);
  net.restore();
  net = mockFetch([['maps.dwd.de', 503]]);
  await assert.rejects(ICON_EU.load({ area: euArea, startMs, endMs: startMs + HOUR }, () => {}), /503/);
});

test('fehlt eine Angabe, bleibt die Stelle ohne Wert statt trocken', () => {
  const window = { row0: 10, col0: 10, rows: 2, cols: 3, values: Uint16Array.from([100, 200, NO_RAIN_VALUE, 100, 200, 0]) };
  near(rainAtCell(window, 10.5, 10.5), 1.5, 1e-6);
  assert.ok(Number.isNaN(rainAtCell(window, 10.5, 11.5)) && Number.isNaN(rainAtCell(window, 9, 10)));
  assert.equal(rasterWindow(RAIN_RASTER, { south: 60, north: 61, west: 10, east: 11 }), null);
});

// --- Zug des Regens ---

/** Fenster mit einem runden Regengebiet */
const blob = (row, col, size = 160) => ({
  row0: 0, col0: 0, rows: size, cols: size,
  values: Uint16Array.from({ length: size * size }, (_, i) => Math.round(400 * Math.exp(-(((Math.floor(i / size) - row) / 9) ** 2 + ((i % size - col) / 14) ** 2))))
});

test('ein ziehendes Regengebiet wird verfolgt, ein stehendes bleibt stehen', () => {
  const moved = findMotion(blob(80, 60), blob(74, 84), 2);
  near(motionAtCell(moved, moved.dRow, 77, 72), -6, 2);
  near(motionAtCell(moved, moved.dCol, 77, 72), 24, 4);
  const still = findMotion(blob(80, 80), blob(80, 80), 2);
  assert.ok(still.dRow.every((v) => v === 0) && still.dCol.every((v) => v === 0));
  const dry = { ...blob(0, 0), values: new Uint16Array(160 * 160) };
  assert.ok(findMotion(dry, dry, 2).dCol.every((v) => v === 0));
  assert.equal(findMotion(blob(5, 5, 10), blob(5, 5, 10), 2), null, 'zu klein für eine Suche');
});

test('auf halbem Weg steht das Regengebiet in der Mitte und nicht zweimal am Rand', () => {
  const layer = { source: { ...ICON_D2, shareAt: () => 1 }, now: blob(80, 50), next: blob(80, 80), startMs: 0 };
  const { lat0, lon0, latStep, lonStep } = ICON_D2.raster;
  const area = { south: lat0, north: lat0 + 160 * latStep, west: lon0, east: lon0 + 160 * lonStep };
  const at = (part, col) => rainSampler(buildRainMoment([{ ...layer, part }], area), [lat0 + 80 * latStep], [lon0 + col * lonStep]).rateAt(0, 0);
  assert.ok(at(0.5, 65) > 3.3, `Mitte ${at(0.5, 65)}`);
  assert.ok(at(0.5, 50) < 2 && at(0.5, 80) < 2, `Ränder ${at(0.5, 50)} und ${at(0.5, 80)}`);
  near(at(0, 50), 4, 0.05);
});

test('eine Stundensumme gilt für die Mitte der Stunde, nicht für ihren Beginn', () => {
  const windows = new Map([[14, blob(80, 50)], [15, blob(80, 80)]]);
  const at = (hour) => layerAt(ICON_D2, (startMs) => windows.get(startMs / HOUR) || null, hour * HOUR);
  const { now, next, part } = at(15);
  assert.deepEqual([now, next, part], [windows.get(14), windows.get(15), 0.5], 'um 15 Uhr liegt das Bild zwischen den Summen davor und danach');
  assert.deepEqual([at(14.5).now, at(14.5).part], [windows.get(14), 0]);
  assert.deepEqual([at(14).now, at(16).now, at(16).part], [windows.get(14), windows.get(15), 0], 'am Rand gilt eine Summe für ihren eigenen Zeitraum');
  assert.deepEqual([at(13.9), at(16.1)], [null, null], 'aber nicht darüber hinaus');
});

// --- Zusammenspiel der Raster und des Modellgitters ---

const flat = (value, col0 = 0) => ({ lattice: { step: 4, lonStep: 8, row0: 10, col0, rows: 4, cols: 4 }, points: [], layers: { rate: new Float32Array(16).fill(value), elevation: new Float32Array(16), seaWetBulb: new Float32Array(16).fill(8) } });
const whole = (source, rate) => ({ source, next: null, part: 0, startMs: 0, now: { row0: 0, col0: 0, rows: source.raster.rows, cols: source.raster.cols, values: new Uint16Array(source.raster.rows * source.raster.cols).fill(rate) } });
const momentOf = (...layers) => ({ layers, motion: null });
const precipAt = (lat, lon, rain, more = {}) => precipitationAt(lat, lon, { a: { radarPath: '', field: /** @type {any} */ (flat(2)) }, rain, ...more }, 0);

test('das feinste Raster zählt, das 1-km-Modell teilt sich das Gewicht mit dem Ensemble', () => {
  const [eu, d2, geosphere] = [whole(ICON_EU, 100), whole(ICON_D2, 300), whole(GEOSPHERE, 500)];
  const at = (lat, lon, ...layers) => { const { rate, source, cellKm } = precipAt(lat, lon, momentOf(...layers)); return [rate, source, cellKm]; };
  assert.deepEqual(at(47.5, 10.3, eu, d2, geosphere), [4, 'raster', 1], 'halb 3, halb 5');
  assert.deepEqual(at(47.5, 10.3, eu, geosphere), [3, 'raster', 1]);
  assert.deepEqual(at(47.5, 10.3, geosphere), [5, 'raster', 1], 'allein zählt es ganz');
  assert.deepEqual(at(53.5, 10, eu, d2, geosphere), [3, 'raster', 2], 'Hamburg');
  assert.deepEqual(at(40, 20, eu, d2, geosphere), [1, 'raster', 7], 'Griechenland');
  const outside = precipitationAt(47.5, 70, { a: { radarPath: '', field: /** @type {any} */ (flat(2, 8)) }, rain: momentOf(eu, d2, geosphere) }, 0);
  assert.deepEqual([outside.rate, outside.source], [2, 'model'], 'außerhalb Europas');
  assert.ok(hasRainRaster(bounds) && !hasRainRaster({ south: 6, north: 8, west: 80, east: 82 }));
});

test('am Rand eines Rasters gibt es keine Kante', () => {
  const steps = [58, 57.5, 57.4, 57.3, 57.2, 57].map((lat) => precipAt(lat, 10, momentOf(whole(ICON_EU, 100), whole(ICON_D2, 300))).rate);
  assert.ok(steps[0] === 1 && steps.at(-1) === 3 && steps.every((rate, i) => i === 0 || rate >= steps[i - 1]) && steps[2] > 1 && steps[2] < 3, steps.join());
});

test('solange ein Raster noch lädt, zeigt die Karte keine groben Flächen', () => {
  assert.equal(precipAt(47.5, 10.3, null).rate, 2, 'ohne Raster gilt das Punktgitter');
  const pending = precipAt(47.5, 10.3, null, { isRainPending: true });
  assert.deepEqual([pending.rate, pending.source], [null, null], 'unbekannt, nicht trocken');
});

test('hängt der Dienst, wartet die Karte höchstens sechs Sekunden und zeigt dann das Punktgitter', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-28T12:00:00Z') });
  net = mockFetch(() => new Promise(() => {}));
  let changes = 0;
  RainField.setOnChange(() => { changes++; });
  const ms = Date.now() + 3 * HOUR;
  RainField.request(bounds, ms, 0);
  t.mock.timers.tick(10);
  assert.ok(RainField.isPending(ms, bounds));
  t.mock.timers.tick(5000);
  assert.ok(RainField.isPending(ms, bounds));
  t.mock.timers.tick(1200);
  assert.ok(!RainField.isPending(ms, bounds) && changes === 1, 'danach wird neu gezeichnet');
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
  assert.deepEqual(solidTier(1.1, 2, 0, 0.03, 0.01), [3, 1]);
  assert.deepEqual(solidTier(3, 4, 0.9, 1, 0.01), [4, 3]);
  for (const mixed of [[0, 1, 0, 0], [2, 3, 0, 0], [1, 2, 0.1, 0.5], [0, 0, 0, 0]]) assert.equal(solidTier(mixed[0], mixed[1], mixed[2], mixed[3], 0.01), null, mixed.join());
});

test('das Modellgitter wird gröber, wenn das Budget der freien Abrufe verbraucht ist', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const [inside, outside] = [bounds, { south: 6, north: 8, west: 80, east: 82 }];
  localStorage.clear();
  assert.deepEqual([viewPoints(inside, now), viewPoints(outside, now)], [VIEW_POINTS.usual, VIEW_POINTS.rain], 'in Europa zeichnen die Raster den Regen');
  const load = (times, atMs) => { for (let i = 0; i < times; i++) rememberLoad(240, atMs); };
  load(2, now);
  assert.equal(viewPoints(outside, now), VIEW_POINTS.rain, 'unter der Grenze bleibt es fein');
  load(1, now);
  assert.equal(viewPoints(outside, now), VIEW_POINTS.few);
  assert.equal(viewPoints(outside, now + 1.1 * HOUR), VIEW_POINTS.rain, 'nach einer Stunde wieder fein');
  load(2, now + 1.1 * HOUR);
  assert.equal(viewPoints(outside, now + 3 * HOUR), VIEW_POINTS.few, 'auch der ganze Tag hat eine Grenze');
  assert.equal(viewPoints(outside, now + 26 * HOUR), VIEW_POINTS.rain);
  localStorage.setItem('bw_map_points_v1', '{"kaputt":');
  assert.equal(viewPoints(outside, now + 3 * HOUR), VIEW_POINTS.rain, 'ein kaputter Speicher stört nicht');
  localStorage.clear();
});
