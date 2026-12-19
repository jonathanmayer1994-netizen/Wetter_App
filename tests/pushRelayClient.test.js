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
  fetchRelayConfig,
  registerDevice,
  updateDeviceLocation,
  unregisterDevice,
  sendRelayTestPush,
  checkRelayHealth,
  getDeviceSecretFingerprint
} from '../core/pushRelayClient.js';
import {
  buildVapidJwt,
  encryptWebPushPayload,
  decryptWebPushPayloadForTest,
  sendWebPushNotification,
  sendWebPushTrigger
} from '../services/push-relay/src/webpush.mjs';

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

test('generateDeviceSecret produces unique URL-safe secrets >= 32 chars and deterministic fingerprint', async () => {
  const s1 = generateDeviceSecret();
  const s2 = generateDeviceSecret();
  assert.match(s1, /^[A-Za-z0-9_-]{32,128}$/);
  assert.match(s2, /^[A-Za-z0-9_-]{32,128}$/);
  assert.notEqual(s1, s2);
  const fp1 = await getDeviceSecretFingerprint(s1);
  const fp2 = await getDeviceSecretFingerprint(s1);
  assert.match(fp1, /^[0-9a-f]{8}$/);
  assert.equal(fp1, fp2);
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

test('pushRelayClient sends Bearer auth, fetches config, patches location, and sends briefing test', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, vapidPublicKey: 'TEST_KEY' })
    };
  };
  const secret = generateDeviceSecret();

  const h = await checkRelayHealth({ fetchImpl: mockFetch });
  assert.equal(h.ok, true);
  assert.equal(calls[0].url, `${DEFAULT_PUSH_RELAY_URL}/v1/health`);

  const cfg = await fetchRelayConfig({ fetchImpl: mockFetch });
  assert.equal(cfg.data.vapidPublicKey, 'TEST_KEY');
  assert.equal(calls[1].url, `${DEFAULT_PUSH_RELAY_URL}/v1/config`);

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
  const parsedBody = JSON.parse(calls[2].init.body);
  assert.equal(parsedBody.lat, 47.69);
  assert.equal(parsedBody.lon, 10.35);
  assert.equal(calls[2].init.headers.Authorization, `Bearer ${secret}`);

  const patchRes = await updateDeviceLocation({
    deviceSecret: secret,
    lat: 47.7267,
    lon: 10.3168,
    locName: 'Kempten',
    fetchImpl: mockFetch
  });
  assert.equal(patchRes.ok, true);
  assert.equal(calls[3].init.method, 'PATCH');
  assert.equal(JSON.parse(calls[3].init.body).lat, 47.73);

  const testRes = await sendRelayTestPush({ deviceSecret: secret, kind: 'briefing', fetchImpl: mockFetch });
  assert.equal(testRes.ok, true);
  assert.equal(calls[4].init.method, 'POST');
  assert.equal(JSON.parse(calls[4].init.body).kind, 'briefing');

  const del = await unregisterDevice({ deviceSecret: secret, fetchImpl: mockFetch });
  assert.equal(del.ok, true);
  assert.equal(calls[5].init.method, 'DELETE');
});

test('RFC 8291 aes128gcm encrypt/decrypt roundtrip and sendWebPushNotification work with real WebCrypto P-256 keys', async () => {
  // Subscriber ECDH keypair + auth secret
  const uaKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPrivateJwk = await crypto.subtle.exportKey('jwk', uaKp.privateKey);
  const uaPublicB64u = Buffer.from(new Uint8Array(await crypto.subtle.exportKey('raw', uaKp.publicKey))).toString('base64url');
  const authSecret = new Uint8Array(16);
  crypto.getRandomValues(authSecret);
  const authSecretB64u = Buffer.from(authSecret).toString('base64url');

  const original = JSON.stringify({ title: '📊 Morgenbericht', body: 'Sonnig 14°C in Kempten', type: 'briefing' });
  const encrypted = await encryptWebPushPayload(original, uaPublicB64u, authSecretB64u);
  assert.ok(encrypted.byteLength > 86 + original.length);
  const decrypted = await decryptWebPushPayloadForTest(encrypted, uaPrivateJwk, uaPublicB64u, authSecretB64u);
  assert.equal(decrypted, original);

  // VAPID ECDSA keypair
  const vapidKp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapidJwk = await crypto.subtle.exportKey('jwk', vapidKp.privateKey);
  const vapidPubB64u = Buffer.from(new Uint8Array(await crypto.subtle.exportKey('raw', vapidKp.publicKey))).toString('base64url');
  const vapidPrivB64u = vapidJwk.d;

  const skipped = await sendWebPushTrigger({
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' },
    env: {}
  });
  assert.equal(skipped.skipped, true);

  const jwt = await buildVapidJwt({
    audience: 'https://fcm.googleapis.com',
    publicKeyB64u: vapidPubB64u,
    privateKeyB64u: vapidPrivB64u,
    nowSec: 1700000000
  });
  assert.equal(jwt.split('.').length, 3);

  let captured = null;
  const res = await sendWebPushNotification({
    subscription: {
      endpoint: 'https://web.push.apple.com/abc',
      keys: { p256dh: uaPublicB64u, auth: authSecretB64u }
    },
    payload: { title: 'Test', body: 'Hallo iPhone', type: 'test' },
    env: { VAPID_PUBLIC_KEY: vapidPubB64u, VAPID_PRIVATE_KEY: vapidPrivB64u },
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return { ok: true, status: 201 };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(captured.init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(captured.init.headers['Content-Type'], 'application/octet-stream');
  assert.match(captured.init.headers.Authorization, /^vapid t=.+, k=/);
  const roundtrip = await decryptWebPushPayloadForTest(captured.init.body, uaPrivateJwk, uaPublicB64u, authSecretB64u);
  assert.equal(JSON.parse(roundtrip).body, 'Hallo iPhone');
});
