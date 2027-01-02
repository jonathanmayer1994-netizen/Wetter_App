/**
 * BEST WEATHER — Push-Relay Worker (Cloudflare Workers + D1 + KV)
 * Endpoints:
 *   GET    /v1/health
 *   GET    /v1/config
 *   PUT    /v1/devices/me
 *   PATCH  /v1/devices/me/location
 *   DELETE /v1/devices/me
 *   POST   /v1/devices/me/test   ({ kind?: "test" | "briefing" | "pollen" })
 * Cron:
 *   every 10 minutes — evaluates the rules of core/push/alertEngine.js on the cached forecast of each
 *   place, sends APNs / RFC 8291 encrypted Web Push, commits cooldown state only after delivery and
 *   removes dead (404/410) devices automatically.
 */

import {
  sha256Hex,
  extractBearerToken,
  validateDeviceRegistration,
  validateLocationPatch,
  buildCorsHeaders,
  checkRateLimit
} from './security.mjs';
import { sendApnsNotification } from './apns.mjs';
import { sendWebPushNotification } from './webpush.mjs';
import {
  getLocalTimeInfo,
  evaluateAlertRules,
  buildMorningBriefingPayload
} from '../../../core/push/alertEngine.js';
import { completeLayers, LAYER_FIELDS } from '../../../core/alpinePhysics.js';
import { summarizeDays } from '../../../core/dayData.js';
import { snowInsteadOfRain } from '../../../core/physics/snowAtHeight.js';
import { ALL_POLLEN_KEYS, buildPollenOutlook, describePollenOutlook } from '../../../core/pollenEngine.js';

const MAX_CRON_SUBREQUESTS = 40; // Leave headroom under Cloudflare Free Tier 50-subrequest cap

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders
    }
  });
}

function isValidVapidPublicKey(raw) {
  if (typeof raw !== 'string' || raw.length < 80 || raw.length > 96 || !raw.startsWith('B')) {
    return false;
  }
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const bin = atob(padded + '='.repeat(padLen));
    return bin.length === 65 && bin.charCodeAt(0) === 0x04;
  } catch {
    return false;
  }
}

function getCapabilities(env) {
  const validPub = isValidVapidPublicKey(env?.VAPID_PUBLIC_KEY);
  return {
    webpush: Boolean(validPub && env?.VAPID_PRIVATE_KEY),
    vapidKeyValid: validPub,
    apns: Boolean(env?.APNS_KEY_P8 && env?.APNS_KEY_ID && env?.APNS_TEAM_ID && env?.APNS_BUNDLE_ID)
  };
}

function safeParseJson(raw, fallback = {}) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/** Die Modelle rechnen alle ein bis drei Stunden neu. Kürzer zu speichern verbrauchte nur das Tageslimit von 1.000 KV-Schreibvorgängen. */
const WEATHER_TTL_SEC = 3600;
const POLLEN_TTL_SEC = 3 * 3600;

/** Liest aus dem Cache oder lädt neu. Ist der Cache voll oder gestört, kommen trotzdem frische Daten. */
async function cachedJson(env, key, ttlSec, load) {
  const cached = await env?.WEATHER_CACHE?.get(key, 'json').catch(() => null);
  if (cached) return { data: cached, fromCache: true };
  const data = await load();
  await env?.WEATHER_CACHE?.put(key, JSON.stringify(data), { expirationTtl: ttlSec })
    .catch((err) => console.error('[PushRelay] Cache write failed:', err?.message || err));
  return { data, fromCache: false };
}

function fetchClusterWeather(lat, lon, tz, env, fetchImpl = fetch) {
  return cachedJson(env, `wx2:${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}:${tz}`, WEATHER_TTL_SEC, async () => {
    const params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      timezone: tz,
      forecast_days: '2',
      forecast_minutely_15: '16',
      current: 'temperature_2m,precipitation,weather_code,wind_gusts_10m',
      minutely_15: 'precipitation,weather_code',
      hourly: ['temperature_2m', 'precipitation', 'precipitation_probability', 'snowfall', 'weather_code', 'wind_gusts_10m', 'cloud_cover', 'sunshine_duration', 'uv_index', 'cape',
        ...LAYER_FIELDS].join(','),
      daily: 'temperature_2m_max,temperature_2m_min,sunrise,sunset'
    });
    const res = await fetchImpl(`https://api.open-meteo.com/v1/forecast?${params}`);
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const weather = await res.json();
    if (Array.isArray(weather.hourly?.time)) {
      completeLayers(weather.hourly);
      weather.minutely_15 = snowInsteadOfRain(weather);
      weather.daily = summarizeDays(weather.daily, weather.hourly);
      // Nur die berechnete Schneefallgrenze wird gebraucht
      for (const key of Object.keys(weather.hourly)) if (key.endsWith('hPa')) delete weather.hourly[key];
    }
    return weather;
  });
}

/** Pollenvorhersage für heute und morgen; der Copernicus-Dienst rechnet einmal am Tag neu. */
function fetchClusterPollen(lat, lon, tz, env, fetchImpl = fetch) {
  return cachedJson(env, `aq:${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}:${tz}`, POLLEN_TTL_SEC, async () => {
    const res = await fetchImpl(
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
      `&hourly=${ALL_POLLEN_KEYS.map((k) => `${k}_pollen`).join(',')}&timezone=${encodeURIComponent(tz)}&forecast_days=2`
    );
    if (!res.ok) throw new Error(`Open-Meteo Air Quality HTTP ${res.status}`);
    const { hourly } = await res.json();
    if (!Array.isArray(hourly?.time)) throw new Error('Open-Meteo Air Quality: no hourly data');
    return hourly;
  });
}

function pollenOutlookFor(rules, pollenHourly, timeInfo) {
  return buildPollenOutlook(pollenHourly, { dateKey: timeInfo.dateString, fromHour: timeInfo.hour, profile: rules.pollenProfile });
}

/** Löscht ein Gerät samt Zugriffszählern. Kein LIKE: D1 lehnt Muster über 50 Bytes ab, der Hash hat 64. */
async function deleteDevice(db, deviceHash) {
  await db.prepare('DELETE FROM devices WHERE device_hash = ?').bind(deviceHash).run();
  await db.prepare("DELETE FROM rate_limits WHERE substr(bucket_key, instr(bucket_key, ':') + 1) = ?").bind(deviceHash).run();
}

async function deliverToDevice(row, payload, env, deps = {}) {
  const apnsSender = deps.sendApnsNotification || sendApnsNotification;
  const webPushSender = deps.sendWebPushNotification || sendWebPushNotification;
  if (row.platform === 'apns') {
    return await apnsSender({
      deviceToken: row.push_target,
      apnsEnv: row.apns_env || 'production',
      payload,
      env
    });
  }
  return await webPushSender({
    subscription: row.push_target,
    payload,
    env,
    fetchImpl: deps.fetchImpl
  });
}

export async function handleRequest(request, env, deps = {}) {
  const url = new URL(request.url);
  const cors = buildCorsHeaders(request, env?.ALLOWED_ORIGINS || '');

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  try {
  if (url.pathname === '/v1/health' && request.method === 'GET') {
    return jsonResponse(
      {
        ok: true,
        service: 'bestweather-push-relay',
        env: env?.APP_ENV || 'dev',
        capabilities: getCapabilities(env)
      },
      200,
      cors
    );
  }

  if (url.pathname === '/v1/config' && request.method === 'GET') {
    const caps = getCapabilities(env);
    return jsonResponse(
      {
        ok: true,
        env: env?.APP_ENV || 'dev',
        // SECURITY: Only ever expose a validated 65-byte uncompressed P-256 public key.
        vapidPublicKey: caps.vapidKeyValid ? env.VAPID_PUBLIC_KEY : null,
        webPushEnabled: caps.webpush,
        apnsEnabled: caps.apns,
        cronIntervalMin: 10,
        features: ['pollen'],
        ...(env?.VAPID_PUBLIC_KEY && !caps.vapidKeyValid ? { error: 'VAPID_PUBLIC_KEY_INVALID' } : {})
      },
      200,
      cors
    );
  }

  if (!url.pathname.startsWith('/v1/devices/me')) {
    return jsonResponse({ error: 'Not found' }, 404, cors);
  }

  const secret = extractBearerToken(request);
  if (!secret) {
    return jsonResponse({ error: 'Missing or invalid Bearer device secret' }, 401, cors);
  }
  const deviceHash = await sha256Hex(secret);
  const nowSec = Math.floor(Date.now() / 1000);

  if (url.pathname === '/v1/devices/me' && request.method === 'PUT') {
    const rl = await checkRateLimit(env.DB, `put:${deviceHash}`, 30, 3600, nowSec);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, { ...cors, 'Retry-After': String(rl.retryAfterSec) });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Malformed JSON body' }, 400, cors);
    }

    const validated = validateDeviceRegistration(body);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, 400, cors);
    }

    const maxDevices = Number(env.MAX_DEVICES) || 10000;
    const existing = await env.DB.prepare('SELECT device_hash FROM devices WHERE device_hash = ?').bind(deviceHash).first();
    if (!existing) {
      const countRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM devices').first();
      if (Number(countRow?.cnt || 0) >= maxDevices) {
        return jsonResponse({ error: 'Relay capacity reached' }, 503, cors);
      }
    }

    const d = validated.data;
    await env.DB.prepare(
      'INSERT INTO devices (device_hash, platform, push_target, apns_env, lat_rounded, lon_rounded, tz, rules_json, state_json, consecutive_410, last_checked_at, updated_at, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, \'{}\', 0, 0, ?, ?) ' +
      'ON CONFLICT(device_hash) DO UPDATE SET ' +
      'platform = excluded.platform, push_target = excluded.push_target, apns_env = excluded.apns_env, ' +
      'lat_rounded = excluded.lat_rounded, lon_rounded = excluded.lon_rounded, tz = excluded.tz, ' +
      'rules_json = excluded.rules_json, consecutive_410 = 0, updated_at = excluded.updated_at'
    ).bind(
      deviceHash,
      d.platform,
      d.pushTarget,
      d.apnsEnv,
      d.latRounded,
      d.lonRounded,
      d.tz,
      // Allergene sind Gesundheitsdaten: nur gespeichert, solange der Pollen-Alarm eingeschaltet ist
      JSON.stringify(d.rules.pollenAlert ? { ...d.rules, pollenProfile: d.pollenProfile } : d.rules),
      nowSec,
      nowSec
    ).run();

    return jsonResponse({ ok: true, latRounded: d.latRounded, lonRounded: d.lonRounded, tz: d.tz }, 200, cors);
  }

  if (url.pathname === '/v1/devices/me/location' && request.method === 'PATCH') {
    const rl = await checkRateLimit(env.DB, `loc:${deviceHash}`, 30, 3600, nowSec);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, { ...cors, 'Retry-After': String(rl.retryAfterSec) });
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Malformed JSON body' }, 400, cors);
    }
    const validated = validateLocationPatch(body);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, 400, cors);
    }
    const row = await env.DB.prepare('SELECT tz, rules_json FROM devices WHERE device_hash = ?').bind(deviceHash).first();
    if (!row) {
      return jsonResponse({ error: 'Device not registered' }, 404, cors);
    }
    const nextTz = validated.data.tz || row.tz || 'Europe/Berlin';
    const nextRules = safeParseJson(row.rules_json, {});
    if (validated.data.locName) {
      nextRules.locName = validated.data.locName;
    }
    await env.DB.prepare(
      'UPDATE devices SET lat_rounded = ?, lon_rounded = ?, tz = ?, rules_json = ?, updated_at = ? WHERE device_hash = ?'
    ).bind(
      validated.data.latRounded,
      validated.data.lonRounded,
      nextTz,
      JSON.stringify(nextRules),
      nowSec,
      deviceHash
    ).run();
    return jsonResponse(
      { ok: true, latRounded: validated.data.latRounded, lonRounded: validated.data.lonRounded, tz: nextTz },
      200,
      cors
    );
  }

  if (url.pathname === '/v1/devices/me' && request.method === 'DELETE') {
    await deleteDevice(env.DB, deviceHash);
    return jsonResponse({ ok: true, deleted: true }, 200, cors);
  }

  if (url.pathname === '/v1/devices/me/test' && request.method === 'POST') {
    const rl = await checkRateLimit(env.DB, `test:${deviceHash}`, 5, 600, nowSec);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, { ...cors, 'Retry-After': String(rl.retryAfterSec) });
    }
    const row = await env.DB.prepare(
      'SELECT platform, push_target, apns_env, lat_rounded, lon_rounded, tz, rules_json FROM devices WHERE device_hash = ?'
    ).bind(deviceHash).first();
    if (!row) {
      return jsonResponse({ error: 'Device not registered' }, 404, cors);
    }

    let reqBody = {};
    try {
      const text = await request.text();
      if (text) reqBody = JSON.parse(text);
    } catch {
      reqBody = {};
    }

    let payload;
    if (reqBody?.kind === 'briefing') {
      const rules = safeParseJson(row.rules_json, {});
      const { data: weather } = await fetchClusterWeather(row.lat_rounded, row.lon_rounded, row.tz || 'Europe/Berlin', env, deps.fetchImpl);
      const timeInfo = getLocalTimeInfo(row.tz || 'Europe/Berlin', 22, 6, new Date(nowSec * 1000));
      const deviceConfig = {
        location: {
          name: rules.locName || 'Dein Standort',
          lat: row.lat_rounded,
          lon: row.lon_rounded,
          tz: row.tz || 'Europe/Berlin'
        },
        rules
      };
      payload = buildMorningBriefingPayload(deviceConfig, weather, timeInfo);
      if (!payload) return jsonResponse({ error: 'Für heute liegt gerade keine Vorhersage vor' }, 503, cors);
    } else if (reqBody?.kind === 'pollen') {
      const rules = safeParseJson(row.rules_json, {});
      if (!rules.pollenAlert || !rules.pollenProfile) {
        return jsonResponse({ error: 'Pollen-Alarm ist nicht eingeschaltet' }, 409, cors);
      }
      const tz = row.tz || 'Europe/Berlin';
      const timeInfo = getLocalTimeInfo(tz, 22, 6, new Date(nowSec * 1000));
      const { data: hourly } = await fetchClusterPollen(row.lat_rounded, row.lon_rounded, tz, env, deps.fetchImpl);
      const isLate = timeInfo.hour >= 22;
      payload = {
        type: 'pollen',
        ...describePollenOutlook(
          pollenOutlookFor(rules, hourly, isLate ? { ...timeInfo, hour: 0 } : timeInfo),
          rules.locName || 'Dein Standort'
        ),
        tag: `pollen-test-${nowSec}`,
        isTest: true,
        data: { url: './', tab: 'tab-mountain', sectionId: 'air-quality-card', type: 'pollen' }
      };
    } else {
      payload = {
        type: 'test',
        title: 'Best Weather: Test-Mitteilung',
        body: 'Mitteilungen kommen auf diesem Gerät an.',
        tag: `bw-test-${nowSec}`,
        data: { url: './', tab: 'tab-overview', type: 'test' }
      };
    }

    const res = await deliverToDevice(row, payload, env, deps);
    if (res?.skipped) {
      return jsonResponse({ ok: false, skipped: true, reason: res.reason }, 503, cors);
    }
    return jsonResponse({ ...res, title: payload.title }, res.ok ? 200 : 502, cors);
  }

  return jsonResponse({ error: 'Method not allowed' }, 405, cors);
  } catch (err) {
    console.error('[PushRelay] Unhandled request error:', url.pathname, err?.message || err);
    return jsonResponse({ error: 'Internal push relay error' }, 500, cors);
  }
}

export async function runScheduled(env, nowSec = Math.floor(Date.now() / 1000), deps = {}) {
  const maxClusters = Math.max(1, Math.min(25, Number(env.MAX_CLUSTERS_PER_CRON) || 20));
  const staleCutoffSec = nowSec - 180 * 24 * 3600;
  const rateLimitCutoffSec = nowSec - 24 * 3600;
  const nowMs = nowSec * 1000;

  // Cleanup expired inactive devices (> 180 days) & stale rate-limit buckets (> 24h)
  await env.DB.prepare('DELETE FROM devices WHERE updated_at < ?').bind(staleCutoffSec).run();
  await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(rateLimitCutoffSec).run();

  const { results: clusters } = await env.DB.prepare(
    'SELECT lat_rounded, lon_rounded, tz, MIN(last_checked_at) AS oldest ' +
    'FROM devices GROUP BY lat_rounded, lon_rounded, tz ' +
    'ORDER BY oldest ASC LIMIT ?'
  ).bind(maxClusters).all();

  // Die Reihenfolge der Orte muss nur festgehalten werden, wenn nicht alle in einen Durchgang passen
  const needsRotation = (clusters || []).length >= maxClusters;
  let checkedClusters = 0;
  let sentCount = 0;
  let removedGone = 0;
  let subrequestsUsed = 0;

  for (const cluster of (clusters || [])) {
    if (subrequestsUsed >= MAX_CRON_SUBREQUESTS) break;
    try {
      const { data: weather, fromCache } = await fetchClusterWeather(cluster.lat_rounded, cluster.lon_rounded, cluster.tz || 'Europe/Berlin', env, deps.fetchImpl);
      if (!fromCache) subrequestsUsed++;

      const { results: devices } = await env.DB.prepare(
        'SELECT device_hash, platform, push_target, apns_env, lat_rounded, lon_rounded, tz, rules_json, state_json, consecutive_410 ' +
        'FROM devices WHERE lat_rounded = ? AND lon_rounded = ? AND tz = ?'
      ).bind(cluster.lat_rounded, cluster.lon_rounded, cluster.tz).all();

      const timeInfo = getLocalTimeInfo(cluster.tz || 'Europe/Berlin', 22, 6, new Date(nowMs));

      // Pollendaten nur laden, wenn hier jemand den Alarm nutzt. Ein Ausfall darf Wetterwarnungen nie aufhalten.
      let pollenHourly = null;
      const wantsPollen = (row) => {
        const r = safeParseJson(row.rules_json, {});
        return Boolean(r.pollenAlert && r.pollenProfile);
      };
      if (!timeInfo.isQuietHours && subrequestsUsed < MAX_CRON_SUBREQUESTS && (devices || []).some(wantsPollen)) {
        try {
          const aq = await fetchClusterPollen(cluster.lat_rounded, cluster.lon_rounded, cluster.tz || 'Europe/Berlin', env, deps.fetchImpl);
          pollenHourly = aq.data;
          if (!aq.fromCache) subrequestsUsed++;
        } catch (err) {
          subrequestsUsed++;
          console.error('[PushRelay Cron] Pollen fetch failed:', err?.message || err);
        }
      }

      for (const row of (devices || [])) {
        if (subrequestsUsed >= MAX_CRON_SUBREQUESTS) break;
        const rules = safeParseJson(row.rules_json, {});
        const deviceState = safeParseJson(row.state_json, {});
        const deviceConfig = {
          location: {
            name: rules.locName || 'Dein Standort',
            lat: row.lat_rounded,
            lon: row.lon_rounded,
            tz: row.tz || 'Europe/Berlin'
          },
          rules,
          pollenOutlook: pollenHourly && rules.pollenAlert && rules.pollenProfile
            ? pollenOutlookFor(rules, pollenHourly, timeInfo)
            : null
        };

        const alerts = evaluateAlertRules(deviceConfig, weather, deviceState, timeInfo, nowMs, { deferStateCommit: true });
        let stateDirty = false;
        let goneHit = false;

        for (const alert of alerts) {
          if (subrequestsUsed >= MAX_CRON_SUBREQUESTS) break;
          const cleanPayload = { ...alert };
          const commitFn = cleanPayload._onSent;
          delete cleanPayload._onSent;
          subrequestsUsed++;

          try {
            const res = await deliverToDevice(row, cleanPayload, env, deps);
            if (res?.ok) {
              if (typeof commitFn === 'function') commitFn();
              stateDirty = true;
              sentCount++;
            } else if (res?.gone || res?.unregistered) {
              goneHit = true;
              break;
            }
          } catch (err) {
            console.error('[PushRelay Cron] Delivery failed:', row.device_hash.slice(0, 8), err?.message || err);
          }
        }

        if (goneHit) {
          const nextGone = Number(row.consecutive_410 || 0) + 1;
          if (nextGone >= 2) {
            await deleteDevice(env.DB, row.device_hash);
            removedGone++;
          } else {
            await env.DB.prepare('UPDATE devices SET consecutive_410 = ?, last_checked_at = ? WHERE device_hash = ?')
              .bind(nextGone, nowSec, row.device_hash).run();
          }
        } else if (stateDirty) {
          await env.DB.prepare('UPDATE devices SET state_json = ?, consecutive_410 = 0, last_checked_at = ? WHERE device_hash = ?')
            .bind(JSON.stringify(deviceState), nowSec, row.device_hash).run();
        } else if (needsRotation) {
          await env.DB.prepare('UPDATE devices SET last_checked_at = ? WHERE device_hash = ?')
            .bind(nowSec, row.device_hash).run();
        }
      }
      checkedClusters++;
    } catch (err) {
      console.error('[PushRelay Cron] Cluster fetch failed:', cluster.lat_rounded, cluster.lon_rounded, err?.message || err);
    }
  }
  return { checkedClusters, sentCount, removedGone, subrequestsUsed };
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  }
};
