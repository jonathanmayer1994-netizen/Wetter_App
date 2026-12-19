/**
 * BEST WEATHER — Zero-Knowledge Push-Relay Client
 * Connects opt-in devices to the Cloudflare Workers + D1 + KV Push-Relay.
 * Privacy guarantees:
 *   - Generates a random local deviceSecret (never leaves device except over HTTPS Authorization: Bearer; server stores SHA-256 only).
 *   - Rounds coordinates to 0.01° (~1.1 km) before transmitting.
 *   - Feature-flagged off by default (`bw_push_relay_enabled`) until Production & APNs are activated.
 */

export const DEFAULT_PUSH_RELAY_URL = 'https://bestweather-push-relay-staging.bestweather-app.workers.dev';
export const PUSH_RELAY_ENABLED_KEY = 'bw_push_relay_enabled';
export const PUSH_RELAY_SECRET_KEY = 'bw_push_relay_device_secret';
export const PUSH_RELAY_URL_KEY = 'bw_push_relay_base_url';

/**
 * @param {number|string} value
 * @returns {number}
 */
export function roundRelayCoord(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return NaN;
  return Math.round(num * 100) / 100;
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Generates a cryptographically strong URL-safe device secret (43 chars, 256-bit entropy).
 * @returns {string}
 */
export function generateDeviceSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * @param {Storage | null | undefined} storage
 * @returns {Storage | null}
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} rawUrl
 * @returns {string | null}
 */
export function normalizeRelayBaseUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function isPushRelayEnabled(storage) {
  const s = resolveStorage(storage);
  try {
    return s?.getItem(PUSH_RELAY_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * @param {boolean} enabled
 * @param {Storage | null} [storage]
 */
export function setPushRelayEnabled(enabled, storage) {
  const s = resolveStorage(storage);
  try {
    if (!s) return;
    if (enabled) s.setItem(PUSH_RELAY_ENABLED_KEY, '1');
    else s.removeItem(PUSH_RELAY_ENABLED_KEY);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

/**
 * @param {Storage | null} [storage]
 * @returns {string}
 */
export function getOrCreateDeviceSecret(storage) {
  const s = resolveStorage(storage);
  try {
    const existing = s?.getItem(PUSH_RELAY_SECRET_KEY) || '';
    if (/^[A-Za-z0-9_-]{32,128}$/.test(existing)) {
      return existing;
    }
  } catch {
    // Fallback to ephemeral secret below
  }
  const fresh = generateDeviceSecret();
  try {
    s?.setItem(PUSH_RELAY_SECRET_KEY, fresh);
  } catch {
    // Ignore storage errors
  }
  return fresh;
}

/**
 * @param {Storage | null} [storage]
 */
export function clearDeviceSecret(storage) {
  const s = resolveStorage(storage);
  try {
    s?.removeItem(PUSH_RELAY_SECRET_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * @param {Storage | null} [storage]
 * @returns {string}
 */
export function getConfiguredRelayUrl(storage) {
  const s = resolveStorage(storage);
  try {
    const stored = s?.getItem(PUSH_RELAY_URL_KEY);
    if (stored) {
      const normalized = normalizeRelayBaseUrl(stored);
      if (normalized) return normalized;
    }
  } catch {
    // Fall through to default
  }
  return DEFAULT_PUSH_RELAY_URL;
}

/**
 * @param {string} baseUrl
 * @param {string} path
 * @param {RequestInit} init
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ok: boolean, status: number, data: any}>}
 */
async function relayFetchJson(baseUrl, path, init, fetchImpl = fetch) {
  const origin = normalizeRelayBaseUrl(baseUrl);
  if (!origin) {
    return { ok: false, status: 0, data: { error: 'Invalid relay base URL (HTTPS required)' } };
  }
  const res = await fetchImpl(`${origin}${path}`, {
    ...init,
    cache: 'no-store'
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch }} [options]
 */
export function checkRelayHealth({ baseUrl = DEFAULT_PUSH_RELAY_URL, fetchImpl = fetch } = {}) {
  return relayFetchJson(baseUrl, '/v1/health', { method: 'GET' }, fetchImpl);
}

/**
 * @param {{
 *   baseUrl?: string,
 *   deviceSecret: string,
 *   platform: 'apns' | 'webpush',
 *   pushTarget: string | Record<string, any>,
 *   apnsEnv?: 'sandbox' | 'production',
 *   lat: number,
 *   lon: number,
 *   tz?: string,
 *   rules?: Record<string, any>,
 *   fetchImpl?: typeof fetch
 * }} params
 */
export function registerDevice({
  baseUrl = DEFAULT_PUSH_RELAY_URL,
  deviceSecret,
  platform,
  pushTarget,
  apnsEnv = 'production',
  lat,
  lon,
  tz = 'Europe/Berlin',
  rules = {},
  fetchImpl = fetch
}) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(String(deviceSecret || ''))) {
    return Promise.resolve({ ok: false, status: 0, data: { error: 'Invalid deviceSecret' } });
  }
  const latRounded = roundRelayCoord(lat);
  const lonRounded = roundRelayCoord(lon);
  if (!Number.isFinite(latRounded) || !Number.isFinite(lonRounded)) {
    return Promise.resolve({ ok: false, status: 0, data: { error: 'Invalid coordinates' } });
  }
  const body = {
    platform,
    pushTarget,
    ...(platform === 'apns' ? { apnsEnv: apnsEnv === 'sandbox' ? 'sandbox' : 'production' } : {}),
    lat: latRounded,
    lon: lonRounded,
    tz,
    rules
  };
  return relayFetchJson(
    baseUrl,
    '/v1/devices/me',
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${deviceSecret}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    },
    fetchImpl
  );
}

/**
 * GDPR Art. 17 immediate server-side deletion.
 * @param {{ baseUrl?: string, deviceSecret: string, fetchImpl?: typeof fetch }} params
 */
export function unregisterDevice({ baseUrl = DEFAULT_PUSH_RELAY_URL, deviceSecret, fetchImpl = fetch }) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(String(deviceSecret || ''))) {
    return Promise.resolve({ ok: false, status: 0, data: { error: 'Invalid deviceSecret' } });
  }
  return relayFetchJson(
    baseUrl,
    '/v1/devices/me',
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${deviceSecret}`
      }
    },
    fetchImpl
  );
}

/**
 * @param {{ baseUrl?: string, deviceSecret: string, fetchImpl?: typeof fetch }} params
 */
export function sendRelayTestPush({ baseUrl = DEFAULT_PUSH_RELAY_URL, deviceSecret, fetchImpl = fetch }) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(String(deviceSecret || ''))) {
    return Promise.resolve({ ok: false, status: 0, data: { error: 'Invalid deviceSecret' } });
  }
  return relayFetchJson(
    baseUrl,
    '/v1/devices/me/test',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceSecret}`
      }
    },
    fetchImpl
  );
}
