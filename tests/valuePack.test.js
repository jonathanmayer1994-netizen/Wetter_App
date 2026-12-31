import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { RAIN_MAP_URL } = await import('../features/map/mapFiles.js');
const { BLOCK_HOURS, VALUE_GROUPS, VALUE_TILE, heightOf, readValueTile, valueOf } = await import('../features/map/valuePack.js');
const { ValuePacks, parseValueRuns } = await import('../features/map/valuePackSource.js');
const { ModelGrid, VIEW_POINTS, neededValues, usesOwnFiles } = await import('../features/map/modelGrid.js');
const { nearestPoint, sampleLayer } = await import('../features/map/pointGrid.js');
const { state } = await import('../core/state.js');

let net = null;
afterEach(() => { net?.restore(); net = null; });
const HOUR = 60 * 60 * 1000;
const settle = async (isDone) => {
  for (let i = 0; i < 200 && !isDone(); i++) await new Promise((done) => { setTimeout(done, 5); });
  assert.ok(isDone(), 'fertig geladen');
};

// Geschrieben von services/rain-map/test_values.py mit denselben Formeln: 14 Stunden, 30 x 26 Punkte, im Nordosten außerhalb des Modells
const fixture = (name) => {
  const bytes = readFileSync(new URL(`./fixtures/rain-map/values-d2-2026121209/0.0625/${name}`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
};
const EXPECTED = {
  temperature_2m: (h, r) => -8 + 0.4 * r + 0.2 * h, relative_humidity_2m: (h, r, c) => 60 + c, precipitation: (h) => 0.1 * (h % 5), snowfall: (h, r) => 0.1 * (r % 3),
  weather_code: (h, r, c) => (c < 10 ? 3 : 61), cloud_cover_low: (h, r, c) => 4 * (c % 20), wind_speed_10m: (h) => 5 + h,
  wind_direction_10m: (h, r, c) => 4 * ((r * c) % 90), wind_gusts_10m: (h, r) => 20 + h + r, cloud_cover: (h, r) => 2 * r, pressure_msl: (h, r) => 1000 + 0.2 * (r + h),
  cape: (h, r, c) => 20 * c
};
const LEVEL = { step: 0.0625, row0: 752, col0: 106, rows: 30, cols: 26, tiles: '111p' };
const EU_LEVELS = [0.125, 0.25, 0.5, 1].map((step) => {
  const [rows, cols] = [Math.floor(70 / step) - Math.ceil(35 / step) + 1, Math.floor(35 / step / 1.5) - Math.ceil(-12 / step / 1.5) + 1];
  return { step, row0: Math.ceil(35 / step), col0: Math.ceil(-12 / step / 1.5), rows, cols, tiles: '1'.repeat(Math.ceil(rows / 24) * Math.ceil(cols / 24)) };
});
const manifestOf = (models) => ({ format: 2, values: { format: 1, tile: 24, blockHours: 12, lonFactor: 1.5, models } });

// --- Datei ---

test('die Dateien des Aufbereiters werden Punkt für Punkt richtig gelesen', () => {
  for (const group of /** @type {import('../features/map/valuePack.js').ValueGroup[]} */ (Object.keys(VALUE_GROUPS))) {
    for (const [block, hours] of [[0, 13], [1, 3]]) {
      for (const [tileRow, tileCol] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
        const tile = readValueTile(fixture(`${group}-${block}-${tileRow}-${tileCol}.bin`), group, hours);
        for (let cell = 0; cell < VALUE_TILE * VALUE_TILE; cell++) {
          const [r, c] = [tileRow * VALUE_TILE + Math.floor(cell / VALUE_TILE), tileCol * VALUE_TILE + (cell % VALUE_TILE)];
          const isKnown = r < 30 && c < 26 && !(r >= 25 && c >= 24);
          if (group === 'surface') assert.equal(heightOf(tile, cell), isKnown ? 3000 - 100 * r + c : NaN);
          for (const name of VALUE_GROUPS[group]) {
            const value = valueOf(tile, name, hours - 1, cell);
            if (isKnown) assert.ok(Math.abs(value - EXPECTED[name](block * BLOCK_HOURS + hours - 1, r, c)) < 1e-3, `${name} ${r}:${c} ist ${value}`);
            else assert.ok(Number.isNaN(value), `${name} ${r}:${c} ist ohne Angabe`);
          }
        }
      }
    }
  }
});

test('eine fremde oder abgeschnittene Datei ergibt keine Zahlen', () => {
  for (const [buffer, hours] of [[new ArrayBuffer(100), 13], [fixture('wind-0-0-0.bin').slice(0, 80), 13], [fixture('wind-0-0-0.bin'), 12], [fixture('sky-1-0-0.bin'), 13]]) {
    assert.throws(() => readValueTile(/** @type {ArrayBuffer} */ (buffer), 'wind', Number(hours)));
  }
});

test('ein Eintrag, der nicht zur App passt, wird nicht benutzt', () => {
  const d2 = { run: '2026-12-12T09:00Z', hours: 14, levels: [LEVEL] };
  const { d2: run } = parseValueRuns(manifestOf({ d2 }));
  assert.deepEqual([run.folder, run.endMs, run.levels.get(0.0625).tileCols], ['values-d2-2026121209', Date.parse('2026-12-12T23:00Z'), 2]);
  for (const json of [null, {}, { values: [] }, ...[{ format: 9 }, { tile: 32 }, { blockHours: 6 }, { lonFactor: 1 }].map((more) => ({ values: { ...manifestOf({ d2 }).values, ...more } }))]) {
    assert.deepEqual(parseValueRuns(json), {});
  }
  for (const change of [{ run: 'gestern' }, { hours: 0 }, { hours: 1.5 }, { levels: null }, { levels: [{ ...LEVEL, tiles: '11' }] }, { levels: [{ ...LEVEL, step: 0 }] }]) {
    assert.deepEqual(parseValueRuns(manifestOf({ d2: { ...d2, ...change } })), {}, JSON.stringify(change));
  }
});

// --- Zusammenspiel in der Karte ---

const openMeteo = (url) => {
  const query = new URL(url).searchParams;
  const times = Array.from({ length: 60 }, (_, i) => Math.floor(Date.now() / HOUR) * 3600 + (i - 2) * 3600);
  return query.get('latitude').split(',').map(() => ({ elevation: 100, hourly: { time: times, ...Object.fromEntries(query.get('hourly').split(',').map((key) => [key, times.map(() => 7)])) } }));
};
let isDown = false;
/** Beispieldateien für ICON-D2; ICON-EU bekommt überall die Werte des ersten Felds */
function serve(manifest) {
  net = mockFetch([
    ['latest.json', () => new Response(JSON.stringify(manifest))],
    [`${RAIN_MAP_URL}values-`, (url) => {
      if (isDown) return 503;
      const [, model, name] = /values-(\w+)-\d+\/[\d.]+\/(.+)$/.exec(url);
      const block = Number(name.split('-')[1]);
      return new Response(fixture(model === 'd2' ? name : name.replace(/-\d-\d+-\d+\.bin/, `-${block ? 0 : 0}-0-0.bin`)));
    }],
    ['api.open-meteo.com', openMeteo]
  ]);
}
const callsTo = (part) => net.calls.filter((url) => url.includes(part));
const inD2 = { south: 47.3, north: 48.1, west: 10.3, east: 11.6 };

test('in Europa kommen alle Werte aus den eigenen Dateien, ohne einen Abruf bei Open-Meteo', async (t) => {
  const runMs = Date.parse('2026-12-12T09:00Z');
  let now = runMs + 2.5 * HOUR;
  t.mock.method(Date, 'now', () => now);
  serve(manifestOf({ d2: { run: '2026-12-12T09:00Z', hours: 14, levels: [LEVEL] }, eu: { run: '2026-12-12T06:00Z', hours: 60, levels: EU_LEVELS } }));
  state.map.activeOverlay = 'temp';
  await ModelGrid.load(inD2, now);
  await settle(() => Boolean(ModelGrid.fieldAt(now, inD2)?.isComplete));
  const field = ModelGrid.fieldAt(now, inD2);
  assert.equal(field.lattice.step, 0.0625, 'im Inneren von ICON-D2 das 7-km-Gitter');
  const point = nearestPoint(field, 47.5, 10.6875);
  // 47,5° N ist Zeile 8, 10,6875° O Spalte 8; halb elf liegt zwischen Stunde 2 und 3
  assert.ok(Math.abs(point.temp - (-8 + 3.2 + 0.5)) < 0.01, String(point.temp));
  assert.deepEqual([point.elevation, point.code, Number.isNaN(point.gusts)], [2208, 3, true]);
  assert.ok(callsTo('/values-d2-').every((url) => url.includes('/surface-0-')), 'nur die Gruppe der Ebene und die nächsten Stunden');
  assert.equal(callsTo('open-meteo.com').length, 0);
  assert.ok(usesOwnFiles(inD2, now));

  // Eine andere Ebene lädt nur ihre Gruppe nach
  state.map.activeOverlay = 'wind';
  const before = net.calls.length;
  await ModelGrid.load(inD2, now);
  await settle(() => Boolean(ModelGrid.fieldAt(now, inD2)?.isComplete));
  assert.ok(net.calls.slice(before).every((url) => url.includes('/wind-0-')) && net.calls.length > before);
  assert.ok(Math.abs(nearestPoint(ModelGrid.fieldAt(now, inD2), 47.5, 10.6875).speed - 7.5) < 0.01);

  // Um einen angetippten Punkt kommen alle Größen
  state.map.inspectedPoint = /** @type {any} */ ({ lat: 47.5, lon: 10.7 });
  assert.deepEqual(neededValues(), { groups: ['wind'], place: state.map.inspectedPoint });
  await ModelGrid.load(inD2, now);
  await settle(() => !Number.isNaN(sampleLayer(ModelGrid.fieldAt(now, inD2), 'clouds', 47.5, 10.7)));
  state.map.inspectedPoint = null;

  // Nach dem Ende von ICON-D2 übernimmt ICON-EU mit seinem gröberen Gitter
  const later = runMs + 16 * HOUR;
  await ModelGrid.load(inD2, later);
  await settle(() => Boolean(ModelGrid.fieldAt(later, inD2)?.isComplete));
  assert.equal(ModelGrid.fieldAt(later, inD2).lattice.step, 0.125);
  assert.equal(callsTo('open-meteo.com').length, 0);

  // Auch weit herausgezoomt und außerhalb von ICON-D2
  for (const bounds of [{ south: 41, north: 43, west: 12, east: 13.5 }, { south: 40, north: 60, west: 0, east: 20 }]) {
    await ModelGrid.load(bounds, now);
    await settle(() => Boolean(ModelGrid.fieldAt(now, bounds)?.isComplete));
    const { lattice } = ModelGrid.fieldAt(now, bounds);
    assert.ok(lattice.rows * lattice.cols <= VIEW_POINTS.packed);
  }
  assert.equal(callsTo('open-meteo.com').length, 0);
  now = runMs + 30 * HOUR;
  assert.deepEqual(ValuePacks.stepsAt(now), [], 'zu alte Läufe gelten nicht mehr');
  state.map.activeOverlay = 'precip';
});

test('außerhalb Europas fragt die Karte Open-Meteo, am Rand nur nach den fehlenden Punkten', async (t) => {
  const now = Date.parse('2026-12-13T09:20Z');
  t.mock.method(Date, 'now', () => now);
  serve(manifestOf({ eu: { run: '2026-12-13T06:00Z', hours: 60, levels: EU_LEVELS } }));
  const overseas = { south: 40, north: 41, west: -75, east: -73.6 };
  await ModelGrid.load(overseas, now);
  assert.equal(callsTo('open-meteo.com').length, 1);
  assert.ok(!usesOwnFiles(overseas, now));
  assert.ok(ModelGrid.fieldAt(now, overseas).isComplete);

  const border = { south: 33, north: 37, west: 20, east: 26 };
  await ModelGrid.load(border, now);
  const { step } = ModelGrid.latticeFor(border, now);
  const asked = new URL(callsTo('open-meteo.com')[1]).searchParams.get('latitude').split(',').map(Number);
  assert.ok(asked.every((lat) => lat < Math.ceil(35 / step) * step) && asked.length <= VIEW_POINTS.rain, 'nur südlich des Modells');
  await settle(() => Boolean(ModelGrid.fieldAt(now, border)?.isComplete));
});

test('fallen die Dateien aus, springt Open-Meteo ein', async (t) => {
  const now = Date.parse('2026-12-14T09:20Z');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  isDown = true;
  t.after(() => { isDown = false; });
  serve(manifestOf({ eu: { run: '2026-12-14T06:00Z', hours: 60, levels: EU_LEVELS } }));
  const bounds = { south: 50, north: 51, west: 3, east: 4.5 };
  await ModelGrid.load(bounds, now);
  await settle(() => Boolean(ModelGrid.fieldAt(now, bounds)?.isComplete));
  assert.equal(callsTo('open-meteo.com').length, 1);
  assert.equal(nearestPoint(ModelGrid.fieldAt(now, bounds), 50.5, 3.7).elevation, 100);
});
