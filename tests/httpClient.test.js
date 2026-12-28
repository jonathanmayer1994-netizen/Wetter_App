import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installStorage } from './helpers/browser.js';

const storage = installStorage();
const { HttpStatusError, clearHttpCache, resilientFetch } = await import('../httpClient.js');

const realFetch = globalThis.fetch;
const realNow = Date.now;
/** @type {{ calls: string[], answer: (url: string) => any }} */
let net;
let shift = 0;
let host = 0;
/** Jede Prüfung bekommt einen eigenen Dienst, damit keine Pause nachwirkt. */
let url = '';

beforeEach(async () => {
  await clearHttpCache();
  shift = 0;
  Date.now = () => realNow() + shift;
  url = `https://dienst${++host}.example.org/v1/forecast`;
  net = { calls: [], answer: () => ({ n: net.calls.length }) };
  globalThis.fetch = /** @type {any} */ (async (address, { signal }) => {
    net.calls.push(String(address));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); });
    });
    const answer = net.answer(String(address));
    if (answer instanceof Error) throw answer;
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer));
  });
});
afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow; });

const fails = (status, body = {}, headers = {}) => () => new Response(JSON.stringify(body), { status, headers });
const minutes = (n) => n * 60 * 1000;

test('gleiche Anfragen teilen sich einen Abruf, jeder bekommt eine eigene Kopie', async () => {
  const [a, b] = await Promise.all([resilientFetch(url), resilientFetch(url)]);
  assert.deepEqual([a, b], [{ n: 1 }, { n: 1 }]);
  a.n = 99;
  assert.deepEqual(await resilientFetch(url), { n: 1 }, 'eine Änderung beim Empfänger verändert den Speicher nicht');
  assert.equal(net.calls.length, 1);
});

test('nach Ablauf der Frist und auf Wunsch wird neu gefragt', async () => {
  await resilientFetch(url, { ttlMs: minutes(10) });
  shift = minutes(9);
  assert.equal((await resilientFetch(url, { ttlMs: minutes(10) })).n, 1);
  shift = minutes(11);
  assert.equal((await resilientFetch(url, { ttlMs: minutes(10) })).n, 2);
  assert.equal((await resilientFetch(url, { ttlMs: minutes(10), forceRefresh: true })).n, 3);
  await resilientFetch(`${url}?ohne`, { ttlMs: 0 });
  await resilientFetch(`${url}?ohne`, { ttlMs: 0 });
  assert.equal(net.calls.length, 5, 'mit Frist 0 wird nichts gespeichert');
});

test('zweimal neu laden kostet nur einen Abruf, nach der Mindestzeit und nach einem Ausfall wird wieder gefragt', async () => {
  const reload = { ttlMs: minutes(60), minAgeMs: minutes(10), forceRefresh: true };
  await resilientFetch(url, { ttlMs: minutes(60) });
  shift = minutes(9);
  assert.equal((await resilientFetch(url, reload)).n, 1);
  shift = minutes(11);
  assert.equal((await resilientFetch(url, reload)).n, 2);
  assert.equal((await resilientFetch(url, reload)).n, 2);
  // Die Mindestzeit verlängert nie die eigentliche Frist
  shift = minutes(14);
  assert.equal((await resilientFetch(url, { ...reload, ttlMs: minutes(2) })).n, 3);
  net.answer = fails(503);
  shift = minutes(40);
  assert.equal((await resilientFetch(url, reload)).n, 3, 'im Ausfall hilft der alte Stand');
  net.answer = () => ({ n: 'wieder da' });
  assert.equal((await resilientFetch(url, reload)).n, 'wieder da', 'danach gilt keine Wartezeit');
});

test('ein Abruf endet erst, wenn niemand mehr wartet', async () => {
  const [first, second, only] = [new AbortController(), new AbortController(), new AbortController()];
  const leaving = resilientFetch(url, { signal: first.signal });
  const staying = resilientFetch(url, { signal: second.signal });
  setTimeout(() => first.abort(), 1);
  await assert.rejects(leaving, { name: 'AbortError' });
  assert.deepEqual(await staying, { n: 1 });

  const alone = resilientFetch(`${url}?allein`, { signal: only.signal });
  setTimeout(() => only.abort(), 1);
  await assert.rejects(alone, { name: 'AbortError' });
  assert.deepEqual(await resilientFetch(`${url}?allein`), { n: 3 }, 'danach beginnt ein neuer Abruf');
});

test('bei einem Ausfall kommt die letzte Antwort mit ihrer wirklichen Uhrzeit', async () => {
  const metas = [];
  const options = { ttlMs: minutes(5), staleTtlMs: minutes(60), onMeta: (m) => metas.push(m) };
  await resilientFetch(url, options);
  const loadedAt = metas[0].fetchedAt;
  shift = minutes(20);
  for (const outage of [() => new TypeError('Failed to fetch'), fails(500), fails(503)]) {
    net.answer = outage;
    assert.deepEqual(await resilientFetch(url, options), { n: 1 });
    assert.deepEqual(metas.at(-1), { fetchedAt: loadedAt, stale: true });
  }
  await assert.rejects(resilientFetch(url, { ...options, allowStaleOnError: false }), { status: 503 });
  shift = minutes(70);
  await assert.rejects(resilientFetch(url, options), { status: 503 }, 'zu alte Antworten zählen nicht mehr');
});

test('eine falsche Anfrage wird gemeldet und nicht mit alten Werten verdeckt', async () => {
  await resilientFetch(url);
  net.answer = fails(404, { reason: 'Unbekannter Ort' });
  await assert.rejects(resilientFetch(url, { forceRefresh: true }), (err) => err instanceof HttpStatusError && err.status === 404
    && err.message === `HTTP 404 von ${new URL(url).hostname}: Unbekannter Ort`);
});

test('nach „zu viele Anfragen“ bleibt der Dienst so lange ungefragt, wie er es verlangt', async () => {
  net.answer = fails(429, { reason: 'Minutely API request limit exceeded. Please try again in one minute.' });
  await assert.rejects(resilientFetch(url), { status: 429 });
  net.answer = () => ({ ok: true });
  await assert.rejects(resilientFetch(`${url}?anders`), /macht noch \d+ Sekunden Pause/);
  assert.equal(net.calls.length, 1);
  assert.ok(storage.get('bw_api_cooldowns_v1').includes(new URL(url).hostname), 'die Pause übersteht einen Neustart');
  const elevation = `${new URL(url).origin}/v1/elevation`;
  assert.deepEqual(await resilientFetch(elevation), { ok: true }, 'Höhenabfragen zählen getrennt');
  shift = minutes(1.1);
  assert.deepEqual(await resilientFetch(`${url}?anders`), { ok: true });
});

test('die Länge der Pause folgt der Kopfzeile, sonst dem Grund, höchstens aber 30 Minuten', async () => {
  const pause = async (name, body, headers) => {
    const address = `https://${name}-${host}.example.org/a`;
    net.answer = fails(429, body, headers);
    return resilientFetch(address).then(() => null, (err) => err.retryAfterMs);
  };
  assert.equal(await pause('kopf', {}, { 'Retry-After': '40' }), 40 * 1000);
  assert.equal(await pause('kurz', {}, { 'Retry-After': '1' }), 15 * 1000);
  assert.equal(await pause('lang', {}, { 'Retry-After': '86400' }), minutes(30));
  assert.equal(await pause('tag', { reason: 'Daily API request limit exceeded.' }), minutes(30));
  assert.equal(await pause('ohne', {}), 90 * 1000);
});

test('antwortet ein Dienst nicht, nennt die Meldung die Wartezeit', async () => {
  globalThis.fetch = /** @type {any} */ ((_, { signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
  await assert.rejects(resilientFetch(url, { timeoutMs: 20 }), new RegExp(`^Error: ${new URL(url).hostname} hat nach 0 Sekunden nicht geantwortet$`));
});

test('eine Vorhersage von gestern gilt nach Mitternacht nicht mehr als frisch', async () => {
  const day = (offset) => new Date(realNow() + offset * 86400000).toISOString().slice(0, 10);
  const untilMidnight = 86400000 - (realNow() % 86400000);
  net.answer = () => ({ n: net.calls.length, utc_offset_seconds: 0, daily: { time: [day(0), day(1)] } });
  const options = { ttlMs: 3 * 86400000, staleTtlMs: 7 * 86400000 };
  await resilientFetch(url, options);
  shift = untilMidnight + 1000;
  assert.equal((await resilientFetch(url, options)).n, 2);
  net.answer = fails(500);
  shift = untilMidnight + 86400000 + 1000;
  await assert.rejects(resilientFetch(url, options), { status: 500 }, 'liegen alle Tage zurück, hilft auch die alte Antwort nicht');
});

test('kleine Antworten: umgeformt wird vor dem Speichern', async () => {
  const options = { transformResponse: (json) => json.n * 10, cacheKey: 'eigener-schluessel' };
  assert.equal(await resilientFetch(url, options), 10);
  assert.equal(await resilientFetch(`${url}?andere-adresse`, options), 10, 'es zählt der eigene Schlüssel');
});
