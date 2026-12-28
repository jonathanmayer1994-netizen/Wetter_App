/**
 * BEST WEATHER — Anmeldung beim Push-Dienst (nur Web-App)
 *
 * Der Dienst bekommt den auf etwa 1 km gerundeten Ort samt Namen, die Regeln und eine zufällige Kennung.
 */

import { calculateHaversineDistanceKm } from '../../core/domUtils.js';
import { isNativeIosApp } from '../../core/nativeBridge.js';
import { normalizePollenProfile } from '../../core/pollenEngine.js';
import {
  clearDeviceSecret, fetchRelayConfig, getCurrentWebPushSubscription, getDeviceSecretFingerprint, getOrCreateDeviceSecret,
  isPushRelayEnabled, registerDevice, sendRelayTestPush, setPushRelayEnabled, subscribeWebPush, unregisterDevice, unsubscribeWebPush, updateDeviceLocation
} from '../../core/pushRelayClient.js';
import { state } from '../../core/state.js';
import { isPollenAlarmActive, push, pushLocation, savePushState } from './pushState.js';

const MOVED_KM = 1.5;
const RENEW_AFTER_MS = 12 * 60 * 60 * 1000;
const UNREACHABLE = 'Der Push-Dienst ist gerade nicht erreichbar.';

/** @type {Promise<{ ok: boolean, error?: string }> | null} */
let syncInFlight = null;
let onChange = () => {};

/** Wird nach jeder Änderung am Stand der Anmeldung aufgerufen. */
export const onRelayChanged = (listener) => { onChange = listener; };

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
const placeKey = ({ name, lat, lon }) => `${name}:${lat.toFixed(2)},${lon.toFixed(2)}`;

function relayRules(placeName) {
  const { config } = push;
  return {
    briefingAlert: config.briefingAlert,
    briefingTime: config.briefingTime,
    severeAlert: config.severeAlert,
    hailAlert: config.hailAlert,
    hailThreshold: config.hailThreshold,
    windAlert: config.windAlert,
    windThreshold: config.windThreshold,
    frostAlert: config.frostAlert,
    frostThreshold: config.frostThreshold,
    nowcastRainAlert: config.nowcastRainAlert,
    pollenAlert: isPollenAlarmActive(),
    pollenThreshold: config.pollenThreshold,
    locName: placeName.slice(0, 60)
  };
}

function rememberPlace(place) {
  push.config.lastSyncedLocKey = placeKey(place);
  push.config.lastSyncedGps = { lat: place.lat, lon: place.lon, name: place.name, updatedAt: place.updatedAt };
  push.relay.lastSyncAt = Date.now();
}

function failed(error) {
  Object.assign(push.relay, { connected: false, lastError: error });
  savePushState();
  onChange();
  return { ok: false, error };
}

async function register({ forceSubscribe }) {
  const service = await fetchRelayConfig();
  if (!service.ok || !service.data?.webPushEnabled || !service.data?.vapidPublicKey) return failed(UNREACHABLE);
  push.relay.features = Array.isArray(service.data.features) ? service.data.features : [];

  const existing = forceSubscribe || !push.subscription?.endpoint ? null : await getCurrentWebPushSubscription();
  const subscription = existing || await subscribeWebPush(service.data.vapidPublicKey);
  const place = pushLocation();
  const rules = relayRules(place.name);
  const sentRevision = push.revision;
  const answer = await registerDevice({
    pushTarget: subscription, lat: place.lat, lon: place.lon, tz: timezone(), rules,
    pollenProfile: rules.pollenAlert && push.relay.features.includes('pollen') ? normalizePollenProfile(state.pollenProfile) : null
  });
  if (!answer.ok) return failed(answer.status === 429 ? 'Zu viele Änderungen in kurzer Zeit.' : `Der Push-Dienst hat die Anmeldung abgelehnt (${answer.status}).`);

  push.subscription = subscription;
  rememberPlace(place);
  setPushRelayEnabled(true);
  Object.assign(push.relay, { connected: true, pendingDelete: false, lastError: null, fingerprint: await getDeviceSecretFingerprint(getOrCreateDeviceSecret()) });
  if (sentRevision === push.revision) push.relay.pendingSync = false;
  savePushState();
  onChange();
  return { ok: true };
}

/**
 * Meldet das Gerät mit dem aktuellen Stand an; gleichzeitige Aufrufe teilen sich eine Übertragung.
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export function syncToPushRelay({ forceSubscribe = false } = {}) {
  if (isNativeIosApp()) return Promise.resolve({ ok: true });
  syncInFlight ??= register({ forceSubscribe })
    .catch((err) => failed(err instanceof TypeError ? UNREACHABLE : err.message)) // TypeError: kein Netz
    .finally(() => { syncInFlight = null; });
  return syncInFlight;
}

export const waitForSync = () => syncInFlight || Promise.resolve();

/** Holt eine Löschung nach, die ohne Netz nicht geklappt hat. */
async function finishDelete() {
  if (!push.relay.pendingDelete) return true;
  const answer = await unregisterDevice().catch(() => null);
  if (push.config.enabled) return true;
  push.relay.pendingDelete = !answer?.ok;
  savePushState();
  return !push.relay.pendingDelete;
}

/**
 * Meldet das Gerät ab. Erreicht die Abmeldung den Dienst nicht, bleibt sie vorgemerkt.
 * @param {{ forgetDevice?: boolean }} [options]  auch die Kennung verwerfen; ein eingerichteter Kurzbefehl gilt dann nicht mehr
 * @returns {Promise<boolean>} ob der Dienst die Löschung bestätigt hat
 */
export async function removeFromRelay({ forgetDevice = false } = {}) {
  // Eine laufende Übertragung würde das Gerät sonst gleich wieder anmelden
  await waitForSync();
  if (push.subscription) await unsubscribeWebPush().catch(() => {});
  if (isPushRelayEnabled()) push.relay.pendingDelete = true;
  const isDeleted = await finishDelete();
  setPushRelayEnabled(false);
  push.subscription = null;
  Object.assign(push.relay, { connected: false, lastError: null, pendingSync: false });
  if (isDeleted && forgetDevice) {
    clearDeviceSecret();
    push.relay.fingerprint = '';
  }
  savePushState();
  onChange();
  return isDeleted;
}

/** Hält die Anmeldung aktuell: neuer Endpunkt des Browsers, neuer Standort, ausstehende Änderungen. */
export async function renewRegistration() {
  if (isNativeIosApp()) return;
  if (!push.config.enabled) {
    await finishDelete();
    return;
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const subscription = await getCurrentWebPushSubscription();
  const place = pushLocation();
  const last = push.config.lastSyncedGps;
  const hasNewEndpoint = !subscription || subscription.endpoint !== push.subscription?.endpoint;
  if (!push.relay.connected || push.relay.pendingSync || hasNewEndpoint || Date.now() - push.relay.lastSyncAt > RENEW_AFTER_MS) {
    await syncToPushRelay({ forceSubscribe: hasNewEndpoint });
    return;
  }
  const hasMoved = last && calculateHaversineDistanceKm(last.lat, last.lon, place.lat, place.lon) >= MOVED_KM;
  if (!hasMoved && push.config.lastSyncedLocKey === placeKey(place)) return;
  const answer = await updateDeviceLocation({ lat: place.lat, lon: place.lon, tz: timezone(), locName: place.name });
  if (!answer.ok) return;
  rememberPlace(place);
  savePushState();
  onChange();
}

/** @param {'test' | 'briefing' | 'pollen'} kind */
export async function sendTestPush(kind) {
  if (!push.relay.connected) {
    const sync = await syncToPushRelay({ forceSubscribe: true });
    if (!sync.ok) throw new Error(sync.error);
  }
  const answer = await sendRelayTestPush(kind);
  if (answer.status === 429) throw new Error('Höchstens fünf Tests in zehn Minuten. Bitte warte etwas.');
  if (!answer.ok) throw new Error('Der Push-Dienst konnte die Mitteilung nicht senden.');
}
