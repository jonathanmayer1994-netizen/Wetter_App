import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installStorage } from './helpers/browser.js';
import {
  clearDeviceSecret, fetchRelayConfig, getDeviceSecretFingerprint, getOrCreateDeviceSecret, isPushRelayEnabled, PUSH_RELAY_URL, registerDevice,
  sendRelayTestPush, setPushRelayEnabled, subscribeWebPush, unregisterDevice, updateDeviceLocation
} from '../core/pushRelayClient.js';
import { base64UrlDecode, buildVapidJwt, encryptWebPushPayload, sendWebPushNotification } from '../services/push-relay/src/webpush.mjs';

const entries = installStorage();
const realFetch = globalThis.fetch;
let calls = [];
let answer = { status: 200, body: { ok: true } };
beforeEach(() => {
  entries.clear();
  calls = [];
  answer = { status: 200, body: { ok: true } };
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), ...init, sent: init.body ? JSON.parse(init.body) : null });
    return new Response(answer.body === null ? 'kein JSON' : JSON.stringify(answer.body), { status: answer.status });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

test('die Kennung des Geräts ist zufällig, bleibt gleich und lässt sich verwerfen', async () => {
  const first = getOrCreateDeviceSecret();
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(getOrCreateDeviceSecret(), first);
  assert.match(await getDeviceSecretFingerprint(first), /^[0-9a-f]{8}$/);
  clearDeviceSecret();
  assert.notEqual(getOrCreateDeviceSecret(), first);
  entries.set('bw_push_relay_device_secret', JSON.stringify('zu kurz'));
  assert.match(getOrCreateDeviceSecret(), /^[A-Za-z0-9_-]{43}$/, 'eine beschädigte Kennung wird ersetzt');
});

test('die Anmeldung merkt sich die App', () => {
  assert.equal(isPushRelayEnabled(), false);
  setPushRelayEnabled(true);
  assert.equal(isPushRelayEnabled(), true);
  setPushRelayEnabled(false);
  assert.equal(isPushRelayEnabled(), false);
});

test('Anfragen: gerundeter Ort, Kennung nur bei Geräteanfragen, Allergene nur mit Pollen-Alarm', async () => {
  const secret = getOrCreateDeviceSecret();
  await fetchRelayConfig();
  const device = { pushTarget: { endpoint: 'https://web.push.apple.com/x' }, lat: 47.69482, lon: 10.34891, tz: 'Europe/Berlin', rules: { severeAlert: true } };
  await registerDevice({ ...device, pollenProfile: null });
  await registerDevice({ ...device, pollenProfile: { allergens: ['birch'] } });
  await updateDeviceLocation({ lat: 47.7267, lon: 10.3168, tz: 'Europe/Berlin', locName: 'Kempten' });
  await sendRelayTestPush('briefing');
  await unregisterDevice();

  assert.deepEqual(calls.map((c) => [c.method, c.url.replace(PUSH_RELAY_URL, '')]), [
    ['GET', '/v1/config'], ['PUT', '/v1/devices/me'], ['PUT', '/v1/devices/me'], ['PATCH', '/v1/devices/me/location'], ['POST', '/v1/devices/me/test'], ['DELETE', '/v1/devices/me']
  ]);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.ok(calls.slice(1).every((c) => c.headers.Authorization === `Bearer ${secret}`));
  assert.deepEqual([calls[1].sent.lat, calls[1].sent.lon, 'pollenProfile' in calls[1].sent], [47.69, 10.35, false]);
  assert.deepEqual(calls[2].sent.pollenProfile.allergens, ['birch']);
  assert.deepEqual([calls[3].sent.lat, calls[3].sent.locName, calls[4].sent.kind], [47.73, 'Kempten', 'briefing']);
});

test('Fehler des Dienstes kommen als Status an, auch ohne lesbare Antwort', async () => {
  answer = { status: 503, body: null };
  assert.deepEqual(await fetchRelayConfig(), { ok: false, status: 503, data: null });
});

test('ein neuer Schlüssel des Dienstes meldet den Browser neu an', async () => {
  const key = Buffer.from(Uint8Array.from({ length: 65 }, (_, i) => i)).toString('base64url');
  const other = Buffer.from(new Uint8Array(65)).toString('base64url');
  const log = [];
  const subscriptionFor = (raw) => ({ options: { applicationServerKey: base64UrlDecode(raw).buffer }, unsubscribe: async () => { log.push('ab'); }, toJSON: () => ({ endpoint: raw.slice(0, 4) }) });
  let current = subscriptionFor(other);
  const manager = { getSubscription: async () => current, subscribe: async () => { log.push('an'); current = subscriptionFor(key); return current; } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: { ready: Promise.resolve({ pushManager: manager }) } } });
  await subscribeWebPush(key);
  assert.deepEqual(log, ['ab', 'an']);
  await subscribeWebPush(key);
  assert.deepEqual(log, ['ab', 'an'], 'mit gleichem Schlüssel bleibt die Anmeldung');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  await assert.rejects(subscribeWebPush(key), /kann keine Mitteilungen empfangen/);
});

// --- Verschlüsselung auf dem Weg zum Browser (RFC 8291) ------------------------------------------------------

const encoder = new TextEncoder();
const join = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
const expand = async (prk, info, length) => (await hmac(prk, join(encoder.encode(info), [1]))).slice(0, length);

/** Entschlüsselt wie der Browser des Empfängers. */
async function decrypt(body, browser) {
  const bytes = new Uint8Array(body);
  const [salt, server, sealed] = [bytes.slice(0, 16), bytes.slice(21, 21 + bytes[20]), bytes.slice(21 + bytes[20])];
  const serverKey = await crypto.subtle.importKey('raw', server, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: serverKey }, browser.privateKey, 256));
  const ikm = (await hmac(await hmac(browser.auth, shared), join(encoder.encode('WebPush: info\0'), browser.publicRaw, server, [1]))).slice(0, 32);
  const prk = await hmac(salt, ikm);
  const key = await crypto.subtle.importKey('raw', await expand(prk, 'Content-Encoding: aes128gcm\0', 16), 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await expand(prk, 'Content-Encoding: nonce\0', 12) }, key, sealed));
  assert.equal(plain.at(-1), 2, 'Abschlusszeichen nach RFC 8188');
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function newBrowser() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { privateKey: pair.privateKey, publicRaw, auth, keys: { p256dh: Buffer.from(publicRaw).toString('base64url'), auth: Buffer.from(auth).toString('base64url') } };
}

test('nur der Browser des Empfängers kann die Mitteilung lesen', async () => {
  const browser = await newBrowser();
  const text = JSON.stringify({ title: '📊 Täglicher Bericht', body: 'Sonnig, 14 °C in Kempten' });
  const sealed = await encryptWebPushPayload(text, browser.keys.p256dh, browser.keys.auth);
  assert.equal(await decrypt(sealed, browser), text);
  const stranger = await newBrowser();
  await assert.rejects(decrypt(sealed, { ...stranger, auth: browser.auth }));
});

test('Versand mit Absenderausweis (VAPID); ein abgemeldeter Browser wird erkannt', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const env = {
    VAPID_PUBLIC_KEY: Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url'),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d
  };
  const jwt = await buildVapidJwt({ audience: 'https://web.push.apple.com', publicKeyB64u: env.VAPID_PUBLIC_KEY, privateKeyB64u: env.VAPID_PRIVATE_KEY, nowSec: 1700000000 });
  const [head, claims, signature] = jwt.split('.');
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, Buffer.from(signature, 'base64url'), encoder.encode(`${head}.${claims}`)));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url').toString()).aud, 'https://web.push.apple.com');

  const browser = await newBrowser();
  const subscription = { endpoint: 'https://web.push.apple.com/abc', keys: browser.keys };
  let sent = null;
  const send = (status, extra = {}) => sendWebPushNotification({
    subscription, payload: { title: 'Test', body: 'Hallo iPhone' }, env, fetchImpl: async (url, init) => { sent = { url, ...init }; return new Response(null, { status }); }, ...extra
  });
  assert.deepEqual(await send(201), { ok: true, status: 201, gone: false });
  assert.match(sent.headers.Authorization, /^vapid t=.+, k=/);
  assert.equal(sent.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(JSON.parse(await decrypt(sent.body, browser)).body, 'Hallo iPhone');
  assert.equal((await send(410)).gone, true);
  assert.equal((await send(201, { env: {} })).skipped, true);
});
