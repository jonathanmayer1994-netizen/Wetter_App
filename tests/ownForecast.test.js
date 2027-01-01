import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { USES_OWN_FORECAST, fetchForecast, hourlyFields } = await import('../core/forecast.js');
const { fetchOwnForecast } = await import('../core/ownForecast/load.js');
const { clearHttpCache } = await import('../httpClient.js');
const { countEqual, judge } = await import('../services/forecast/compare.mjs');

// Echte Dateien des Ablaufs und die Antworten von Open-Meteo aus derselben Minute (services/forecast/fixtures.mjs)
const { nowMs, latest, files, places } = JSON.parse(inflateSync(readFileSync(new URL('./fixtures/forecast/real.json.zlib', import.meta.url))).toString());
const MINUTE = 60 * 1000;

let net = null;
beforeEach(async () => { await clearHttpCache(); });
afterEach(() => { net?.restore(); net = null; });

/** Antwortet wie GitHub Pages; `changes` ersetzt einzelne Dateien. */
function serve(changes = {}, service = /** @type {any} */ (503)) {
  const answer = (url) => {
    const name = String(url).split('/vorhersage/')[1].split('?')[0];
    if (name in changes) return changes[name];
    if (name === 'latest.json') return latest;
    return files[name] ? new Response(Buffer.from(files[name], 'base64')) : 404;
  };
  net = mockFetch([['/vorhersage/', answer], ['api.open-meteo.com', service]]);
}
const load = ({ place, isMountain, isTour }, options = {}) => fetchOwnForecast(place, {
  hourly: hourlyFields(place.elevation, { isMountain, isTour }), days: 10, isMountain, isTour, nowMs, ...options
});
const ofPlace = (name) => places.find((entry) => entry.name === name);

test('Ort, Westen, Gipfel und Tour: dieselben Werte wie Open-Meteo', async (t) => {
  for (const entry of places) {
    await t.test(entry.name, async () => {
      serve();
      const differences = [];
      const counts = countEqual(await load(entry), entry.reference, {}, (...difference) => differences.push(difference));
      const all = Object.values(counts).reduce((sum, [, count]) => sum + count, 0);
      assert.ok(all > 4000, `${all} Werte verglichen`);
      assert.deepEqual(differences, []);
      assert.ok(net.calls.every((url) => url.includes('/vorhersage/')), 'ohne Open-Meteo');
    });
  }
});

test('ein Ort braucht wenige Dateien, beim zweiten Mal keine', async () => {
  serve();
  await load(places[0]);
  assert.ok(net.calls.length <= 13, `${net.calls.length} Dateien`);
  const before = net.calls.length;
  await load(places[0]);
  assert.equal(net.calls.length, before);
  await load(places[0], { forceRefresh: true });
  assert.equal(net.calls.length, before, 'auch beim Neuladen in derselben Minute nicht');
});

test('ohne gültigen Stand, außerhalb des Gebiets und ohne Höhe gibt es keine eigene Vorhersage', async () => {
  const entry = places[0];
  const cases = [
    ['abgeschaltet', { latest: { ...latest, usable: false } }], ['älter als vier Stunden', { nowMs: latest.checked * 1000 + 4 * 60 * MINUTE }],
    ['anderes Format', { latest: { ...latest, format: 2 } }], ['Prag', { place: { lat: 50.08, lon: 14.43, elevation: 200 } }],
    ['Modell fehlt', { latest: { ...latest, runs: { ...latest.runs, ifs: undefined } } }]
  ];
  for (const [name, { latest: other = latest, place = entry.place, nowMs: time = nowMs }] of /** @type {any[]} */ (cases)) {
    await clearHttpCache();
    net?.restore();
    serve({ 'latest.json': other });
    assert.equal(await load({ ...entry, place }, { nowMs: time }), null, name);
  }
  net.restore();
  serve();
  for (const place of [{ lat: 40.7, lon: -74, elevation: 10 }, { lat: 47.5, lon: 10.5, elevation: null }]) assert.equal(await load({ ...entry, place }), null);
  assert.equal(net.calls.length, 0, 'dafür wird nichts geladen');
});

test('fehlt etwas, fragt die App Open-Meteo', async () => {
  const { place, reference } = ofPlace('München');
  serve();
  await fetchForecast(place, { useOwnFiles: true, nowMs });
  const ruc = Object.keys(files).find((name) => name.startsWith('ruc/') && net.calls.some((url) => url.includes(name)));
  const old = Buffer.from(files[ruc], 'base64');
  old.writeUInt32LE(latest.runs.ruc - 1, 8);
  for (const [name, changes] of /** @type {Array<[string, any]>} */ ([
    ['Ausfall', { 'latest.json': 503 }], ['Datei fehlt', { [ruc]: 404 }], ['Datei kaputt', { [ruc]: () => new Response(new ArrayBuffer(300)) }],
    ['Lauf älter als angekündigt', { [ruc]: new Response(old) }]
  ])) {
    await clearHttpCache();
    net?.restore();
    serve(changes, reference);
    const forecast = await fetchForecast(place, { useOwnFiles: true, nowMs });
    assert.ok(net.calls.at(-1).includes('api.open-meteo.com'), name);
    assert.equal(forecast.hourly.temperature_2m[0] !== null, true, name);
  }
});

test('eingeschaltet kommt die Vorhersage aus den Dateien, ausgeschaltet wie bisher von Open-Meteo', async () => {
  const { place, reference } = ofPlace('München');
  serve({}, reference);
  const own = await fetchForecast(place, { useOwnFiles: true, nowMs });
  assert.ok(net.calls.every((url) => !url.includes('open-meteo')));
  assert.deepEqual([own.timezone, own.daily.time.length, own.hourly.time[0].slice(11), own._stale], ['Europe/Berlin', 10, '00:00', false]);
  assert.equal(USES_OWN_FORECAST, false);
  net.restore();
  serve({}, reference);
  await fetchForecast(place, { nowMs });
  assert.ok(net.calls.every((url) => url.includes('open-meteo')));
});

test('wer den Ort wechselt, bricht das Laden ab', async () => {
  serve();
  const request = new AbortController();
  request.abort();
  await assert.rejects(load(places[0], { signal: request.signal }), { name: 'AbortError' });
});

test('das Urteil des Vergleichs schaltet erst nach zwei Fehlschlägen ab und danach wieder an', () => {
  const good = { temperature_2m: [995, 1000], uv_index: [100, 100] };
  const bad = { temperature_2m: [995, 1000], uv_index: [94, 100] };
  const first = judge(bad, null, 0);
  assert.deepEqual([first.failures, first.off, first.weak], [1, false, ['uv_index']]);
  const second = judge(bad, first, 0);
  assert.deepEqual([second.failures, second.off], [2, true]);
  assert.deepEqual([judge(good, second, 0).failures, judge(good, second, 0).off], [0, false]);
  assert.equal(judge({ a: [985, 1000] }, null, 0).failures, 1, 'unter 99 % insgesamt');
});
