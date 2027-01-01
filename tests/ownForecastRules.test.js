import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickCell } from '../core/ownForecast/cells.js';
import { gridFileFor, readCellFile, readGridFile, seriesReader } from '../core/ownForecast/files.js';
import { fillFrom, hourlyExtremes, roundTo } from '../core/ownForecast/interpolate.js';
import { directionOf, everyHour, onAxis, snowOf } from '../core/ownForecast/modelFields.js';
import { inWest, modelsFor } from '../core/ownForecast/models.js';
import { CLEAR_SUN, directNormal, quarterSun, sunPath, sunshineSeconds, sunTimes } from '../core/ownForecast/sun.js';
import { codeAtHeight, weatherCodeOf } from '../core/ownForecast/weatherCode.js';

// Geschrieben von services/forecast/test_forecast.py mit denselben Zahlen
const fixture = (name) => {
  const bytes = readFileSync(new URL(`./fixtures/forecast/${name}`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
};
const series = (...values) => Float64Array.from(values, (v) => v ?? NaN);
const FIRST = 499997;

test('die Dateien des Ablaufs werden Zahl für Zahl richtig gelesen', () => {
  const whole = readCellFile(fixture('cells/5.bin'), 2);
  assert.equal(whole.run, FIRST + 3);
  assert.deepEqual(whole.fields.temperature_2m, { first: FIRST, quarters: 4, scale: 20, codes: Array.from({ length: 10 }, (_, h) => (h === 4 ? -32768 : 200 - 37 * h)) });
  assert.deepEqual(whole.fields.pressure_msl.codes.slice(0, 3), [-32767, 32767, -32767], 'auch wenn die Unterschiede überlaufen');
  assert.deepEqual([whole.fields.quarter_precipitation.first, whole.fields.quarter_precipitation.codes[0]], [FIRST + 1, 24]);
  const late = readCellFile(fixture('cells/9.bin'), 1).fields.temperature_2m;
  assert.deepEqual([late.first, late.codes[0]], [FIRST + 3, 500 - 111]);
  const read = seriesReader(whole);
  assert.equal(read('uv_index'), null, 'eine Größe ohne Werte fehlt');
  assert.ok(Number.isNaN(read('temperature_2m').values[4]));
  assert.deepEqual([read('temperature_2m').values[1], read('quarter_precipitation').step], [163 / 20, 0.25]);
});

test('fremde, abgeschnittene und falsch angesprochene Dateien ergeben keine Zahlen', () => {
  for (const buffer of [new ArrayBuffer(4), new ArrayBuffer(200), fixture('cells/5.bin').slice(0, 80)]) assert.throws(() => readCellFile(buffer, 0));
  assert.throws(() => readCellFile(fixture('cells/5.bin'), 4), 'die Kachel hat nur vier Zellen');
  assert.throws(() => readGridFile(new ArrayBuffer(50)));
});

test('das Verzeichnis nennt je Gitter Nummer, Lage und Höhe', () => {
  const grids = readGridFile(fixture('grid.bin'));
  assert.deepEqual(grids.d2, [{ id: 0, lat: 47.5, lon: 10.25, height: 0 }, { id: 1, lat: 47.625, lon: 10.5, height: -999 }]);
  assert.deepEqual(grids.knmi[0], { id: 100, lat: 47.5, lon: 10.25, height: 1005 });
});

test('nur Orte im Gebiet bekommen eigene Dateien', () => {
  const area = Array.from({ length: 37 }, () => '#'.repeat(40) + '.'.repeat(6));
  assert.equal(gridFileFor(45.75, 5.75, area), 'grid/0-0.bin');
  assert.equal(gridFileFor(47.42, 10.98, area), 'grid/6-20.bin');
  for (const [lat, lon] of [[45.74, 10], [54.9, 9], [47, 5.7], [47, 17.25], [47, 16]]) assert.equal(gridFileFor(lat, lon, area), null);
});

test('die nächste Zelle gilt bis 100 m Höhenunterschied, danach die passendste an Land', () => {
  const cell = (id, lat, height) => ({ id, lat, lon: 10, height });
  const cells = [cell(1, 47, 1000), cell(2, 47.02, 1500), cell(3, 47.04, 1510), cell(4, 47.01, -999)];
  const pick = (elevation, list = cells) => pickCell('d2', list, { lat: 47, lon: 10, elevation })?.id;
  assert.deepEqual([pick(1100), pick(1101), pick(1500)], [1, 1, 2]);
  assert.equal(pick(4000), 1, 'passt nichts, bleibt die nächste');
  assert.equal(pick(5, [cell(4, 47, -999), cell(5, 47.02, 20)]), 5, 'nicht im Meer');
  assert.equal(pick(5, []), undefined);
});

test('auf Gittern mit Zeilen zählen drei mal drei Zellen', () => {
  const cells = [];
  for (let row = 0; row < 5; row++) for (let col = 0; col < 5; col++) cells.push({ id: 10 * row + col, lat: 47 + row / 4, lon: 10 + col / 4, height: row === 4 ? 2000 : 500 + col });
  assert.equal(pickCell('gfs', cells, { lat: 47.52, lon: 10.48, elevation: 510 }).id, 22);
  assert.equal(pickCell('gfs', cells, { lat: 47.5, lon: 10.5, elevation: 2000 }).id, 22, 'zwei Zeilen weiter gehört nicht dazu');
  assert.equal(pickCell('gfs', cells, { lat: 47.77, lon: 10.5, elevation: 2000 }).id, 42);
});

test('das gröbere Modell ergänzt Lücken und blendet drei Stunden davor ein', () => {
  const high = series(0, 0, 0, 0, 0, null, null);
  const low = series(8, 8, 8, 8, 8, 8, null);
  assert.deepEqual([...fillFrom(high, low, true)], [0, 0, 2, 4, 6, 8, NaN]);
  assert.deepEqual([...fillFrom(high, low, false)], [0, 0, 0, 0, 0, 8, NaN], 'Codes wechseln ohne Übergang');
  assert.deepEqual([...fillFrom(series(1, 2), series(5, 5), true)], [1, 2], 'ohne Lücke bleibt alles');
});

test('Zwischenwerte aus drei Stunden gehen durch die gegebenen Werte', () => {
  const values = everyHour({ first: 0, step: 3, values: series(0, 3, 6, 9) }, { first: 0, count: 11 });
  assert.deepEqual([...values.slice(3, 7)].map((v) => roundTo(v, 100)), [3, 4, 5, 6]);
  assert.ok(Number.isNaN(values[10]), 'nach dem letzten Wert kommt nichts mehr');
  assert.deepEqual([...onAxis({ first: 5, step: 1, values: series(1, 2) }, { first: 4, count: 4 })], [NaN, 1, 2, NaN]);
});

test('Höchst- und Tiefstwert treffen auch Spitzen zwischen den Stunden', () => {
  const { min, max } = hourlyExtremes(series(0, 10, 10, 0));
  assert.ok(max[2] > 10 && max[2] < 12);
  assert.deepEqual([min[1], max[1]], [0, 10]);
  assert.ok(Number.isNaN(min[0]), 'vor dem ersten Wert ist nichts bekannt');
  assert.deepEqual([...hourlyExtremes(series(5, 5, 5)).max.slice(1)], [5, 5]);
});

test('Windrichtung: Norden heißt 360, Windstille 270', () => {
  assert.deepEqual([directionOf(0, -3), directionOf(0, 0), directionOf(0, 3), directionOf(-3, 0), directionOf(3, 0)], [360, 270, 180, 90, 270]);
  assert.ok(Number.isNaN(directionOf(NaN, 1)));
});

test('im Tal wird aus dem Schnee der Zelle Regen, auf dem Gipfel umgekehrt', () => {
  assert.deepEqual([codeAtHeight(73, 0.1), codeAtHeight(73, 0), codeAtHeight(61, -0.1), codeAtHeight(61, 0), codeAtHeight(95, -5)], [63, 73, 71, 61, 95]);
  assert.deepEqual([snowOf(10, 0, true), snowOf(10, -0.1, true), snowOf(10, 3, false)], [0, 7, 7]);
  assert.ok(Number.isNaN(snowOf(NaN, 5, true)), 'ohne Menge wird daraus keine Null');
});

test('Wettercode: beide Seiten jeder Schwelle', () => {
  const code = (hour) => weatherCodeOf({ clouds: 0, precipitation: 0, snow: 0, visibility: 20000, ...hour });
  assert.deepEqual([19, 20, 49, 50, 79, 80].map((clouds) => code({ clouds })), [0, 1, 1, 2, 2, 3]);
  assert.deepEqual([0.1, 0.5, 1, 1.2, 1.3, 2.4, 2.5, 7.5, 7.6].map((precipitation) => code({ precipitation })), [51, 53, 55, 55, 61, 61, 63, 63, 65]);
  assert.deepEqual([0.01, 0.2, 0.8].map((snow) => code({ snow, precipitation: 1 })), [71, 73, 75]);
  assert.deepEqual([1000, 1001].map((visibility) => code({ visibility })), [45, 0]);
  const showery = { clouds: 100, precipitation: 3, showers: 0.5, cape: 200, inhibition: 0, mixedLayer: 500, gusts: 5 };
  assert.deepEqual([code(showery), code({ ...showery, precipitation: 1 }), code({ ...showery, snow: 0.5 }), code({ ...showery, snow: 0.8 })], [81, 55, 85, 86]);
  assert.equal(code({ ...showery, showers: 5, cape: 2500, mixedLayer: 2000, gusts: 20 }), 96);
  assert.equal(code({ ...showery, showers: 5, cape: 2500, mixedLayer: 2000, gusts: 20, inhibition: 251 }), 81, 'eine starke Sperrschicht lässt kein Gewitter zu');
  assert.ok(Number.isNaN(code({ clouds: NaN })));
});

test('Sonnenschein: nachts keiner, bei klarem Himmel die ganze Stunde', () => {
  const noon = sunPath(Date.parse('2026-06-21T11:00Z') / 1000, 48, 11);
  const night = sunPath(Date.parse('2026-06-21T23:00Z') / 1000, 48, 11);
  assert.deepEqual([sunshineSeconds(700, noon), sunshineSeconds(0, noon), sunshineSeconds(40, noon), sunshineSeconds(300, night)], [3600, 0, 0, 0]);
  const some = sunshineSeconds(100, noon);
  assert.ok(some > 0 && some < 3600);
  assert.ok(directNormal(700, noon) > 700 && directNormal(700, noon) < 900);
  assert.equal(directNormal(50, night), 0);
  assert.ok(Number.isNaN(sunshineSeconds(NaN, noon)) && Number.isNaN(directNormal(NaN, noon)));
});

test('Viertelstunden der Strahlung folgen der Sonne, nachts bleiben sie null', () => {
  const time = (iso) => Date.parse(iso) / 1000;
  const quarter = (iso, hourly) => quarterSun(() => hourly, CLEAR_SUN, time(iso), 48, 11);
  assert.ok(quarter('2026-06-21T05:15Z', 200) < quarter('2026-06-21T06:00Z', 200), 'morgens steigend');
  assert.equal(quarter('2026-06-21T23:15Z', 0), 0);
});

test('Auf- und Untergang am Ort, auch mit Sommerzeit', () => {
  const clock = (seconds, offset) => new Date((seconds + offset) * 1000).toISOString().slice(11, 16);
  const winter = Date.parse('2026-12-21T00:00+01:00') / 1000;
  assert.deepEqual(sunTimes(winter, 3600, 52.52, 13.4).map((t) => clock(t, 3600)), ['08:14', '15:54'], 'angefangene Minuten zählen nicht, wie beim Dienst');
  const summer = Date.parse('2026-06-21T00:00+02:00') / 1000;
  assert.deepEqual(sunTimes(summer, 7200, 48.14, 11.58).map((t) => clock(t, 7200)), ['05:13', '21:17']);
});

test('im Westen gilt ein eigenes Modell, sonst GFS für die letzten Tage der Luftschichten', () => {
  const names = (place) => modelsFor(place).map(({ name }) => name);
  assert.deepEqual([inWest({ lat: 50.9, lon: 7.65 }), inWest({ lat: 50.9, lon: 7.66 }), inWest({ lat: 49.34, lon: 7 }), inWest({ lat: 53.79, lon: 7 })], [true, false, false, false]);
  assert.ok(names({ lat: 50.9, lon: 7 }).includes('knmi') && !names({ lat: 50.9, lon: 7 }).includes('gfs'));
  assert.ok(!names({ lat: 48, lon: 11 }).includes('knmi') && names({ lat: 48, lon: 11 }).includes('gfs'));
});
