/**
 * BEST WEATHER — Verbindung zum Push-Dienst (services/push-relay)
 *
 * Das Gerät weist sich mit einer zufälligen Kennung aus, von der der Dienst nur die Prüfsumme speichert.
 * Koordinaten gehen auf zwei Nachkommastellen gerundet hinaus, das ist etwa ein Kilometer.
 */

import { AlpineStorage } from '../storage.js';

export const PUSH_RELAY_URL = 'https://bestweather-push-relay-staging.bestweather-app.workers.dev';
const ENABLED_KEY = 'bw_push_relay_enabled';
const SECRET_KEY = 'bw_push_relay_device_secret';
const VALID_SECRET = /^[A-Za-z0-9_-]{32,128}$/;

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const round = (degrees) => Math.round(degrees * 100) / 100;

// --- Kennung des Geräts ----------------------------------------------------------------------------------------------

export function getOrCreateDeviceSecret() {
  const saved = String(AlpineStorage.safeGetItem(SECRET_KEY, ''));
  if (VALID_SECRET.test(saved)) return saved;
  const secret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  AlpineStorage.safeSetItem(SECRET_KEY, secret);
  return secret;
}

export const clearDeviceSecret = () => AlpineStorage.safeRemoveItem(SECRET_KEY);

/** Kurzform zum Anzeigen: die ersten acht Zeichen der Prüfsumme */
export async function getDeviceSecretFingerprint(secret) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest, 0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Ob dieses Gerät beim Dienst angemeldet ist */
export const isPushRelayEnabled = () => String(AlpineStorage.safeGetItem(ENABLED_KEY, '')) === '1';
export function setPushRelayEnabled(isEnabled) {
  if (isEnabled) AlpineStorage.safeSetItem(ENABLED_KEY, '1');
  else AlpineStorage.safeRemoveItem(ENABLED_KEY);
}

// --- Anfragen ----------------------------------------------------------------------------------------------------------

/** @returns {Promise<{ ok: boolean, status: number, data: any }>} */
async function request(method, path, body) {
  const response = await fetch(`${PUSH_RELAY_URL}/v1/${path}`, {
    method,
    cache: 'no-store',
    headers: {
      ...(path.startsWith('devices/') ? { Authorization: `Bearer ${getOrCreateDeviceSecret()}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body && JSON.stringify(body)
  });
  return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) };
}

/** Öffentlicher Schlüssel und Fähigkeiten des Dienstes */
export const fetchRelayConfig = () => request('GET', 'config');

/**
 * Meldet dieses Gerät an oder ändert seine Regeln.
 * @param {{ pushTarget: PushSubscriptionJSON, lat: number, lon: number, tz: string, rules: Record<string, any>, pollenProfile: any }} device
 */
export const registerDevice = ({ pushTarget, lat, lon, tz, rules, pollenProfile }) => request('PUT', 'devices/me', {
  platform: 'webpush', pushTarget, lat: round(lat), lon: round(lon), tz, rules, ...(pollenProfile ? { pollenProfile } : {})
});

export const updateDeviceLocation = ({ lat, lon, tz, locName }) => request('PATCH', 'devices/me/location', { lat: round(lat), lon: round(lon), tz, locName });

/** Löscht alles, was der Dienst über dieses Gerät gespeichert hat. */
export const unregisterDevice = () => request('DELETE', 'devices/me');

/** @param {'test' | 'briefing' | 'pollen'} kind */
export const sendRelayTestPush = (kind) => request('POST', 'devices/me/test', { kind });

// --- Anmeldung des Browsers für Web-Push ---------------------------------------------------------------------------------

async function pushManager() {
  if (!navigator.serviceWorker) return null;
  return (await navigator.serviceWorker.ready).pushManager || null;
}

/** @returns {Promise<PushSubscriptionJSON | null>} */
export async function getCurrentWebPushSubscription() {
  const subscription = await (await pushManager())?.getSubscription();
  return subscription?.toJSON() || null;
}

/**
 * Meldet den Browser mit dem Schlüssel des Dienstes an, bei einem neuen Schlüssel noch einmal.
 * @returns {Promise<PushSubscriptionJSON>}
 */
export async function subscribeWebPush(publicKey) {
  const manager = await pushManager();
  if (!manager) throw new Error('Dieser Browser kann keine Mitteilungen empfangen. Füge die App auf dem iPhone zuerst zum Home-Bildschirm hinzu.');
  const key = fromBase64Url(publicKey);
  let subscription = await manager.getSubscription();
  const current = subscription?.options?.applicationServerKey;
  if (current && toBase64Url(new Uint8Array(current)) !== toBase64Url(key)) {
    await subscription.unsubscribe().catch(() => {});
    subscription = null;
  }
  subscription ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return subscription.toJSON();
}

export async function unsubscribeWebPush() {
  await (await (await pushManager())?.getSubscription())?.unsubscribe();
}
