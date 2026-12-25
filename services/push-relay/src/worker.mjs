/**
 * BEST WEATHER — Zero-Knowledge Push-Relay Worker (Cloudflare Workers + D1 + KV)
 * Endpoints:
 *   GET    /v1/health
 *   GET    /v1/config
 *   PUT    /v1/devices/me
 *   PATCH  /v1/devices/me/location
 *   DELETE /v1/devices/me
 *   POST   /v1/devices/me/test   ({ kind?: "test" | "briefing" | "pollen" })
 * Cron:
 *   every 10 minutes — fetches cluster weather (KV-cached), evaluates alert &
 *   morning briefing rules via shared core/push/alertEngine.js, dispatches
 *   APNs / RFC 8291 encrypted Web Push, commits cooldown state only after send,
 *   and removes dead (404/410) devices automatically.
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

async function fetchClusterWeatherCached(lat, lon, tz, env, fetchImpl = fetch, elevationM = null) {
  const elevBucket = Number.isFinite(elevationM) ? `:z${Math.round(elevationM / 100) * 100}` : '';
  const cacheKey = `wx:${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}:${tz || 'Europe/Berlin'}${elevBucket}`;
  if (env?.WEATHER_CACHE) {
    const cached = await env.WEATHER_CACHE.get(cacheKey, 'json');
    if (cached) return { data: cached, fromCache: true };
  }
  const hourlyParams = 'temperature_2m,precipitation_probability,precipitation,rain,showers,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,cloud_cover,freezing_level_height,sunshine_duration,uv_index,cape';
  const dailyParams = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max,sunrise,sunset,sunshine_duration,uv_index_max,snowfall_sum';
  const elevParam = Number.isFinite(elevationM) ? `&elevation=${Math.round(elevationM)}` : '';
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}${elevParam}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,showers,snowfall,weather_code,wind_speed_10m,wind_gusts_10m` +
    `&hourly=${hourlyParams}` +
    `&minutely_15=precipitation,rain,weather_code&forecast_minutely_15=8` +
    `&daily=${dailyParams}` +
    `&timezone=${encodeURIComponent(tz || 'Europe/Berlin')}&forecast_days=2`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  if (env?.WEATHER_CACHE) {
    await env.WEATHER_CACHE.put(cacheKey, JSON.stringify(data), { expirationTtl: 600 });
  }
  return { data, fromCache: false };
}

/** Pollenvorhersage für heute und morgen. CAMS rechnet zweimal täglich neu, drei Stunden Cache genügen. */
async function fetchClusterPollenCached(lat, lon, tz, env, fetchImpl = fetch) {
  const zone = tz || 'Europe/Berlin';
  const cacheKey = `aq:${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}:${zone}`;
  if (env?.WEATHER_CACHE) {
    const cached = await env.WEATHER_CACHE.get(cacheKey, 'json');
    if (cached) return { hourly: cached, fromCache: true };
  }
  const res = await fetchImpl(
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    `&hourly=${ALL_POLLEN_KEYS.map((k) => `${k}_pollen`).join(',')}&timezone=${encodeURIComponent(zone)}&forecast_days=2`
  );
  if (!res.ok) throw new Error(`Open-Meteo Air Quality HTTP ${res.status}`);
  const { hourly } = await res.json();
  if (!Array.isArray(hourly?.time)) throw new Error('Open-Meteo Air Quality: no hourly data');
  if (env?.WEATHER_CACHE) {
    await env.WEATHER_CACHE.put(cacheKey, JSON.stringify(hourly), { expirationTtl: 3 * 3600 });
  }
  return { hourly, fromCache: false };
}

function pollenOutlookFor(rules, pollenHourly, weather, timeInfo) {
  return buildPollenOutlook(pollenHourly, {
    dateKey: timeInfo.dateString,
    fromHour: timeInfo.hour,
    profile: rules.pollenProfile,
    elevation: Number(weather?.elevation) || 500,
    weatherHourly: weather?.hourly || null
  });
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

  if (url.pathname === '/v1/proxy/metno' && request.method === 'GET') {
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    const altRaw = url.searchParams.get('altitude');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return jsonResponse({ error: 'Invalid lat/lon' }, 400, cors);
    }
    const rLat = lat.toFixed(2);
    const rLon = lon.toFixed(2);
    const altPart = altRaw !== null && Number.isFinite(Number(altRaw)) ? `&altitude=${Math.max(-450, Math.min(9000, Math.round(Number(altRaw))))}` : '';
    const cacheKey = `metno:${rLat},${rLon}:${altPart || 'auto'}`;
    if (env?.WEATHER_CACHE) {
      const cached = await env.WEATHER_CACHE.get(cacheKey, 'json');
      if (cached) {
        return jsonResponse(cached, 200, { ...cors, 'X-BW-Cache': 'HIT', 'Cache-Control': 'public, max-age=1800' });
      }
    }
    const fetchImpl = deps.fetchImpl || fetch;
    const metUrl = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${rLat}&lon=${rLon}${altPart}`;
    const metRes = await fetchImpl(metUrl, {
      headers: {
        'User-Agent': env?.METNO_USER_AGENT || 'BestWeather/2.69.2 (https://github.com/jonathanmayer1994-netizen/Wetter_App)',
        Accept: 'application/json'
      }
    });
    if (!metRes.ok) {
      return jsonResponse({ error: `MET Norway HTTP ${metRes.status}` }, metRes.status >= 500 ? 502 : metRes.status, cors);
    }
    const data = await metRes.json();
    if (env?.WEATHER_CACHE) {
      await env.WEATHER_CACHE.put(cacheKey, JSON.stringify(data), { expirationTtl: 1800 });
    }
    return jsonResponse(data, 200, { ...cors, 'X-BW-Cache': 'MISS', 'Cache-Control': 'public, max-age=1800' });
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
      const { data: weather } = await fetchClusterWeatherCached(
        row.lat_rounded,
        row.lon_rounded,
        row.tz || 'Europe/Berlin',
        env,
        deps.fetchImpl
      );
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
    } else if (reqBody?.kind === 'pollen') {
      const rules = safeParseJson(row.rules_json, {});
      if (!rules.pollenAlert || !rules.pollenProfile) {
        return jsonResponse({ error: 'Pollen-Alarm ist nicht eingeschaltet' }, 409, cors);
      }
      const tz = row.tz || 'Europe/Berlin';
      const timeInfo = getLocalTimeInfo(tz, 22, 6, new Date(nowSec * 1000));
      const { hourly } = await fetchClusterPollenCached(row.lat_rounded, row.lon_rounded, tz, env, deps.fetchImpl);
      const { data: weather } = await fetchClusterWeatherCached(row.lat_rounded, row.lon_rounded, tz, env, deps.fetchImpl);
      const isLate = timeInfo.hour >= 22;
      payload = {
        type: 'pollen',
        ...describePollenOutlook(
          pollenOutlookFor(rules, hourly, weather, isLate ? { ...timeInfo, hour: 0 } : timeInfo),
          rules.locName || 'Dein Standort'
        ),
        tag: `pollen-test-${nowSec}`,
        isTest: true,
        data: { url: './', tab: 'tab-overview', type: 'pollen' }
      };
    } else {
      payload = {
        type: 'test',
        title: 'Best Weather — Test-Push aktiv',
        body: 'Verbindung zum Cloudflare Push-Relay erfolgreich hergestellt.',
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

  let checkedClusters = 0;
  let sentCount = 0;
  let removedGone = 0;
  let subrequestsUsed = 0;

  for (const cluster of (clusters || [])) {
    if (subrequestsUsed >= MAX_CRON_SUBREQUESTS) break;
    try {
      const { data: weather, fromCache } = await fetchClusterWeatherCached(
        cluster.lat_rounded,
        cluster.lon_rounded,
        cluster.tz,
        env,
        deps.fetchImpl
      );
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
          const aq = await fetchClusterPollenCached(cluster.lat_rounded, cluster.lon_rounded, cluster.tz, env, deps.fetchImpl);
          pollenHourly = aq.hourly;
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
            ? pollenOutlookFor(rules, pollenHourly, weather, timeInfo)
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
        } else {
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
