/**
 * BEST WEATHER — Zero-Knowledge Push-Relay Client
 * Connects opt-in devices to the Cloudflare Workers + D1 + KV Push-Relay.
 * Privacy guarantees:
 *   - Generates a random local deviceSecret (server stores SHA-256 only).
 *   - Rounds coordinates to 0.01° (~1.1 km) before transmitting.
 *   - Fetches the live VAPID public key from `GET /v1/config` (never hardcoded).
 */

export const STAGING_PUSH_RELAY_URL = 'https://bestweather-push-relay-staging.bestweather-app.workers.dev';
export const PRODUCTION_PUSH_RELAY_URL = 'https://bestweather-push-relay.bestweather-app.workers.dev';
export const DEFAULT_PUSH_RELAY_URL = STAGING_PUSH_RELAY_URL;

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
 * Converts a base64url VAPID public key into a Uint8Array for PushManager.subscribe().
 * @param {string} base64String
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (String(base64String || '').length % 4)) % 4);
  const base64 = (String(base64String || '') + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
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
 * Returns an anonymous short fingerprint (first 8 hex chars of SHA-256) for UI display.
 * @param {string} secret
 * @returns {Promise<string>}
 */
export async function getDeviceSecretFingerprint(secret) {
  const bytes = new TextEncoder().encode(String(secret || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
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
    // Ignore storage errors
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
    // Fallback below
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
 * @param {string} rawUrl
 * @param {Storage | null} [storage]
 * @returns {string | null}
 */
export function setConfiguredRelayUrl(rawUrl, storage) {
  const normalized = normalizeRelayBaseUrl(rawUrl);
  if (!normalized) return null;
  const s = resolveStorage(storage);
  try {
    s?.setItem(PUSH_RELAY_URL_KEY, normalized);
  } catch {
    // Ignore storage errors
  }
  return normalized;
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
  let data;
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
 * Fetches live relay config (including active VAPID public key).
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch }} [options]
 */
export function fetchRelayConfig({ baseUrl = DEFAULT_PUSH_RELAY_URL, fetchImpl = fetch } = {}) {
  return relayFetchJson(baseUrl, '/v1/config', { method: 'GET' }, fetchImpl);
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
 *   pollenProfile?: { enabled: boolean, allergens: string[], sensitivity: string } | null,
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
  pollenProfile = null,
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
    rules,
    ...(pollenProfile ? { pollenProfile } : {})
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
 * Lightweight location-only update (used by iOS Shortcuts & silent GPS refresh).
 * @param {{
 *   baseUrl?: string,
 *   deviceSecret: string,
 *   lat: number,
 *   lon: number,
 *   tz?: string,
 *   locName?: string,
 *   fetchImpl?: typeof fetch
 * }} params
 */
export function updateDeviceLocation({
  baseUrl = DEFAULT_PUSH_RELAY_URL,
  deviceSecret,
  lat,
  lon,
  tz,
  locName,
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
  return relayFetchJson(
    baseUrl,
    '/v1/devices/me/location',
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${deviceSecret}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        lat: latRounded,
        lon: lonRounded,
        ...(tz ? { tz } : {}),
        ...(locName ? { locName } : {})
      })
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
 * @param {{ baseUrl?: string, deviceSecret: string, kind?: 'test' | 'briefing' | 'pollen', fetchImpl?: typeof fetch }} params
 */
export function sendRelayTestPush({ baseUrl = DEFAULT_PUSH_RELAY_URL, deviceSecret, kind = 'test', fetchImpl = fetch }) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(String(deviceSecret || ''))) {
    return Promise.resolve({ ok: false, status: 0, data: { error: 'Invalid deviceSecret' } });
  }
  return relayFetchJson(
    baseUrl,
    '/v1/devices/me/test',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceSecret}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ kind: kind === 'briefing' || kind === 'pollen' ? kind : 'test' })
    },
    fetchImpl
  );
}

/**
 * Returns the active browser PushSubscription JSON or null.
 * @returns {Promise<PushSubscriptionJSON | null>}
 */
export async function getCurrentWebPushSubscription() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.ready;
  if (!reg?.pushManager) return null;
  const sub = await reg.pushManager.getSubscription();
  return sub ? sub.toJSON() : null;
}

/**
 * Ensures a browser PushSubscription bound to the relay's live VAPID public key.
 * Automatically re-subscribes if the server VAPID key rotated.
 * @param {string} vapidPublicKey
 * @returns {Promise<PushSubscriptionJSON>}
 */
export async function subscribeWebPush(vapidPublicKey) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    throw new Error('Service Worker wird in diesem Browser nicht unterstützt.');
  }
  if (!vapidPublicKey) {
    throw new Error('Der Push-Relay liefert aktuell keinen VAPID Public Key.');
  }
  const reg = await navigator.serviceWorker.ready;
  if (!reg?.pushManager) {
    throw new Error('Push-Benachrichtigungen werden hier nicht unterstützt (auf iOS bitte zum Home-Bildschirm hinzufügen).');
  }
  const targetKey = urlBase64ToUint8Array(vapidPublicKey);
  if (targetKey.length !== 65 || targetKey[0] !== 0x04) {
    throw new Error('Ungültiger VAPID Public Key vom Push-Relay (erwartet 65-Byte P-256 Schlüssel).');
  }
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options?.applicationServerKey) {
    const existing = new Uint8Array(sub.options.applicationServerKey);
    const matches = existing.length === targetKey.length && existing.every((b, idx) => b === targetKey[idx]);
    if (!matches) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: targetKey
    });
  }
  return sub.toJSON();
}

/**
 * Unsubscribes the browser PushSubscription if present.
 * @returns {Promise<boolean>}
 */
export async function unsubscribeWebPush() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return false;
  return await sub.unsubscribe();
}
