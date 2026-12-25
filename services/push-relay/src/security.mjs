/**
 * BEST WEATHER — Push-Relay Security, Validation, Hashing & Rate-Limiting
 */

const ALLOWED_PUSH_HOSTS = [
  'web.push.apple.com',
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'notify.windows.com'
];

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Constant-time string comparison for hex digests (prevents timing leaks).
 */
export function timingSafeEqualHex(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length || sa.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

export function extractBearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+([A-Za-z0-9_-]{32,128})$/.exec(auth.trim());
  return m ? m[1] : null;
}

export function roundCoord(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return NaN;
  return Math.round(num * 100) / 100;
}

function isAllowedWebPushEndpoint(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function sanitizeLocName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 60);
}

export function validateLocationPatch(body) {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Invalid JSON body' };
  }
  const latRounded = roundCoord(body.lat);
  const lonRounded = roundCoord(body.lon);
  if (!Number.isFinite(latRounded) || latRounded < -90 || latRounded > 90) {
    return { ok: false, error: 'lat must be within [-90, 90]' };
  }
  if (!Number.isFinite(lonRounded) || lonRounded < -180 || lonRounded > 180) {
    return { ok: false, error: 'lon must be within [-180, 180]' };
  }
  const tz = typeof body.tz === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(body.tz.trim())
    ? body.tz.trim()
    : null;
  const locName = sanitizeLocName(body.locName);
  return {
    ok: true,
    data: { latRounded, lonRounded, tz, locName: locName || null }
  };
}

export function validateDeviceRegistration(body) {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Invalid JSON body' };
  }
  const platform = body.platform;
  if (platform !== 'apns' && platform !== 'webpush') {
    return { ok: false, error: 'platform must be apns or webpush' };
  }

  let pushTarget;
  let apnsEnv = null;
  if (platform === 'apns') {
    const tok = String(body.pushTarget || '').trim();
    if (!/^[0-9a-fA-F]{64,200}$/.test(tok)) {
      return { ok: false, error: 'Invalid APNs device token' };
    }
    pushTarget = tok.toLowerCase();
    apnsEnv = body.apnsEnv === 'sandbox' ? 'sandbox' : 'production';
  } else {
    let sub = body.pushTarget;
    if (typeof sub === 'string') {
      try { sub = JSON.parse(sub); } catch { sub = null; }
    }
    if (!sub || typeof sub !== 'object' || !isAllowedWebPushEndpoint(sub.endpoint)) {
      return { ok: false, error: 'Invalid or disallowed Web Push endpoint' };
    }
    if (!sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') {
      return { ok: false, error: 'Missing Web Push encryption keys' };
    }
    pushTarget = JSON.stringify({
      endpoint: sub.endpoint,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }
    });
  }

  const latRounded = roundCoord(body.lat);
  const lonRounded = roundCoord(body.lon);
  if (!Number.isFinite(latRounded) || latRounded < -90 || latRounded > 90) {
    return { ok: false, error: 'lat must be within [-90, 90]' };
  }
  if (!Number.isFinite(lonRounded) || lonRounded < -180 || lonRounded > 180) {
    return { ok: false, error: 'lon must be within [-180, 180]' };
  }

  const tz = typeof body.tz === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(body.tz.trim())
    ? body.tz.trim()
    : 'Europe/Berlin';

  const r = body.rules && typeof body.rules === 'object' ? body.rules : {};
  const clampNum = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  const briefingTime = typeof r.briefingTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.briefingTime)
    ? r.briefingTime
    : '07:00';

  const locName = sanitizeLocName(r.locName || body.locName);
  const rules = {
    briefingAlert: Boolean(r.briefingAlert),
    briefingTime,
    severeAlert: r.severeAlert !== false,
    hailAlert: Boolean(r.hailAlert),
    hailThreshold: Math.round(clampNum(r.hailThreshold, 50, 50, 95)),
    windAlert: Boolean(r.windAlert),
    windThreshold: Math.round(clampNum(r.windThreshold, 60, 30, 140)),
    frostAlert: Boolean(r.frostAlert),
    frostThreshold: Math.round(clampNum(r.frostThreshold, 0, -20, 5)),
    nowcastRainAlert: Boolean(r.nowcastRainAlert),
    pollenAlert: Boolean(r.pollenAlert),
    pollenThreshold: Math.round(clampNum(r.pollenThreshold, 2, 1, 4)),
    ...(locName ? { locName } : {})
  };

  const elevationRaw = Number(body.elevationM ?? body.elevation);
  const elevationM = Number.isFinite(elevationRaw) ? Math.max(-450, Math.min(9000, Math.round(elevationRaw))) : null;
  const isMountain = body.isMountain === true || (elevationM !== null && elevationM >= 1100);
  const isoCountry = typeof body.isoCountry === 'string' && /^[A-Z]{2}$/.test(body.isoCountry.toUpperCase())
    ? body.isoCountry.toUpperCase()
    : null;
  const allowedAllergens = new Set(['alder', 'birch', 'grass', 'mugwort', 'ragweed']);
  let pollenProfile = null;
  if (body.pollenProfile && typeof body.pollenProfile === 'object') {
    const rawList = Array.isArray(body.pollenProfile.allergens) ? body.pollenProfile.allergens : [];
    const allergens = [...new Set(rawList.filter(a => typeof a === 'string' && allowedAllergens.has(a)))];
    const sensitivity = body.pollenProfile.sensitivity === 'sensitive' ? 'sensitive' : 'normal';
    if (body.pollenProfile.enabled !== false && allergens.length > 0) pollenProfile = { enabled: true, allergens, sensitivity };
  }

  return {
    ok: true,
    data: {
      platform,
      pushTarget,
      apnsEnv,
      latRounded,
      lonRounded,
      elevationM,
      isMountain,
      isoCountry,
      tz,
      rules,
      pollenProfile
    }
  };
}

export function buildCorsHeaders(request, allowedOriginsCsv = '') {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(allowedOriginsCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const headers = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, PUT, PATCH, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400'
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export async function checkRateLimit(db, bucketKey, maxRequests, windowSec, nowSec = Math.floor(Date.now() / 1000)) {
  const row = await db.prepare('SELECT window_start, count FROM rate_limits WHERE bucket_key = ?')
    .bind(bucketKey)
    .first();

  if (!row || (nowSec - Number(row.window_start)) >= windowSec) {
    await db.prepare(
      'INSERT INTO rate_limits (bucket_key, window_start, count) VALUES (?, ?, 1) ' +
      'ON CONFLICT(bucket_key) DO UPDATE SET window_start = excluded.window_start, count = 1'
    ).bind(bucketKey, nowSec).run();
    return { allowed: true, remaining: maxRequests - 1 };
  }

  const nextCount = Number(row.count) + 1;
  if (nextCount > maxRequests) {
    return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, windowSec - (nowSec - Number(row.window_start))) };
  }

  await db.prepare('UPDATE rate_limits SET count = ? WHERE bucket_key = ?')
    .bind(nextCount, bucketKey)
    .run();
  return { allowed: true, remaining: maxRequests - nextCount };
}
