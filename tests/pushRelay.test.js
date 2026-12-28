import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256Hex,
  extractBearerToken,
  roundCoord,
  validateDeviceRegistration,
  validateLocationPatch,
  buildCorsHeaders
} from '../services/push-relay/src/security.mjs';
import { getApnsProviderJwt, resetApnsJwtCache } from '../services/push-relay/src/apns.mjs';
import { handleRequest, runScheduled } from '../services/push-relay/src/worker.mjs';
import { hoursOf, series } from './helpers/weather.js';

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
          if (normalized.startsWith('SELECT tz, rules_json FROM devices')) {
            return devices.get(this._params[0]) || null;
          }
          if (normalized.startsWith('SELECT platform, push_target, apns_env')) {
            return devices.get(this._params[0]) || null;
          }
          return null;
        },
        async all() {
          if (normalized.includes('GROUP BY lat_rounded, lon_rounded, tz')) {
            const seen = new Map();
            for (const row of devices.values()) {
              const key = `${row.lat_rounded}|${row.lon_rounded}|${row.tz}`;
              if (!seen.has(key)) {
                seen.set(key, {
                  lat_rounded: row.lat_rounded,
                  lon_rounded: row.lon_rounded,
                  tz: row.tz,
                  oldest: row.last_checked_at || 0
                });
              }
            }
            return { results: Array.from(seen.values()) };
          }
          if (normalized.includes('WHERE lat_rounded = ? AND lon_rounded = ? AND tz = ?')) {
            const [lat, lon, tz] = this._params;
            return {
              results: Array.from(devices.values()).filter(
                (r) => r.lat_rounded === lat && r.lon_rounded === lon && r.tz === tz
              )
            };
          }
          return { results: [] };
        },
        async run() {
          if (normalized.startsWith('INSERT INTO rate_limits')) {
            rateLimits.set(this._params[0], { window_start: this._params[1], count: 1 });
          } else if (normalized.startsWith('UPDATE rate_limits')) {
            const row = rateLimits.get(this._params[1]);
            if (row) row.count = this._params[0];
          } else if (normalized.startsWith('INSERT INTO devices')) {
            const [hash, platform, push_target, apns_env, lat_rounded, lon_rounded, tz, rules_json, updated_at, created_at] = this._params;
            devices.set(hash, {
              device_hash: hash, platform, push_target, apns_env, lat_rounded, lon_rounded, tz,
              rules_json, state_json: '{}', consecutive_410: 0, last_checked_at: 0, updated_at, created_at
            });
          } else if (normalized.startsWith('UPDATE devices SET lat_rounded = ?')) {
            const [lat, lon, tz, rules_json, updated_at, hash] = this._params;
            const row = devices.get(hash);
            if (row) Object.assign(row, { lat_rounded: lat, lon_rounded: lon, tz, rules_json, updated_at });
          } else if (normalized.startsWith('UPDATE devices SET state_json = ?')) {
            const [state_json, last_checked_at, hash] = this._params;
            const row = devices.get(hash);
            if (row) Object.assign(row, { state_json, consecutive_410: 0, last_checked_at });
          } else if (normalized.startsWith('UPDATE devices SET consecutive_410 = ?')) {
            const [consecutive_410, last_checked_at, hash] = this._params;
            const row = devices.get(hash);
            if (row) Object.assign(row, { consecutive_410, last_checked_at });
          } else if (normalized.startsWith('UPDATE devices SET last_checked_at = ?')) {
            const [last_checked_at, hash] = this._params;
            const row = devices.get(hash);
            if (row) row.last_checked_at = last_checked_at;
          } else if (normalized.startsWith('DELETE FROM devices WHERE updated_at < ?')) {
            for (const [k, v] of devices.entries()) {
              if (v.updated_at < this._params[0]) devices.delete(k);
            }
          } else if (normalized.startsWith('DELETE FROM devices WHERE device_hash = ?')) {
            devices.delete(this._params[0]);
          } else if (normalized.includes(' LIKE ?') && String(this._params[0]).length > 50) {
            throw new Error('D1_ERROR: LIKE or GLOB pattern too complex'); // wie das echte D1
          } else if (normalized.startsWith('DELETE FROM rate_limits WHERE substr(')) {
            for (const k of rateLimits.keys()) {
              if (k.slice(k.indexOf(':') + 1) === this._params[0]) rateLimits.delete(k);
            }
          }
          return { success: true };
        }
      };
    }
  };
}

test('security helpers: sha256, roundCoord, bearer parsing', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(roundCoord(47.6949), 47.69);
  assert.equal(roundCoord(10.3451), 10.35);

  const req = new Request('https://relay.example/v1/devices/me', {
    headers: { Authorization: `Bearer ${'a'.repeat(48)}` }
  });
  assert.equal(extractBearerToken(req), 'a'.repeat(48));
});

test('validateDeviceRegistration & validateLocationPatch enforce bounds and rounding', () => {
  const validApns = validateDeviceRegistration({
    platform: 'apns',
    pushTarget: 'a'.repeat(64),
    apnsEnv: 'sandbox',
    lat: 47.6949,
    lon: 10.3449,
    rules: { briefingAlert: true, briefingTime: '06:30', windThreshold: 250, locName: 'Kempten <script>' }
  });
  assert.equal(validApns.ok, true);
  assert.equal(validApns.data.latRounded, 47.69);
  assert.equal(validApns.data.rules.windThreshold, 140);
  assert.equal(validApns.data.rules.locName, 'Kempten script');

  const patchOk = validateLocationPatch({ lat: 47.7267, lon: 10.3168, tz: 'Europe/Berlin' });
  assert.equal(patchOk.ok, true);
  assert.equal(patchOk.data.latRounded, 47.73);
  assert.equal(patchOk.data.lonRounded, 10.32);

  assert.equal(validateLocationPatch({ lat: 99, lon: 10 }).ok, false);
});

test('buildCorsHeaders allows PATCH and restricts Origin to allowlist', () => {
  const allowed = new Request('https://relay.example/v1/health', {
    headers: { Origin: 'https://jonathanmayer1994-netizen.github.io' }
  });
  const cors = buildCorsHeaders(allowed, 'https://jonathanmayer1994-netizen.github.io');
  assert.equal(cors['Access-Control-Allow-Origin'], 'https://jonathanmayer1994-netizen.github.io');
  assert.match(cors['Access-Control-Allow-Methods'], /PATCH/);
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
  assert.equal(t1, t2);
  assert.notEqual(t1, t3);
});

test('worker full lifecycle: health, config, PUT, PATCH location, DELETE', async () => {
  const db = createMockD1();
  const validPubKey = 'B' + 'A'.repeat(86);
  const env = {
    DB: db,
    ALLOWED_ORIGINS: 'https://jonathanmayer1994-netizen.github.io',
    APP_ENV: 'staging',
    MAX_DEVICES: '10',
    VAPID_PUBLIC_KEY: validPubKey,
    VAPID_PRIVATE_KEY: 'PRIV_KEY'
  };
  const secret = 's'.repeat(48);

  const health = await handleRequest(new Request('https://relay.example/v1/health'), env);
  assert.equal(health.status, 200);
  const hJson = await health.json();
  assert.equal(hJson.capabilities.webpush, true);
  assert.equal(hJson.capabilities.apns, false);

  const cfg = await handleRequest(new Request('https://relay.example/v1/config'), env);
  assert.equal(cfg.status, 200);
  const cJson = await cfg.json();
  assert.equal(cJson.vapidPublicKey, validPubKey);
  assert.equal('VAPID_PRIVATE_KEY' in cJson, false);

  // Security regression guard: never expose a 32-byte private key through /v1/config
  const badCfg = await handleRequest(
    new Request('https://relay.example/v1/config'),
    { ...env, VAPID_PUBLIC_KEY: 'a'.repeat(43) }
  );
  const badJson = await badCfg.json();
  assert.equal(badJson.vapidPublicKey, null);
  assert.equal(badJson.webPushEnabled, false);
  assert.equal(badJson.error, 'VAPID_PUBLIC_KEY_INVALID');

  const putRes = await handleRequest(new Request('https://relay.example/v1/devices/me', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      platform: 'webpush',
      pushTarget: { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'k1', auth: 'a1' } },
      lat: 47.694,
      lon: 10.344,
      tz: 'Europe/Berlin',
      rules: { briefingAlert: true, briefingTime: '07:00', windAlert: true, windThreshold: 60 }
    })
  }), env);
  assert.equal(putRes.status, 200);
  assert.equal(db._devices.size, 1);

  const patchRes = await handleRequest(new Request('https://relay.example/v1/devices/me/location', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ lat: 48.137, lon: 11.576, locName: 'München' })
  }), env);
  assert.equal(patchRes.status, 200);
  const pJson = await patchRes.json();
  assert.equal(pJson.latRounded, 48.14);
  assert.equal(pJson.lonRounded, 11.58);

  const delRes = await handleRequest(new Request('https://relay.example/v1/devices/me', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${secret}` }
  }), env);
  assert.equal(delRes.status, 200);
  assert.equal(db._devices.size, 0);
});

test('runScheduled evaluates alerts, commits cooldowns on send, and deletes after 2x 410 Gone', async () => {
  const db = createMockD1();
  const env = { DB: db, MAX_CLUSTERS_PER_CRON: '10' };
  const nowSec = Math.floor(Date.parse('2026-07-15T09:00:00Z') / 1000); // 11:00 CEST (active window)
  const hash = await sha256Hex('a'.repeat(40));
  db._devices.set(hash, {
    device_hash: hash,
    platform: 'webpush',
    push_target: JSON.stringify({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }),
    apns_env: null,
    lat_rounded: 47.73,
    lon_rounded: 10.32,
    tz: 'Europe/Berlin',
    rules_json: JSON.stringify({ windAlert: true, windThreshold: 60, severeAlert: false, hailAlert: false, briefingAlert: false, locName: 'Kempten' }),
    state_json: '{}',
    consecutive_410: 0,
    last_checked_at: 0,
    updated_at: nowSec,
    created_at: nowSec
  });

  const stormHours = hoursOf('2026-07-15', 1, 1);
  const stormWeather = {
    utc_offset_seconds: 7200,
    current: { time: '2026-07-15T11:00', temperature_2m: 18, wind_gusts_10m: 85, precipitation: 0, weather_code: 2 },
    hourly: {
      time: stormHours, temperature_2m: series(stormHours, 18), wind_gusts_10m: series(stormHours, 85), precipitation: series(stormHours, 0), weather_code: series(stormHours, 2),
      temperature_850hPa: series(stormHours, 8), geopotential_height_850hPa: series(stormHours, 1500)
    },
    daily: { time: ['2026-07-15'], temperature_2m_max: [22], temperature_2m_min: [11], sunrise: ['2026-07-15T05:30'], sunset: ['2026-07-15T21:10'] }
  };

  const sent = [];
  const res1 = await runScheduled(env, nowSec, {
    fetchImpl: async () => ({ ok: true, json: async () => stormWeather }),
    sendWebPushNotification: async ({ payload }) => {
      sent.push(payload);
      return { ok: true, status: 201 };
    }
  });
  assert.equal(res1.sentCount, 1);
  assert.equal(sent[0].title, '💨 Böen bis 85 km/h');

  // Re-run 10 min later: cooldown must prevent duplicate wind alert!
  const res2 = await runScheduled(env, nowSec + 600, {
    fetchImpl: async () => ({ ok: true, json: async () => stormWeather }),
    sendWebPushNotification: async () => ({ ok: true, status: 201 })
  });
  assert.equal(res2.sentCount, 0);

  // Force cooldown expired and simulate 2x 410 Gone -> auto-delete device
  db._devices.get(hash).state_json = '{}';
  await runScheduled(env, nowSec + 1200, {
    fetchImpl: async () => ({ ok: true, json: async () => stormWeather }),
    sendWebPushNotification: async () => ({ ok: false, status: 410, gone: true })
  });
  assert.equal(db._devices.get(hash).consecutive_410, 1);

  const res4 = await runScheduled(env, nowSec + 1800, {
    fetchImpl: async () => ({ ok: true, json: async () => stormWeather }),
    sendWebPushNotification: async () => ({ ok: false, status: 410, gone: true })
  });
  assert.equal(res4.removedGone, 1);
  assert.equal(db._devices.size, 0);
});

const POLLEN_DAY = '2026-05-04';

function pollenEnv(db) {
  const kv = new Map();
  return {
    DB: db,
    WEATHER_CACHE: { get: async (k) => (kv.has(k) ? JSON.parse(kv.get(k)) : null), put: async (k, v) => void kv.set(k, v) },
    VAPID_PUBLIC_KEY: 'B' + 'A'.repeat(86),
    VAPID_PRIVATE_KEY: 'PRIV'
  };
}

function pollenFetch({ birch, calls, aqStatus = 200, gust = 10 }) {
  const time = hoursOf(POLLEN_DAY);
  const zeros = time.map(() => 0);
  return async (url) => {
    calls.push(String(url));
    if (String(url).includes('air-quality')) {
      return { ok: aqStatus === 200, status: aqStatus, json: async () => ({ hourly: { time, alder_pollen: zeros, birch_pollen: time.map((_, i) => birch[i] ?? 0), grass_pollen: zeros, mugwort_pollen: zeros, ragweed_pollen: zeros } }) };
    }
    return { ok: true, json: async () => ({ elevation: 700, utc_offset_seconds: 7200, current: { temperature_2m: 15, wind_gusts_10m: gust, precipitation: 0, weather_code: 1 }, hourly: { time, temperature_2m: time.map(() => 15), wind_gusts_10m: time.map(() => gust), precipitation: zeros, weather_code: time.map(() => 1) }, daily: { time: [POLLEN_DAY], sunrise: [`${POLLEN_DAY}T05:50`], sunset: [`${POLLEN_DAY}T20:35`] } }) };
  };
}

async function registerPollenDevice(env, { rules = {}, pollenProfile = { enabled: true, allergens: ['birch'], sensitivity: 'normal' }, secret = 'p'.repeat(48) } = {}) {
  const res = await handleRequest(new Request('https://relay.example/v1/devices/me', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      platform: 'webpush',
      pushTarget: { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'k1', auth: 'a1' } },
      lat: 47.73, lon: 10.32, tz: 'Europe/Berlin',
      rules: { severeAlert: false, pollenAlert: true, pollenThreshold: 2, locName: 'Kempten', ...rules },
      pollenProfile
    })
  }), env);
  assert.equal(res.status, 200);
  return sha256Hex(secret);
}

const at = (hhmm) => Math.floor(Date.parse(`${POLLEN_DAY}T${hhmm}:00+02:00`) / 1000);

test('pollen alarm: warns before the peak, once a day, again only at a higher level, never at night', async () => {
  const db = createMockD1();
  const env = pollenEnv(db);
  const hash = await registerPollenDevice(env);
  db._devices.get(hash).updated_at = at('00:00');
  const sent = [];
  const calls = [];
  const send = async ({ payload }) => { sent.push(payload); return { ok: true, status: 201 }; };
  const birch = { 12: 72, 13: 80, 14: 75, 15: 20 };
  const cron = (time, b = birch) => runScheduled(env, at(time), { fetchImpl: pollenFetch({ birch: b, calls }), sendWebPushNotification: send });

  await cron('05:50');
  assert.equal(sent.length, 0, 'quiet hours');
  assert.equal(calls.filter((u) => u.includes('air-quality')).length, 0, 'no pollen request at night');

  await cron('06:00');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'pollen');
  assert.match(sent[0].title, /Birke: hohe Pollenbelastung/);
  assert.match(sent[0].body, /Kempten: am stärksten von 12 bis 15 Uhr, höchstens 80 Pollen/);
  assert.match(sent[0].body, /Ab 16 Uhr ruhiger/);

  await cron('06:10');
  await cron('13:00');
  assert.equal(sent.length, 1, 'no repetition on the same day');
  assert.equal(calls.filter((u) => u.includes('air-quality')).length, 1, 'forecast comes from the cache');

  env.WEATHER_CACHE = pollenEnv(db).WEATHER_CACHE;
  await cron('13:10', { 15: 340 });
  assert.equal(sent.length, 2);
  assert.match(sent[1].title, /sehr hohe Pollenbelastung/);
});

test('pollen alarm: threshold, foreign allergens and missing consent stay silent', async () => {
  for (const opts of [
    { rules: { pollenThreshold: 4 } },
    { pollenProfile: { enabled: true, allergens: ['grass'], sensitivity: 'normal' } },
    { pollenProfile: null },
    { rules: { pollenAlert: false } }
  ]) {
    const db = createMockD1();
    const env = pollenEnv(db);
    const hash = await registerPollenDevice(env, opts);
    db._devices.get(hash).updated_at = at('00:00');
    const res = await runScheduled(env, at('08:00'), { fetchImpl: pollenFetch({ birch: { 12: 80 }, calls: [] }), sendWebPushNotification: async () => ({ ok: true }) });
    assert.equal(res.sentCount, 0, JSON.stringify(opts));
  }
});

test('pollen alarm: a failing pollen service never blocks weather warnings', async () => {
  const db = createMockD1();
  const env = pollenEnv(db);
  const hash = await registerPollenDevice(env, { rules: { windAlert: true, windThreshold: 60 } });
  db._devices.get(hash).updated_at = at('00:00');
  const sent = [];
  await runScheduled(env, at('11:00'), {
    fetchImpl: pollenFetch({ birch: {}, calls: [], aqStatus: 503, gust: 85 }),
    sendWebPushNotification: async ({ payload }) => { sent.push(payload.type); return { ok: true }; }
  });
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0], 'pollen');
});

test('pollen alarm: allergens are stored only while it is switched on, and a test push works', async () => {
  const db = createMockD1();
  const env = pollenEnv(db);
  const hash = await registerPollenDevice(env);
  assert.deepEqual(JSON.parse(db._devices.get(hash).rules_json).pollenProfile.allergens, ['birch']);

  const sent = [];
  const test = () => handleRequest(new Request('https://relay.example/v1/devices/me/test', {
    method: 'POST', headers: { Authorization: `Bearer ${'p'.repeat(48)}` }, body: JSON.stringify({ kind: 'pollen' })
  }), env, { fetchImpl: pollenFetch({ birch: {}, calls: [] }), sendWebPushNotification: async ({ payload }) => { sent.push(payload); return { ok: true, status: 201 }; } });
  assert.equal((await test()).status, 200);
  assert.equal(sent[0].type, 'pollen');

  await registerPollenDevice(env, { rules: { pollenAlert: false } });
  assert.doesNotMatch(db._devices.get(hash).rules_json, /birch|pollenProfile/);
  assert.equal((await test()).status, 409);

  const cfg = await (await handleRequest(new Request('https://relay.example/v1/config'), env)).json();
  assert.deepEqual(cfg.features, ['pollen']);
});
