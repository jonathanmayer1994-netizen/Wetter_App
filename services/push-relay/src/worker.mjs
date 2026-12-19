/**
 * BEST WEATHER — Zero-Knowledge Push-Relay Worker (Cloudflare Workers + D1 + KV)
 * Endpoints:
 *   GET    /v1/health
 *   PUT    /v1/devices/me
 *   DELETE /v1/devices/me
 *   POST   /v1/devices/me/test
 * Cron:
 *   every 10 minutes — processes up to MAX_CLUSTERS_PER_CRON rounded-location clusters
 *   to respect Cloudflare Workers Free-Tier subrequest limits (< 50 subrequests/run).
 */

import {
  sha256Hex,
  extractBearerToken,
  validateDeviceRegistration,
  buildCorsHeaders,
  checkRateLimit
} from './security.mjs';
import { sendApnsNotification } from './apns.mjs';
import { sendWebPushTrigger } from './webpush.mjs';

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

async function fetchClusterWeatherCached(lat, lon, tz, env) {
  const cacheKey = `wx:${lat.toFixed(2)},${lon.toFixed(2)}:${tz}`;
  if (env.WEATHER_CACHE) {
    const cached = await env.WEATHER_CACHE.get(cacheKey, 'json');
    if (cached) return cached;
  }
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m` +
    `&hourly=temperature_2m,precipitation,weather_code,wind_gusts_10m,freezing_level_height,cape` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,sunshine_duration` +
    `&timezone=${encodeURIComponent(tz || 'Europe/Berlin')}&forecast_days=2`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  if (env.WEATHER_CACHE) {
    await env.WEATHER_CACHE.put(cacheKey, JSON.stringify(data), { expirationTtl: 600 });
  }
  return data;
}

export async function handleRequest(request, env, deps = {}) {
  const url = new URL(request.url);
  const cors = buildCorsHeaders(request, env?.ALLOWED_ORIGINS || '');

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  if (url.pathname === '/v1/health' && request.method === 'GET') {
    return jsonResponse({ ok: true, service: 'bestweather-push-relay', env: env?.APP_ENV || 'dev' }, 200, cors);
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
      JSON.stringify(d.rules),
      nowSec,
      nowSec
    ).run();

    return jsonResponse({ ok: true, latRounded: d.latRounded, lonRounded: d.lonRounded }, 200, cors);
  }

  if (url.pathname === '/v1/devices/me' && request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM devices WHERE device_hash = ?').bind(deviceHash).run();
    await env.DB.prepare('DELETE FROM rate_limits WHERE bucket_key LIKE ?').bind(`%:${deviceHash}`).run();
    return jsonResponse({ ok: true, deleted: true }, 200, cors);
  }

  if (url.pathname === '/v1/devices/me/test' && request.method === 'POST') {
    const rl = await checkRateLimit(env.DB, `test:${deviceHash}`, 3, 600, nowSec);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, { ...cors, 'Retry-After': String(rl.retryAfterSec) });
    }
    const row = await env.DB.prepare('SELECT platform, push_target, apns_env FROM devices WHERE device_hash = ?').bind(deviceHash).first();
    if (!row) {
      return jsonResponse({ error: 'Device not registered' }, 404, cors);
    }

    const apnsSender = deps.sendApnsNotification || sendApnsNotification;
    const testPayload = {
      type: 'test',
      title: 'Best Weather — Test-Push aktiv',
      body: 'Verbindung zum Push-Relay erfolgreich hergestellt.',
      tag: `bw-test-${nowSec}`,
      data: { tab: 'tab-overview' }
    };

    if (row.platform === 'apns') {
      const res = await apnsSender({
        deviceToken: row.push_target,
        apnsEnv: row.apns_env || 'production',
        payload: testPayload,
        env
      });
      return jsonResponse(res, res.ok ? 200 : 502, cors);
    }
    const webPushSender = deps.sendWebPushTrigger || sendWebPushTrigger;
    const wpRes = await webPushSender({
      subscription: row.push_target,
      env
    });
    if (wpRes.skipped) {
      return jsonResponse({ ok: true, queued: true, platform: 'webpush', reason: wpRes.reason }, 202, cors);
    }
    return jsonResponse(wpRes, wpRes.ok ? 200 : 502, cors);
  }

  return jsonResponse({ error: 'Method not allowed' }, 405, cors);
}

export async function runScheduled(env, nowSec = Math.floor(Date.now() / 1000)) {
  const maxClusters = Math.max(1, Math.min(25, Number(env.MAX_CLUSTERS_PER_CRON) || 25));
  const staleCutoffSec = nowSec - 180 * 24 * 3600;

  // Cleanup expired inactive devices (> 180 days)
  await env.DB.prepare('DELETE FROM devices WHERE updated_at < ?').bind(staleCutoffSec).run();

  const { results: clusters } = await env.DB.prepare(
    'SELECT lat_rounded, lon_rounded, tz, MIN(last_checked_at) AS oldest ' +
    'FROM devices GROUP BY lat_rounded, lon_rounded, tz ' +
    'ORDER BY oldest ASC LIMIT ?'
  ).bind(maxClusters).all();

  let checkedClusters = 0;
  for (const cluster of (clusters || [])) {
    try {
      await fetchClusterWeatherCached(cluster.lat_rounded, cluster.lon_rounded, cluster.tz, env);
      await env.DB.prepare(
        'UPDATE devices SET last_checked_at = ? WHERE lat_rounded = ? AND lon_rounded = ? AND tz = ?'
      ).bind(nowSec, cluster.lat_rounded, cluster.lon_rounded, cluster.tz).run();
      checkedClusters++;
    } catch (err) {
      console.error('[PushRelay Cron] Cluster fetch failed:', cluster.lat_rounded, cluster.lon_rounded, err?.message || err);
    }
  }
  return { checkedClusters };
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  }
};
