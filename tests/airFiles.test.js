import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { AIR_LEVELS, airCellOf, airFileFor, readAirFile, toPlaceTime } = await import('../core/airFiles.js');
const { fetchAirQuality } = await import('../core/airQuality.js');
const { clearHttpCache } = await import('../httpClient.js');
const { PollenGrid, pollenAt } = await import('../features/map/pollenGrid.js');

let net = null;
const realNow = Date.now;
afterEach(async () => { net?.restore(); net = null; Date.now = realNow; await clearHttpCache(); });
const HOUR = 60 * 60 * 1000;
const RUN = 499632 * HOUR;

// Geschrieben von services/rain-map/test_air.py mit denselben Formeln: 24 x 33 Zellen, 30 Stunden ab drei Stunden vor dem Lauf
const fixture = (name) => {
  const bytes = readFileSync(new URL(`./fixtures/rain-map/air/${name}`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
};
const birch = (row, col, hour) => 5000 - 40 * hour + 10 * row + col;
const forecast = Promise.resolve({ weatherData: { utc_offset_seconds: 3600 } });
const openMeteo = { utc_offset_seconds: 3600, hourly: { time: ['2026-12-31T05:00'], european_aqi: [77] } };

test('die Dateien des Aufbereiters werden Zelle für Zelle richtig gelesen', () => {
  const file = readAirFile(fixture('0/0-0.bin'));
  assert.deepEqual([file.runMs, file.firstMs, file.hours], [RUN, RUN - 3 * HOUR, 30]);
  assert.deepEqual(file.seriesOf('birch_pollen', 47), Array.from({ length: 30 }, (_, h) => birch(4, 7, h)), 'auch Zahlen über 255 und fallende Reihen');
  assert.equal(file.seriesOf('pm2_5', 3)[0], 3);
  // Zeile 24 gibt es nicht mehr, der Rest des Felds ist ohne Angabe
  const edge = readAirFile(fixture('0/2-2.bin'));
  assert.deepEqual([edge.seriesOf('birch_pollen', 30)[0], edge.seriesOf('birch_pollen', 40)[0], edge.seriesOf('european_aqi', 40)[5]], [birch(23, 20, 0), null, null]);
  assert.equal(readAirFile(fixture('1/0-0.bin'), AIR_LEVELS[1]).seriesOf('birch_pollen', 0)[0], Math.round(birch(0.5, 0.5, 0)), 'Mittel aus 2 x 2 Zellen, gerundet');
});

test('eine fremde oder abgeschnittene Datei ergibt keine Zahlen', () => {
  for (const buffer of [new ArrayBuffer(4), new ArrayBuffer(100), fixture('0/0-0.bin').slice(0, 300), fixture('1/0-0.bin')]) assert.throws(() => readAirFile(buffer));
});

test('jeder Ort bekommt die Zelle, deren Mitte am nächsten liegt', () => {
  assert.deepEqual(airCellOf(47.73, 10.31), { row: 242, col: 353 });
  assert.deepEqual(airCellOf(41.9, 12.5), { row: 301, col: 375 }, 'genau auf einer Grenze die östliche, beide sind gleich weit weg');
  for (const [lat, lon] of [[72.1, 10], [29.9, 10], [50, -25.1], [50, 45]]) assert.equal(airFileFor(lat, lon), null);
  assert.ok(airFileFor(47.73, 10.31).url.endsWith('/air/0/24-35.bin'));
  assert.notEqual(airFileFor(47.73, 10.31).cacheKey, airFileFor(47.73, 10.41).cacheKey, 'zwei Orte aus einer Datei teilen sich keinen Speicherplatz');
});

test('die Uhrzeiten gelten am Ort', () => {
  const { hourly, utc_offset_seconds: offset } = toPlaceTime({ firstMs: RUN - 3 * HOUR, runMs: RUN, hourly: { european_aqi: [1, 2], birch_pollen: [3, null] } }, 7200);
  assert.deepEqual([hourly.time, hourly.birch_pollen, offset], [['2026-12-30T23:00', '2026-12-31T00:00'], [3, null], 7200]);
});

test('in Europa kommt die Luft aus der eigenen Datei, ohne Open-Meteo', async () => {
  net = mockFetch([['/air/0/0-0.bin', () => new Response(fixture('0/0-0.bin'))], ['open-meteo', openMeteo]]);
  const nowMs = RUN + 4 * HOUR;
  const air = await fetchAirQuality({ lat: 71.55, lon: -24.25 }, { forecast, nowMs });
  assert.deepEqual([air.timestamp, air.pollen.items[0].name, air.pollen.items[0].value], ['2026-12-31T05:00', 'Birke', birch(4, 7, 7)]);
  await fetchAirQuality({ lat: 71.55, lon: -24.25 }, { forecast, nowMs });
  assert.equal(net.calls.length, 1, 'danach aus dem Speicher');
  assert.ok(net.calls[0].includes('github.io'));
});

test('Open-Meteo springt ein: außerhalb Europas, bei Ausfall, altem Lauf und ohne Vorhersage', async () => {
  const nowMs = RUN + 4 * HOUR;
  const own = () => new Response(fixture('0/0-0.bin'));
  const place = { lat: 71.55, lon: -24.25 };
  /** @type {Array<[string, any, any, any, number]>} */
  const cases = [
    ['außerhalb Europas', { lat: 40.7, lon: -74 }, own, { forecast, nowMs }, 1],
    ['Ausfall', place, 503, { forecast, nowMs }, 2],
    ['Datei fehlt', place, 404, { forecast, nowMs }, 2],
    ['Lauf zu alt', place, own, { forecast, nowMs: RUN + 49 * HOUR }, 2],
    ['ohne Vorhersage', place, own, { nowMs }, 1]
  ];
  for (const [name, where, answer, options, calls] of cases) {
    await clearHttpCache();
    net?.restore();
    net = mockFetch([['github.io', answer], ['open-meteo', openMeteo]]);
    const air = await fetchAirQuality(where, options);
    assert.ok(net.calls.at(-1).includes('air-quality-api.open-meteo.com'), name);
    assert.equal(net.calls.length, calls, name);
    if (name !== 'Lauf zu alt') assert.equal(air.aqi.index, 77, name);
  }
});

test('die Pollenkarte liest ihre Zellen aus den Dateien und fragt Open-Meteo nur bei einem Ausfall', async () => {
  Date.now = () => RUN + 4 * HOUR;
  const profile = { enabled: true, allergens: ['birch'], sensitivity: 'normal' };
  const view = { south: 71.25, north: 71.75, west: -24.75, east: -24.25 };
  let changes = 0;
  PollenGrid.onChange = () => { changes++; };
  net = mockFetch([['/air/0/0-0.bin', () => new Response(fixture('0/0-0.bin'))]]);
  await PollenGrid.request(view);
  assert.deepEqual([net.calls.length, changes], [1, 1]);
  const field = PollenGrid.fieldAt(RUN + 4 * HOUR, view);
  assert.equal(field.isComplete, true);
  // Mitte der Zelle in Zeile 4 und Spalte 5; weiter südlich steigen die Werte
  assert.equal(pollenAt(field, 71.55, -24.45, 'birch', profile)[0].value, birch(4, 5, 7));
  assert.equal(pollenAt(field, 71.45, -24.45, 'birch', profile)[0].value, birch(5, 5, 7));
  assert.equal(PollenGrid.fieldAt(RUN + 40 * HOUR, view), null, 'nach dem Ende des Laufs gibt es keine Werte');
  await PollenGrid.request({ south: 40, north: 41, west: -75, east: -73 });
  assert.equal(net.calls.length, 1, 'außerhalb Europas fragt die Karte niemanden');

  net.restore();
  net = mockFetch([['github.io', 503], ['air-quality', []]]);
  await PollenGrid.request({ south: 47, north: 48, west: 10, east: 11 });
  await new Promise((done) => { setTimeout(done, 400); });
  assert.ok(net.calls.at(-1).includes('air-quality-api.open-meteo.com'), 'bei einem Ausfall springt Open-Meteo ein');
});
