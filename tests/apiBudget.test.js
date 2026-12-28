import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installStorage, mockFetch } from './helpers/browser.js';

const storage = installStorage();
const { API_SERVICES, describeUsage, requestWeight, serviceFor, spendRequest } = await import('../core/apiBudget.js');
const { clearHttpCache, resilientFetch } = await import('../httpClient.js');
const { buildForecastUrl } = await import('../core/forecast.js');

const KEY = 'bw_api_usage_v1';
const MINUTE = 60000;
const NOW = Date.parse('2026-07-01T11:59:30Z');
const NORWAY = 'https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=1&lon=2';
beforeEach(() => storage.set(KEY, '{}'));

test('Open-Meteo zählt Orte, viele Werte und lange Zeiträume mehrfach', () => {
  const url = (query) => `https://api.open-meteo.com/v1/forecast?${query}`;
  assert.equal(requestWeight(url('latitude=1&longitude=2&hourly=temperature_2m')), 1);
  assert.equal(requestWeight(url('latitude=1,2,3&longitude=2,3,4&hourly=temperature_2m')), 3);
  assert.equal(requestWeight(url(`latitude=1&longitude=2&hourly=${Array(20).fill('a').join(',')}`)), 2);
  assert.equal(requestWeight(url('latitude=1&longitude=2&hourly=a,b&models=x,y,z,u,v,w,q,r&past_days=27&forecast_days=1')), 3.2);
  assert.ok(requestWeight(buildForecastUrl({ lat: 47, lon: 10, elevation: 700 })) > 3, 'die Vorhersage der App kostet mehrere Abrufe');
  assert.equal(requestWeight(NORWAY), 1);
});

test('alle Adressen von Open-Meteo teilen sich eine Grenze, fremde Namen nicht', () => {
  for (const host of ['api', 'air-quality-api', 'geocoding-api', 'previous-runs-api']) assert.equal(serviceFor(`https://${host}.open-meteo.com/v1/x`).id, 'open-meteo');
  assert.equal(serviceFor('https://fake-open-meteo.com.example.org/').id, 'other');
  for (const { official, own, name } of API_SERVICES) for (const [key, limit] of Object.entries(official)) assert.ok(own[key] < limit, `${name}: eigene Grenze ${key} unter der des Anbieters`);
});

test('die Grenze hält auch über den Wechsel der Minute hinweg', () => {
  let allowed = 0;
  for (let i = 0; i < 200; i++) if (spendRequest(NORWAY, { nowMs: NOW + i * 300 }).ok) allowed++;
  assert.equal(allowed, 20, '60 Sekunden über zwei Kalenderminuten');
  const refused = spendRequest(NORWAY, { nowMs: NOW + MINUTE });
  assert.equal(refused.ok, false);
  assert.ok(refused.waitMs > 0 && refused.waitMs <= 2 * MINUTE);
  assert.equal(spendRequest(NORWAY, { nowMs: NOW + MINUTE + refused.waitMs }).ok, true, 'nach der genannten Wartezeit geht es weiter');
});

test('in keinem gleitenden Fenster gehen mehr Abrufe hinaus als erlaubt, auch über Tage', () => {
  const sent = [];
  for (let ms = NOW; ms < NOW + 3 * 24 * 60 * MINUTE; ms += 47000) if (spendRequest(NORWAY, { nowMs: ms }).ok) sent.push(ms);
  const { own } = serviceFor(NORWAY);
  for (const [size, limit] of [[MINUTE, own.minute], [60 * MINUTE, own.hour], [24 * 60 * MINUTE, own.day]]) {
    const worst = Math.max(...sent.map((start) => sent.filter((ms) => ms >= start && ms < start + size).length));
    assert.ok(worst <= limit, `${worst} in ${size / MINUTE} Minuten, erlaubt ${limit}`);
  }
  assert.ok(sent.length > own.day, 'am nächsten Tag geht es weiter');
  assert.ok(storage.get(KEY).length < 3000, 'der Zähler bleibt klein');
});

test('wird es knapp, entfallen zuerst verzichtbare Abrufe', () => {
  for (let i = 0; i < 14; i++) assert.ok(spendRequest(NORWAY, { nowMs: NOW }).ok);
  assert.equal(spendRequest(NORWAY, { nowMs: NOW, optional: true }).ok, false);
  assert.equal(spendRequest(NORWAY, { nowMs: NOW }).ok, true);
});

test('kaputter Speicher und eine zurückgestellte Uhr sperren nichts dauerhaft', () => {
  storage.set(KEY, '[1,2');
  assert.equal(spendRequest(NORWAY, { nowMs: NOW }).ok, true);
  storage.set(KEY, '{"met-norway":{"minute":"x","day":null}}');
  assert.equal(spendRequest(NORWAY, { nowMs: NOW }).ok, true);
  for (let i = 0; i < 30; i++) spendRequest(NORWAY, { nowMs: NOW + 365 * 24 * 60 * MINUTE });
  assert.equal(spendRequest(NORWAY, { nowMs: NOW }).ok, true, 'Zählungen aus der Zukunft gelten nicht');
});

test('ist die Grenze erreicht, geht nichts hinaus und die gespeicherte Antwort hilft', async (t) => {
  await clearHttpCache();
  const net = mockFetch([['api.met.no', { n: 1 }]]);
  t.after(() => net.restore());
  await resilientFetch(NORWAY, { ttlMs: 1000 });
  while (spendRequest(NORWAY).ok);
  let stale = null;
  assert.deepEqual(await resilientFetch(NORWAY, { ttlMs: 1000, forceRefresh: true, onMeta: (m) => { stale = m.stale; } }), { n: 1 });
  assert.equal(stale, true, 'als veraltet gekennzeichnet');
  await assert.rejects(resilientFetch(`${NORWAY}3`), (err) => err.status === 429 && err.retryAfterMs > 0);
  assert.equal(net.calls.length, 1, 'kein weiterer Abruf hat das Gerät verlassen');
  assert.equal(describeUsage().find((s) => s.id === 'met-norway').day.used, 20);
});
