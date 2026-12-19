import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PUSH_RELAY_URL,
  roundRelayCoord,
  generateDeviceSecret,
  normalizeRelayBaseUrl,
  isPushRelayEnabled,
  setPushRelayEnabled,
  getOrCreateDeviceSecret,
  clearDeviceSecret,
  registerDevice,
  unregisterDevice,
  sendRelayTestPush,
  checkRelayHealth
} from '../core/pushRelayClient.js';
import { buildVapidJwt, sendWebPushTrigger } from '../services/push-relay/src/webpush.mjs';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

test('roundRelayCoord rounds to 0.01 degree and rejects invalid input', () => {
  assert.equal(roundRelayCoord(47.6949), 47.69);
  assert.equal(roundRelayCoord(10.3451), 10.35);
  assert.ok(Number.isNaN(roundRelayCoord('invalid')));
});

test('generateDeviceSecret produces unique URL-safe secrets >= 32 chars', () => {
  const s1 = generateDeviceSecret();
  const s2 = generateDeviceSecret();
  assert.match(s1, /^[A-Za-z0-9_-]{32,128}$/);
  assert.match(s2, /^[A-Za-z0-9_-]{32,128}$/);
  assert.notEqual(s1, s2);
});

test('normalizeRelayBaseUrl enforces HTTPS except localhost', () => {
  assert.equal(normalizeRelayBaseUrl(DEFAULT_PUSH_RELAY_URL + '/'), DEFAULT_PUSH_RELAY_URL);
  assert.equal(normalizeRelayBaseUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(normalizeRelayBaseUrl('http://evil.example.com'), null);
  assert.equal(normalizeRelayBaseUrl('not-a-url'), null);
});

test('feature flag and device secret storage helpers behave cleanly', () => {
  const storage = makeMemoryStorage();
  assert.equal(isPushRelayEnabled(storage), false);
  setPushRelayEnabled(true, storage);
  assert.equal(isPushRelayEnabled(storage), true);
  setPushRelayEnabled(false, storage);
  assert.equal(isPushRelayEnabled(storage), false);

  const sec1 = getOrCreateDeviceSecret(storage);
  const sec2 = getOrCreateDeviceSecret(storage);
  assert.equal(sec1, sec2);
  clearDeviceSecret(storage);
  const sec3 = getOrCreateDeviceSecret(storage);
  assert.notEqual(sec1, sec3);
});

test('pushRelayClient sends Bearer auth and rounded coordinates', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true })
    };
  };
  const secret = generateDeviceSecret();

  const h = await checkRelayHealth({ fetchImpl: mockFetch });
  assert.equal(h.ok, true);
  assert.equal(calls[0].url, `${DEFAULT_PUSH_RELAY_URL}/v1/health`);

  const reg = await registerDevice({
    deviceSecret: secret,
    platform: 'apns',
    pushTarget: 'a'.repeat(64),
    apnsEnv: 'sandbox',
    lat: 47.69482,
    lon: 10.34891,
    tz: 'Europe/Berlin',
    rules: { severeAlert: true },
    fetchImpl: mockFetch
  });
  assert.equal(reg.ok, true);
  const parsedBody = JSON.parse(calls[1].init.body);
  assert.equal(parsedBody.lat, 47.69);
  assert.equal(parsedBody.lon, 10.35);
  assert.equal(parsedBody.apnsEnv, 'sandbox');
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${secret}`);

  const testRes = await sendRelayTestPush({ deviceSecret: secret, fetchImpl: mockFetch });
  assert.equal(testRes.ok, true);
  assert.equal(calls[2].init.method, 'POST');

  const del = await unregisterDevice({ deviceSecret: secret, fetchImpl: mockFetch });
  assert.equal(del.ok, true);
  assert.equal(calls[3].init.method, 'DELETE');
});

test('buildVapidJwt and sendWebPushTrigger work with real WebCrypto P-256 keys', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pubB64u = Buffer.from(rawPub).toString('base64url');
  const privB64u = jwk.d;

  const skipped = await sendWebPushTrigger({
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' },
    env: {}
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'VAPID_NOT_CONFIGURED');

  const jwt = await buildVapidJwt({
    audience: 'https://fcm.googleapis.com',
    subject: 'mailto:support@hardcore-coiner.com',
    publicKeyB64u: pubB64u,
    privateKeyB64u: privB64u,
    nowSec: 1700000000
  });
  assert.equal(jwt.split('.').length, 3);

  let sentReq = null;
  const res = await sendWebPushTrigger({
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' },
    env: { VAPID_PUBLIC_KEY: pubB64u, VAPID_PRIVATE_KEY: privB64u },
    fetchImpl: async (url, init) => {
      sentReq = { url, init };
      return { ok: true, status: 201 };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 201);
  assert.match(sentReq.init.headers.Authorization, /^vapid t=.+, k=/);
});
