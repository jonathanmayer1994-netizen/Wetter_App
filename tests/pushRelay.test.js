import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256Hex,
  timingSafeEqualHex,
  extractBearerToken,
  roundCoord,
  validateDeviceRegistration,
  buildCorsHeaders
} from '../services/push-relay/src/security.mjs';
import { getApnsProviderJwt, resetApnsJwtCache } from '../services/push-relay/src/apns.mjs';
import { handleRequest } from '../services/push-relay/src/worker.mjs';

function createMockD1() {
  const devices = new Map();
  const rateLimits = new Map();

  return {
    _devices: devices,
    prepare(sql) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      return {
        _params: [],
        bind(...params) {
          this._params = params;
          return this;
        },
        async first() {
          if (normalized.startsWith('SELECT window_start, count FROM rate_limits')) {
            return rateLimits.get(this._params[0]) || null;
          }
          if (normalized.startsWith('SELECT device_hash FROM devices')) {
            const row = devices.get(this._params[0]);
            return row ? { device_hash: row.device_hash } : null;
          }
          if (normalized.startsWith('SELECT COUNT(*) AS cnt FROM devices')) {
            return { cnt: devices.size };
          }
          if (normalized.startsWith('SELECT platform, push_target, apns_env FROM devices')) {
            return devices.get(this._params[0]) || null;
          }
          return null;
        },
        async run() {
          if (normalized.startsWith('INSERT INTO rate_limits')) {
            rateLimits.set(this._params[0], { window_start: this._params[1], count: 1 });
          } else if (normalized.startsWith('UPDATE rate_limits')) {
            const row = rateLimits.get(this._params[1]);
            if (row) row.count = this._params[0];
          } else if (normalized.startsWith('INSERT INTO devices')) {
            const [hash, platform, push_target, apns_env, lat_rounded, lon_rounded, tz, rules_json, updated_at, created_at] = this._params;
            devices.set(hash, { device_hash: hash, platform, push_target, apns_env, lat_rounded, lon_rounded, tz, rules_json, updated_at, created_at });
          } else if (normalized.startsWith('DELETE FROM devices WHERE device_hash = ?')) {
            devices.delete(this._params[0]);
          } else if (normalized.startsWith('DELETE FROM rate_limits WHERE bucket_key LIKE ?')) {
            const suffix = String(this._params[0]).replace(/^%/, '');
            for (const k of rateLimits.keys()) {
              if (k.endsWith(suffix)) rateLimits.delete(k);
            }
          }
          return { success: true };
        }
      };
    }
  };
}

test('security helpers: sha256, timingSafeEqualHex, roundCoord, bearer parsing', async () => {
  const h1 = await sha256Hex('secret-value');
  const h2 = await sha256Hex('secret-value');
  const h3 = await sha256Hex('other-value');
  assert.equal(h1.length, 64);
  assert.equal(timingSafeEqualHex(h1, h2), true);
  assert.equal(timingSafeEqualHex(h1, h3), false);
  assert.equal(timingSafeEqualHex('', ''), false);
  assert.equal(roundCoord(47.6949), 47.69);
  assert.equal(roundCoord(10.3451), 10.35);

  const req = new Request('https://relay.example/v1/devices/me', {
    headers: { Authorization: `Bearer ${'a'.repeat(48)}` }
  });
  assert.equal(extractBearerToken(req), 'a'.repeat(48));
});

test('validateDeviceRegistration enforces bounds, rounding, and allowed push endpoints', () => {
  const validApns = validateDeviceRegistration({
    platform: 'apns',
    pushTarget: 'a'.repeat(64),
    apnsEnv: 'sandbox',
    lat: 47.6949,
    lon: 10.3449,
    rules: { briefingAlert: true, briefingTime: '06:30', windThreshold: 250 }
  });
  assert.equal(validApns.ok, true);
  assert.equal(validApns.data.latRounded, 47.69);
  assert.equal(validApns.data.rules.windThreshold, 140);

  const badEndpoint = validateDeviceRegistration({
    platform: 'webpush',
    pushTarget: { endpoint: 'https://evil.example.com/hook', keys: { p256dh: 'x', auth: 'y' } },
    lat: 47.69,
    lon: 10.34
  });
  assert.equal(badEndpoint.ok, false);

  const goodWeb = validateDeviceRegistration({
    platform: 'webpush',
    pushTarget: { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'k1', auth: 'a1' } },
    lat: 47.69,
    lon: 10.34
  });
  assert.equal(goodWeb.ok, true);
});

test('buildCorsHeaders restricts Origin to configured allowlist', () => {
  const allowed = new Request('https://relay.example/v1/health', {
    headers: { Origin: 'https://jonathanmayer1994-netizen.github.io' }
  });
  const denied = new Request('https://relay.example/v1/health', {
    headers: { Origin: 'https://attacker.example' }
  });
  assert.equal(
    buildCorsHeaders(allowed, 'https://jonathanmayer1994-netizen.github.io')['Access-Control-Allow-Origin'],
    'https://jonathanmayer1994-netizen.github.io'
  );
  assert.equal(
    buildCorsHeaders(denied, 'https://jonathanmayer1994-netizen.github.io')['Access-Control-Allow-Origin'],
    undefined
  );
});

test('getApnsProviderJwt generates ES256 JWT and caches it for 50 minutes', async () => {
  resetApnsJwtCache();
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const b64 = Buffer.from(pkcs8).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;

  const t1 = await getApnsProviderJwt({ keyP8: pem, keyId: 'KEY123', teamId: 'TEAM123' }, 1000);
  const t2 = await getApnsProviderJwt({ keyP8: pem, keyId: 'KEY123', teamId: 'TEAM123' }, 1500);
  const t3 = await getApnsProviderJwt({ keyP8: pem, keyId: 'KEY123', teamId: 'TEAM123' }, 1000 + 3001);

  assert.equal(t1.split('.').length, 3);
  assert.equal(t1, t2, 'JWT must be reused within 50-minute window');
  assert.notEqual(t1, t3, 'JWT must refresh after 50-minute window');
});

test('worker full lifecycle: health, auth guard, PUT upsert, and GDPR DELETE', async () => {
  const db = createMockD1();
  const env = { DB: db, ALLOWED_ORIGINS: 'https://jonathanmayer1994-netizen.github.io', APP_ENV: 'test', MAX_DEVICES: '10' };
  const secret = 's'.repeat(48);

  const health = await handleRequest(new Request('https://relay.example/v1/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const unauth = await handleRequest(new Request('https://relay.example/v1/devices/me', { method: 'DELETE' }), env);
  assert.equal(unauth.status, 401);

  const putRes = await handleRequest(new Request('https://relay.example/v1/devices/me', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      platform: 'apns',
      pushTarget: 'b'.repeat(64),
      apnsEnv: 'sandbox',
      lat: 47.694,
      lon: 10.344,
      rules: { briefingAlert: true, briefingTime: '07:00' }
    })
  }), env);
  assert.equal(putRes.status, 200);
  assert.equal(db._devices.size, 1);

  const delRes = await handleRequest(new Request('https://relay.example/v1/devices/me', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${secret}` }
  }), env);
  assert.equal(delRes.status, 200);
  assert.equal(db._devices.size, 0);
});
