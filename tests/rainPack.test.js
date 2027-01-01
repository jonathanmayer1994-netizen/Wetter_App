import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { BLOCK_STEPS, PACK_VALUES, readPackBlock, wetTiles } = await import('../features/map/rainPack.js');
const { PACK_D2, PACK_RUC, PACK_STEP_MS, RainPacks, parseManifest } = await import('../features/map/rainPackSource.js');
const { RAIN_MAP_URL } = await import('../features/map/mapFiles.js');
const { blendWindows, handoverShare } = await import('../features/map/rainBlend.js');
const { D2_RASTER } = await import('../features/map/rainSources.js');
const { NO_RAIN_VALUE } = await import('../features/map/rainFile.js');
const { RainRaster } = await import('../features/map/rainGrid.js');
const { RainField } = await import('../features/map/rainField.js');
const { rainSampler } = await import('../features/map/rainSampler.js');
const { RainChance } = await import('../features/map/rainChance.js');
const { state } = await import('../core/state.js');

state.map.rangeHours = 48;

let net = null;
afterEach(() => { net?.restore(); net = null; });
const HOUR = 60 * 60 * 1000;

// Geschrieben von services/rain-map/test_rainpack.py: 14 Bilder, ein Schauer zieht je Schritt sechs Zellen nach Osten,
// das Feld ganz im Südwesten ist ohne Angabe
const folder = new URL('./fixtures/rain-map/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('latest.json', folder), 'utf8'));
const { run: RUN, steps: STEPS, blocks: BLOCKS } = manifest.models.d2;
const fileOf = (name) => {
  const bytes = readFileSync(new URL(`d2-2026121209/${name}`, folder));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
};

// --- Datei ---

test('die Dateien des Aufbereiters werden Zelle für Zelle richtig gelesen', () => {
  const read = (block, area) => {
    const tiles = wetTiles(BLOCKS[block], area, D2_RASTER);
    const buffers = tiles.filter(({ hasFile }) => hasFile).map(({ row, col }) => fileOf(`${block}-${row}-${col}.bin`));
    return readPackBlock(buffers, { tiles, area, raster: D2_RASTER, steps: Math.min(BLOCK_STEPS, STEPS - block * BLOCK_STEPS), startMs: 7 });
  };
  const first = read(0, { row0: 2, row1: 2, col0: 5, col1: 7 });
  assert.deepEqual([first.row0, first.col0, first.rows, first.cols, first.hours, first.startMs], [160, 400, 80, 240, BLOCK_STEPS, 7]);
  const at = (rain, step, row, col) => rain.rates[(step * rain.rows + row - rain.row0) * rain.cols + col - rain.col0];
  assert.deepEqual([at(first, 0, 205, 480), at(first, 0, 205, 479), at(first, 0, 204, 480), at(first, 11, 214, 559), at(first, 11, 214, 565)], [20, 0, 0, 31, 31]);
  const second = read(1, { row0: 0, row1: 9, col0: 0, col1: 9 });
  assert.deepEqual([second.rows, second.cols, second.hours], [740, 800, 2], 'der letzte Block ist kürzer');
  assert.deepEqual([at(second, 1, 210, 577), at(second, 1, 210, 578), at(second, 0, 50, 50), at(second, 0, 50, 80)], [33, 0, 255, 0]);
});

test('Bytes werden zu Raten; trocken und unbekannt bleiben verschieden', () => {
  assert.deepEqual([PACK_VALUES[0], PACK_VALUES[1], PACK_VALUES[5], PACK_VALUES[255]], [0, 10, 20, NO_RAIN_VALUE]);
  for (let code = 2; code < 255; code++) assert.ok(PACK_VALUES[code] >= PACK_VALUES[code - 1] && PACK_VALUES[code] < NO_RAIN_VALUE);
});

test('eine fremde oder abgeschnittene Datei ergibt keine Zahlen', () => {
  const area = { row0: 2, row1: 2, col0: 6, col1: 6 };
  const target = { tiles: wetTiles(BLOCKS[0], area, D2_RASTER), area, raster: D2_RASTER, steps: BLOCK_STEPS, startMs: 0 };
  for (const buffer of [new ArrayBuffer(100), fileOf('0-2-6.bin').slice(0, 60), fileOf('1-2-6.bin')]) assert.throws(() => readPackBlock([buffer], target));
});

// --- Ablage ---

const manifestOf = (runs, more = {}) => ({
  ...manifest, models: Object.fromEntries(Object.entries(runs).map(([id, run]) => [id, { run, steps: STEPS, blocks: BLOCKS }])), ...more
});

/** Ablage mit den Dateien des Beispiels, gleich für welchen Lauf */
function serve(answer) {
  net = mockFetch([
    ['latest.json', () => (typeof answer === 'number' ? answer : new Response(JSON.stringify(answer)))],
    [RAIN_MAP_URL, (url) => new Response(fileOf(url.split('/').at(-1)))]
  ]);
}

test('ein Verzeichnis mit anderem Raster oder Format wird nicht benutzt', () => {
  const { d2 } = parseManifest(manifest);
  assert.deepEqual([d2.folder, d2.endMs], ['d2-2026121209', Date.parse(RUN) + STEPS * PACK_STEP_MS]);
  for (const more of [{ format: 1 }, { tile: 100 }, { stepMinutes: 15 }, { rateMinutes: 30 }, { blockSteps: 24 }, { grid: { ...D2_RASTER, rows: 741 } }]) {
    assert.throws(() => parseManifest({ ...manifest, ...more }), /unbekanntes Format/);
  }
  assert.throws(() => parseManifest(null), /unbekanntes Format/);
  for (const change of [{ run: 'gestern' }, { steps: 0 }, { steps: 40 }, { blocks: ['1', '1'] }, { blocks: null }]) {
    assert.deepEqual(parseManifest({ ...manifest, models: { d2: { ...manifest.models.d2, ...change } } }), {}, JSON.stringify(change));
  }
});

test('ein Lauf gilt nur, solange er jung genug ist', async (t) => {
  const now = Date.parse('2026-12-10T10:00:00Z');
  t.mock.method(Date, 'now', () => now);
  serve(manifestOf({ ruc: '2026-12-10T06:00Z', d2: '2026-12-10T06:00Z' }));
  await RainPacks.check(now);
  assert.equal(RainPacks.check(now + 9 * 60 * 1000), null, 'zehn Minuten lang wird nicht neu gefragt');
  assert.ok(RainPacks.runOf('ruc', now) && RainPacks.runOf('ruc', now + 1.9 * HOUR));
  assert.equal(RainPacks.runOf('ruc', now + 2 * HOUR), null, 'sechs Stunden alt');
  assert.ok(RainPacks.runOf('d2', now + 2 * HOUR));
  assert.equal(RainPacks.runOf('d2', now + 3.1 * HOUR), null, 'zu Ende');
});

test('geladen wird nur, was der Ausschnitt braucht; Trockenes kostet keinen Abruf', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const runMs = Date.parse('2026-12-11T09:00:00Z');
  t.mock.method(Date, 'now', () => runMs + HOUR);
  serve(manifestOf({ d2: '2026-12-11T09:00Z' }));
  await RainPacks.check();
  const kept = new Map();
  const task = { area: { row0: 160, row1: 239, col0: 400, col1: 639 }, startMs: runMs - 2 * PACK_STEP_MS, endMs: runMs + 16 * PACK_STEP_MS };
  await PACK_D2.load(task, (ms, file) => kept.set((ms - runMs) / PACK_STEP_MS, file));
  assert.deepEqual(net.calls.map((url) => url.slice(RAIN_MAP_URL.length)),
    ['latest.json', 'd2-2026121109/0-2-6.bin', 'd2-2026121109/0-2-7.bin', 'd2-2026121109/1-2-6.bin', 'd2-2026121109/1-2-7.bin']);
  assert.deepEqual([kept.get(-1), kept.get(15), kept.size], [null, null, 18], 'außerhalb des Laufs gibt es keine Angabe');
  assert.deepEqual([kept.get(0).startMs, kept.get(12).startMs], [runMs, runMs + 12 * PACK_STEP_MS]);
  await PACK_D2.load({ area: { row0: 560, row1: 739, col0: 0, col1: 79 }, startMs: runMs, endMs: runMs + HOUR }, () => {});
  assert.equal(net.calls.length, 5);
  await assert.rejects(PACK_RUC.load(task, () => {}), /kein aktueller Modelllauf/);

  // Der Lauf wurde inzwischen gelöscht: Die App fragt sofort nach dem neuen, statt zehn Minuten zu warten
  net.restore();
  net = mockFetch([]);
  assert.equal(RainPacks.check(), null);
  await assert.rejects(PACK_D2.load(task, () => {}), /404/);
  await RainPacks.check();
  assert.ok(net.calls.at(-1).endsWith('latest.json'));
});

// --- Übergang ---

const SIZE = 120;
const windowOf = (rateOf, size = SIZE) => ({ row0: 0, col0: 0, rows: size, cols: size, values: Uint16Array.from({ length: size * size }, (_, i) => rateOf(Math.floor(i / size), i % size)) });
/** Zählt ohne den Rand, an dem die Umgebungen unvollständig sind */
const isInner = (i) => [Math.floor(i / SIZE), i % SIZE].every((at) => at >= 24 && at < 96);
const count = (window, test) => window.values.reduce((n, v, i) => n + (isInner(i) && test(v) ? 1 : 0), 0);

test('ICON-D2-RUC gibt in seinen letzten drei Stunden an ICON-D2 ab', () => {
  assert.deepEqual([-4, -3, -1.5, 0, 1].map((hours) => handoverShare(hours * HOUR, 0)), [1, 1, 0.5, 0, 0]);
});

test('beim Übergang bleiben Schauer so stark und die nasse Fläche so groß wie in den beiden Quellen', () => {
  // Beide Quellen zeigen gleich viele, gleich starke Schauer an verschiedenen Stellen
  const shower = (r0, c0) => (r, c) => ((r % 24 >= r0 && r % 24 < r0 + 5 && c % 24 >= c0 && c % 24 < c0 + 5) ? 400 : 0);
  const [a, b] = [windowOf(shower(2, 2)), windowOf(shower(14, 14))];
  const wet = count(a, (v) => v > 0);
  for (const share of [0.3, 0.7]) {
    const mixed = blendWindows(a, b, share);
    const heavy = count(mixed, (v) => v >= 250);
    assert.ok(heavy > 0.8 * wet && heavy < 1.25 * wet, `${share}: stark sind ${heavy} statt ${wet} Zellen`);
    assert.ok(count(mixed, (v) => v >= 10) < 1.4 * wet, 'nicht beide zugleich');
    assert.ok(mixed.values.every((v, i) => v <= Math.max(a.values[i], b.values[i])), 'nirgends stärker als in der stärkeren Quelle');
    // Beide gleich stark, aber eine nur in der halben Fläche: Der gemeinsame Teil bleibt, wie er ist
    const [half, full] = [windowOf((r) => (r < 60 ? 120 : 0)), windowOf(() => 120)];
    assert.ok(blendWindows(half, full, share).values.every((v) => v <= 120));
  }
});

test('sind sich beide einig, ändert der Übergang nichts; fehlt eine Quelle, zählt die andere', () => {
  const rain = windowOf((r) => 150 + r);
  assert.deepEqual(blendWindows(rain, rain, 0.4).values, rain.values);
  const none = windowOf(() => NO_RAIN_VALUE);
  assert.deepEqual(blendWindows(none, rain, 0.9).values, rain.values);
  assert.deepEqual(blendWindows(none, none, 0.5).values, none.values);
});

// --- Zusammenspiel in der Karte ---

const bounds = { south: 47.3, north: 47.5, west: 10.6, east: 11.4 };
/** Wartet, bis eine Weile nichts mehr geladen wurde; auch auf einem ausgelasteten Rechner */
const settle = async (isDone = () => true) => {
  for (let i = 0, quiet = 0, seen = -1; i < 400 && (quiet < 20 || !isDone()); i++) {
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    quiet = net?.calls.length === seen ? quiet + 1 : 0;
    seen = net?.calls.length;
  }
};

test('am Punkt steht, wie viele der 20 Läufe Regen zeigen', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-28T12:00:00Z'));
  const chance = readFileSync(new URL('./fixtures/rain-2km-chance.tif', import.meta.url));
  net = mockFetch([['maps.dwd.de', () => new Response(chance, { headers: { 'content-type': 'image/tiff' } })]]);
  const ms = Date.parse('2026-12-28T16:30:00Z');
  assert.equal(RainChance.runsAt(47.5, 10.4, ms), null, 'noch nicht geladen');
  await new Promise((resolve) => { RainChance.setOnChange(() => resolve(undefined)); });
  const runs = RainChance.runsAt(47.5, 10.4, ms);
  assert.ok(Number.isInteger(runs) && runs >= 0 && runs <= 20, String(runs));
  await settle();
  assert.ok(net.calls.every((url) => url.includes('Probabilities')) && net.calls.length <= 8, 'nur die Stunden um die Zeit der Leiste');
  assert.equal(RainChance.runsAt(38, 21, ms), null, 'außerhalb des Modells');
  // Das Fragen eben hat noch einen Abruf angemeldet; er soll nicht in den nächsten Test mit dessen Uhrzeit fallen
  await new Promise((resolve) => { setTimeout(resolve, 400); });
});

test('wer nur auf jetzt schaut, lädt keine zwei Tage', async (t) => {
  const now = Date.parse('2026-12-12T09:30:00Z');
  t.mock.method(Date, 'now', () => now);
  const asked = [];
  const raster = new RainRaster({
    ...PACK_D2, edition: () => 1,
    load: async ({ startMs, endMs }, keep) => {
      asked.push(endMs);
      for (let ms = startMs; ms < endMs; ms += PACK_STEP_MS) keep(ms, null);
    }
  });
  raster.request(bounds, now, 0);
  await settle(() => asked.length > 0);
  assert.deepEqual(asked, [Date.parse('2026-12-12T14:00:00Z')]);
  // Im kurzen Zeitraum bleibt es auch beim Vorausblicken bei seinen Stunden
  t.after(() => { state.map.rangeHours = 48; });
  state.map.rangeHours = 3;
  raster.request(bounds, now + 3 * HOUR, 0);
  await settle(() => !raster.timer && !raster.isLoading);
  assert.equal(Math.max(...asked), Date.parse('2026-12-12T14:00:00Z'), 'drei Stunden sind schon da, es fehlt höchstens der Rückblick');
  state.map.rangeHours = 12;
  raster.request(bounds, now + 3 * HOUR, 0);
  await settle(() => asked.length > 1);
  assert.equal(Math.max(...asked), Date.parse('2026-12-12T23:00:00Z'), 'zwölf Stunden und das Bild danach');
  const before = asked.length;
  state.map.rangeHours = 48;
  raster.request(bounds, now + 2 * HOUR, 0);
  await settle(() => asked.length > before);
  assert.equal(Math.max(...asked), Date.parse('2026-12-14T10:00:00Z'), 'wer vorausblickt, bekommt alles, damit die Leiste nicht stockt');
});

test('mit der Regenkarte zeichnen allein ihre Läufe, ohne sie die stündlichen Raster', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let now = Date.parse('2026-12-12T10:00:00Z');
  t.mock.method(Date, 'now', () => now);
  RainField.setOnChange(() => {});
  serve(manifestOf({ d2: '2026-12-12T09:00Z' }));
  // Schritt 4 beginnt um 11 Uhr und zeigt dessen erste Viertelstunde: Der Schauer liegt in den Zellen 504 bis 523
  const shownMs = Date.parse('2026-12-12T11:07:30Z');
  RainField.request(bounds, shownMs, 0);
  assert.ok(RainField.isPending(shownMs, bounds));
  await settle(() => !RainField.isPending(shownMs, bounds));
  const others = () => net.calls.filter((url) => !url.startsWith(RAIN_MAP_URL));
  assert.deepEqual(others(), [], 'kein Abruf bei den Diensten für Stundenwerte');
  assert.ok(!RainField.isPending(shownMs, bounds));
  const [lat, lon] = [D2_RASTER.lat0 + 210 * 0.02, (col) => D2_RASTER.lon0 + col * 0.03];
  const at = (ms, col) => rainSampler(RainField.momentAt(ms, bounds), [lat], [lon(col)]).rateAt(0, 0);
  const strength = PACK_VALUES[24] / 100;
  assert.deepEqual([at(shownMs, 502), at(shownMs, 510), at(shownMs, 525)].map((v) => Math.round(v * 100) / 100), [0, strength, 0]);
  const later = shownMs + PACK_STEP_MS / 2;
  assert.ok(at(later, 516) > strength * 0.95 && at(later, 516) < strength * 1.2, 'dazwischen zieht er weiter');
  const endMs = Date.parse('2026-12-12T16:00:00Z');
  assert.equal(RainField.reachMs(bounds), endMs, 'die Leiste endet mit dem Lauf');
  for (const ms of [endMs - 10 * 60 * 1000, endMs]) assert.ok(RainField.momentAt(ms, bounds)?.layers.length && !RainField.isPending(ms, bounds), 'bis dahin gibt es ein Bild');
  assert.equal(RainField.reachMs({ south: 38, north: 39, west: 20, east: 21 }), Infinity, 'in Griechenland nicht');
  assert.deepEqual(RainField.sourcesFor(bounds), ['icon-d2-run', 'icon-ruc-run']);

  // Nach Stunden wieder geöffnet, und die Antwort braucht länger: Bis dahin wird nichts Gröberes geladen
  net.restore();
  now += 13 * HOUR;
  let answer = (_response) => {};
  net = mockFetch([['latest.json', () => new Promise((resolve) => { answer = resolve; })]]);
  RainField.request(bounds, now + 3 * HOUR, 0);
  await settle();
  assert.equal(net.calls.length, 1, 'nur das Verzeichnis');
  assert.ok(RainField.isPending(now + 3 * HOUR, bounds));
  answer(new Response('', { status: 503 }));
  await settle();
  net.restore();
  now += HOUR / 2;
  serve(503);
  RainField.request(bounds, now + 3 * HOUR, 0);
  const hasFallback = () => ['maps.dwd.de', 'geosphere.at'].every((host) => others().some((url) => url.includes(host)));
  await settle(hasFallback);
  assert.ok(hasFallback(), 'die Ersatzquellen werden geladen');
  assert.ok(RainField.sourcesFor(bounds).includes('geosphere') && RainField.reachMs(bounds) === Infinity);
});
