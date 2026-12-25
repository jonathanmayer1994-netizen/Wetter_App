/**
 * BEST WEATHER — Notifications & Cloudflare Zero-Knowledge Push-Relay Controller
 * - Web-PWA: Connects directly to Cloudflare Workers + D1 + KV Push-Relay using live
 *   VAPID keys (`GET /v1/config`), RFC 8291 encrypted Web Push, and GDPR Art. 17 deletion.
 * - Native iOS App: Local notifications only. Alert rules run when weather is loaded while
 *   the app is open; the daily briefing is a repeating reminder without weather values. The
 *   pollen alarm is planned days ahead on the device, so it also arrives with the app closed.
 * - Notification Feed Modal: Persists and displays 24h notification history via IndexedDB.
 */

import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';
import { escapeHtml } from '../core/domUtils.js';
import { dispatcher, ACTIONS } from '../core/dispatcher.js';
import { ModalManager } from '../core/modalManager.js';
import { evaluateAlertRules, getLocalTimeInfo } from '../core/push/alertEngine.js';
import { POLLEN_SPECIES, buildPollenOutlook, describePollenOutlook, normalizePollenProfile } from '../core/pollenEngine.js';
import { MicroEngine } from '../microEngine.js';
import { WARNING_LEVELS, warningsForSpan } from '../core/officialWarnings.js';
import { getOfficialWarnings } from './warnings.js';
import {
  isNativeIosApp,
  getNativePushPermissionState,
  requestNativePushPermission,
  sendNativeLocalNotification,
  scheduleNativeDailyBriefing,
  cancelNativeLocalNotifications,
  syncNativePollenAlarm,
  consumePendingNotificationTab,
  initNativeLegalLinks
} from '../core/nativeBridge.js';
import {
  STAGING_PUSH_RELAY_URL,
  PRODUCTION_PUSH_RELAY_URL,
  getConfiguredRelayUrl,
  setConfiguredRelayUrl,
  getOrCreateDeviceSecret,
  clearDeviceSecret,
  getDeviceSecretFingerprint,
  isPushRelayEnabled,
  setPushRelayEnabled,
  fetchRelayConfig,
  registerDevice,
  updateDeviceLocation,
  unregisterDevice,
  sendRelayTestPush,
  getCurrentWebPushSubscription,
  subscribeWebPush,
  unsubscribeWebPush
} from '../core/pushRelayClient.js';
import {
  getNotifications,
  saveNotification,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  clearAllNotifications,
  getUnreadNotificationCount,
  formatNotifRelativeTime,
  getNotifTypeMeta
} from './notification-store.js';

const STORAGE_KEYS = {
  CONFIG: 'bw_push_config',
  RELAY_META: 'bw_push_relay_meta',
  SUBSCRIPTION: 'bw_push_subscription',
  LOC_MODE: 'bw_push_location_mode',
  FIXED_LOC: 'bw_push_fixed_location'
};

const PUSH_LOCATION_MOVE_KM = 1.5;

const DEFAULT_CONFIG = {
  enabled: false,
  windAlert: true,
  windThreshold: 60,
  frostAlert: true,
  frostThreshold: 0,
  briefingAlert: true,
  briefingTime: '07:00',
  severeAlert: true,
  hailAlert: true,
  hailThreshold: 50,
  nowcastRainAlert: true,
  pollenAlert: false,
  pollenThreshold: 2,
  pollenConsentAt: null,
  quietStart: 22,
  quietEnd: 6,
  locationMode: 'gps',
  fixedLocation: null,
  lastSyncedLocKey: null,
  lastSyncedGps: null
};

let currentConfig = { ...DEFAULT_CONFIG };
let relayMeta = {
  connected: false,
  env: 'staging',
  lastSyncAt: 0,
  lastSyncStatus: 'Noch nicht verbunden',
  lastError: null,
  fingerprint: '',
  pendingSync: false,
  pendingDelete: false,
  features: []
};
let currentSubscription = null;
let _nativePushPermState = 'default';
let _syncInFlight = null;
let _clockTimer = null;
let _activeHighlightNotifId = null;

const SAVED_LABEL = '✓ Automatisch gespeichert';
const AUTO_SYNC_DEBOUNCE_MS = 1200;
const AUTO_SYNC_RETRY_MS = [30000, 120000, 600000];

let _autoSyncTimer = null;
let _autoSyncRetries = 0;
let _configRevision = 0;

// =============================================================================
// STATE & LOCATION HELPERS
// =============================================================================

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getLocalTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
  } catch {
    return 'Europe/Berlin';
  }
}

function parseBriefingTimeParts(timeStr = '07:00') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '').trim());
  return {
    hour: m ? Math.max(0, Math.min(23, parseInt(m[1], 10))) : 7,
    minute: m ? Math.max(0, Math.min(59, parseInt(m[2], 10))) : 0
  };
}

function getRelayEnvKey(url = getConfiguredRelayUrl()) {
  return url === PRODUCTION_PUSH_RELAY_URL ? 'production' : 'staging';
}

function loadNotificationState() {
  const savedCfg = AlpineStorage.safeGetItem(STORAGE_KEYS.CONFIG, null);
  currentConfig = { ...DEFAULT_CONFIG, ...(savedCfg && typeof savedCfg === 'object' ? savedCfg : {}) };
  const savedMode = AlpineStorage.safeGetItem(STORAGE_KEYS.LOC_MODE, null);
  if (savedMode === 'fixed' || savedMode === 'gps') currentConfig.locationMode = savedMode;
  const savedFixed = AlpineStorage.safeGetItem(STORAGE_KEYS.FIXED_LOC, null);
  if (savedFixed && Number.isFinite(savedFixed.lat)) currentConfig.fixedLocation = savedFixed;

  const savedMeta = AlpineStorage.safeGetItem(STORAGE_KEYS.RELAY_META, null);
  if (savedMeta && typeof savedMeta === 'object') {
    relayMeta = { ...relayMeta, ...savedMeta };
  }
  relayMeta.env = getRelayEnvKey();
  if (!isNativeIosApp() && !currentConfig.pollenConsentAt) currentConfig.pollenAlert = false;
  currentSubscription = AlpineStorage.safeGetItem(STORAGE_KEYS.SUBSCRIPTION, null);
}

function saveNotificationState() {
  AlpineStorage.safeSetItem(STORAGE_KEYS.CONFIG, currentConfig);
  AlpineStorage.safeSetItem(STORAGE_KEYS.LOC_MODE, currentConfig.locationMode);
  if (currentConfig.fixedLocation) {
    AlpineStorage.safeSetItem(STORAGE_KEYS.FIXED_LOC, currentConfig.fixedLocation);
  }
  AlpineStorage.safeSetItem(STORAGE_KEYS.RELAY_META, relayMeta);
  if (currentSubscription) {
    AlpineStorage.safeSetItem(STORAGE_KEYS.SUBSCRIPTION, currentSubscription);
  }
}

export function getEffectivePushLocation() {
  const mode = currentConfig.locationMode === 'fixed' ? 'fixed' : 'gps';
  const cachedGps = AlpineStorage.safeGetItem('best_weather_last_gps', null);
  const curLoc = state.currentLocation;

  if (mode === 'fixed') {
    const chosen = (currentConfig.fixedLocation && Number.isFinite(currentConfig.fixedLocation.lat))
      ? currentConfig.fixedLocation
      : curLoc;
    if (chosen && Number.isFinite(chosen.lat) && Number.isFinite(chosen.lon)) {
      return {
        name: chosen.name || 'Mein Standort',
        lat: Number(chosen.lat),
        lon: Number(chosen.lon),
        elevation: Number(chosen.elevation) || 674,
        source: 'fixed',
        updatedAt: chosen.updatedAt || Date.now()
      };
    }
  }

  const validCurGps = curLoc && curLoc.isGps && Number.isFinite(curLoc.lat) && Number.isFinite(curLoc.lon) ? curLoc : null;
  const validCachedGps = cachedGps && Number.isFinite(cachedGps.lat) && Number.isFinite(cachedGps.lon) ? cachedGps : null;
  const bestGps = (validCurGps && (!validCachedGps || (validCurGps.updatedAt || 0) >= (validCachedGps.updatedAt || 0)))
    ? validCurGps
    : validCachedGps;

  if (bestGps) {
    return {
      name: bestGps.name || 'Mein Standort',
      lat: Number(bestGps.lat),
      lon: Number(bestGps.lon),
      elevation: Number(bestGps.elevation) || 674,
      source: 'gps',
      updatedAt: bestGps.updatedAt || Date.now()
    };
  }

  return {
    name: curLoc?.name || 'Kempten (Allgäu)',
    lat: Number(curLoc?.lat) || 47.7267,
    lon: Number(curLoc?.lon) || 10.3168,
    elevation: Number(curLoc?.elevation) || 674,
    source: 'fallback',
    updatedAt: Date.now()
  };
}

/** Im Web werden die Allergene an den Push-Server übertragen, dafür ist eine Einwilligung nötig. */
function isPollenAlarmActive() {
  return Boolean(currentConfig.pollenAlert && state.pollenEnabled !== false && (isNativeIosApp() || currentConfig.pollenConsentAt));
}

function buildRelayRulesPayload(locName) {
  return {
    briefingAlert: Boolean(currentConfig.briefingAlert),
    briefingTime: currentConfig.briefingTime || '07:00',
    severeAlert: Boolean(currentConfig.severeAlert),
    hailAlert: Boolean(currentConfig.hailAlert),
    hailThreshold: Number(currentConfig.hailThreshold) || 50,
    windAlert: Boolean(currentConfig.windAlert),
    windThreshold: Number(currentConfig.windThreshold) || 60,
    frostAlert: Boolean(currentConfig.frostAlert),
    frostThreshold: Number(currentConfig.frostThreshold ?? 0),
    nowcastRainAlert: Boolean(currentConfig.nowcastRainAlert),
    pollenAlert: isPollenAlarmActive(),
    pollenThreshold: Number(currentConfig.pollenThreshold) || 2,
    locName: String(locName || '').slice(0, 60)
  };
}

export function getActiveBackendMode() {
  if (isNativeIosApp()) return 'native-local';
  if (relayMeta.connected && isPushRelayEnabled()) return `cloudflare-${getRelayEnvKey()}`;
  if (currentConfig.enabled) return 'local-only';
  return 'inactive';
}

// =============================================================================
// CLOUDFLARE PUSH-RELAY OPERATIONS (WEB-PWA)
// =============================================================================

export async function syncToPushRelay({ forceSubscribe = false } = {}) {
  if (isNativeIosApp()) return { ok: true, native: true };
  if (_syncInFlight) return _syncInFlight;

  _syncInFlight = (async () => {
    const baseUrl = getConfiguredRelayUrl();
    setSyncStatus('Verbinde mit Push-Relay…');

    const cfgRes = await fetchRelayConfig({ baseUrl });
    if (!cfgRes.ok || !cfgRes.data?.webPushEnabled || !cfgRes.data?.vapidPublicKey) {
      const reason = cfgRes.data?.error || 'Push-Relay nicht erreichbar oder VAPID nicht konfiguriert.';
      relayMeta.connected = false;
      relayMeta.lastError = reason;
      relayMeta.lastSyncStatus = reason;
      saveNotificationState();
      updateUIElements();
      return { ok: false, error: reason };
    }

    relayMeta.features = Array.isArray(cfgRes.data.features) ? cfgRes.data.features : [];

    let sub = currentSubscription;
    if (forceSubscribe || !sub || !sub.endpoint) {
      sub = await subscribeWebPush(cfgRes.data.vapidPublicKey);
    } else {
      const liveSub = await getCurrentWebPushSubscription();
      sub = liveSub || await subscribeWebPush(cfgRes.data.vapidPublicKey);
    }

    const secret = getOrCreateDeviceSecret();
    const effLoc = getEffectivePushLocation();
    const tz = getLocalTimezone();
    const rules = buildRelayRulesPayload(effLoc.name);
    const sentRevision = _configRevision;

    const regRes = await registerDevice({
      baseUrl,
      deviceSecret: secret,
      platform: 'webpush',
      pushTarget: sub,
      lat: effLoc.lat,
      lon: effLoc.lon,
      tz,
      rules,
      pollenProfile: rules.pollenAlert && relayMeta.features.includes('pollen') ? normalizePollenProfile(state.pollenProfile) : null
    });

    if (!regRes.ok) {
      const errMsg = regRes.data?.error || `HTTP ${regRes.status}`;
      relayMeta.connected = false;
      relayMeta.lastError = errMsg;
      relayMeta.lastSyncStatus = `Relay-Sync fehlgeschlagen (${errMsg})`;
      saveNotificationState();
      updateUIElements();
      return { ok: false, error: errMsg };
    }

    currentSubscription = sub;
    currentConfig.lastSyncedLocKey = `${effLoc.name}:${effLoc.lat.toFixed(2)},${effLoc.lon.toFixed(2)}`;
    currentConfig.lastSyncedGps = { lat: effLoc.lat, lon: effLoc.lon, name: effLoc.name, updatedAt: effLoc.updatedAt || Date.now() };
    setPushRelayEnabled(true);
    relayMeta.connected = true;
    relayMeta.pendingDelete = false;
    relayMeta.env = cfgRes.data.env || getRelayEnvKey(baseUrl);
    relayMeta.lastError = null;
    relayMeta.lastSyncAt = Date.now();
    relayMeta.lastSyncStatus = 'Aktiv · Cloudflare Push-Relay verbunden';
    if (sentRevision === _configRevision) relayMeta.pendingSync = false;
    relayMeta.fingerprint = await getDeviceSecretFingerprint(secret);

    saveNotificationState();
    updateUIElements();
    setSyncStatus(relayMeta.pendingSync ? 'Wird gespeichert…' : SAVED_LABEL);
    return { ok: true, latRounded: regRes.data?.latRounded, lonRounded: regRes.data?.lonRounded };
  })().finally(() => {
    _syncInFlight = null;
  });

  return _syncInFlight;
}

export async function enablePushNotifications() {
  if (isNativeIosApp()) {
    const granted = await requestNativePushPermission();
    _nativePushPermState = granted ? 'granted' : 'denied';
    if (!granted) {
      currentConfig.enabled = false;
      saveNotificationState();
      updateUIElements();
      throw new Error('Berechtigung für iOS-Mitteilungen wurde verweigert.');
    }
    currentConfig.enabled = true;
    saveNotificationState();
    await syncNativeLocalNotifications().catch(() => {});
    updateUIElements();
    return { ok: true, native: true };
  }

  if (typeof Notification === 'undefined') {
    throw new Error('Dieser Browser unterstützt keine Push-Mitteilungen. Auf dem iPhone bitte erst zum Home-Bildschirm hinzufügen.');
  }

  let perm = Notification.permission;
  if (perm !== 'granted') {
    perm = await Notification.requestPermission();
  }
  if (perm !== 'granted') {
    currentConfig.enabled = false;
    saveNotificationState();
    updateUIElements();
    throw new Error('Benachrichtigungen wurden nicht erlaubt.');
  }

  currentConfig.enabled = true;
  saveNotificationState();
  updateUIElements();

  const res = await syncToPushRelay({ forceSubscribe: true });
  if (!res.ok) {
    setSyncStatus(`Lokal aktiv (${res.error})`);
  }
  return res;
}

/** Ohne Netz bleibt die Löschung vorgemerkt, damit keine Daten auf dem Server zurückbleiben. */
async function retryPendingDelete() {
  if (!relayMeta.pendingDelete) return true;
  const res = await unregisterDevice({ baseUrl: getConfiguredRelayUrl(), deviceSecret: getOrCreateDeviceSecret() }).catch(() => null);
  if (currentConfig.enabled) return true;
  relayMeta.pendingDelete = !res?.ok;
  saveNotificationState();
  return !relayMeta.pendingDelete;
}

export async function disablePushNotifications() {
  if (isNativeIosApp()) {
    cancelAutoSync();
    await cancelNativeLocalNotifications().catch(() => {});
    currentConfig.enabled = false;
    saveNotificationState();
    updateUIElements();
    return { ok: true };
  }

  // Sofort ausschalten und eine laufende Übertragung abwarten, sonst meldet sie das Gerät wieder an
  cancelAutoSync();
  relayMeta.pendingSync = false;
  currentConfig.enabled = false;
  saveNotificationState();
  updateUIElements();
  if (_syncInFlight) await _syncInFlight.catch(() => {});

  await unsubscribeWebPush().catch(() => {});
  const secret = AlpineStorage.safeGetItem(STORAGE_KEYS.CONFIG, null) ? getOrCreateDeviceSecret() : null;
  if (secret && isPushRelayEnabled()) relayMeta.pendingDelete = true;
  const deleted = await retryPendingDelete();
  setPushRelayEnabled(false);
  currentConfig.enabled = false;
  currentSubscription = null;
  relayMeta.connected = false;
  relayMeta.lastError = null;
  relayMeta.lastSyncStatus = deleted ? 'Deaktiviert & vom Server entfernt' : 'Deaktiviert, Löschung auf dem Server steht noch aus';
  AlpineStorage.safeRemoveItem(STORAGE_KEYS.SUBSCRIPTION);
  saveNotificationState();
  updateUIElements();
  setSyncStatus(deleted ? 'Deaktiviert & auf Server gelöscht' : 'Deaktiviert. Der Server ist nicht erreichbar, die Löschung wird automatisch nachgeholt.');
  return { ok: true };
}

export async function deleteDeviceFromPushRelay() {
  cancelAutoSync();
  relayMeta.pendingSync = false;
  if (_syncInFlight) await _syncInFlight.catch(() => {});
  const secret = getOrCreateDeviceSecret();
  const res = await unregisterDevice({ baseUrl: getConfiguredRelayUrl(), deviceSecret: secret });
  await unsubscribeWebPush().catch(() => {});
  clearDeviceSecret();
  setPushRelayEnabled(false);
  currentConfig.enabled = false;
  currentSubscription = null;
  relayMeta.connected = false;
  relayMeta.lastSyncAt = 0;
  relayMeta.lastError = null;
  relayMeta.fingerprint = '';
  relayMeta.lastSyncStatus = 'Auf Server gelöscht (DSGVO Art. 17)';
  AlpineStorage.safeRemoveItem(STORAGE_KEYS.SUBSCRIPTION);
  saveNotificationState();
  updateUIElements();
  return res;
}

export async function triggerRelayTestPush(kind = 'test') {
  if (isNativeIosApp()) {
    return sendLocalTestPush();
  }
  if (!currentConfig.enabled || !relayMeta.connected) {
    const syncRes = await syncToPushRelay({ forceSubscribe: true });
    if (!syncRes.ok) {
      throw new Error(syncRes.error || 'Relay-Verbindung fehlgeschlagen.');
    }
  }
  const secret = getOrCreateDeviceSecret();
  const res = await sendRelayTestPush({
    baseUrl: getConfiguredRelayUrl(),
    deviceSecret: secret,
    kind
  });
  if (!res.ok) {
    throw new Error(res.data?.error || res.data?.reason || `Test-Push fehlgeschlagen (HTTP ${res.status})`);
  }
  return res;
}

export async function selfHealPushSubscription() {
  if (isNativeIosApp()) return { ok: true, skipped: true };
  if (!currentConfig.enabled) {
    await retryPendingDelete();
    return { ok: true, skipped: true };
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return { ok: true, skipped: true };

  try {
    const liveSub = await getCurrentWebPushSubscription();
    const effLoc = getEffectivePushLocation();
    const prevGps = currentConfig.lastSyncedGps;
    const distKm = (prevGps && Number.isFinite(prevGps.lat) && Number.isFinite(prevGps.lon))
      ? haversineDistanceKm(prevGps.lat, prevGps.lon, effLoc.lat, effLoc.lon)
      : 0;
    const locKey = `${effLoc.name}:${effLoc.lat.toFixed(2)},${effLoc.lon.toFixed(2)}`;
    const staleSync = (Date.now() - (relayMeta.lastSyncAt || 0)) > 12 * 60 * 60 * 1000;
    const endpointChanged = !liveSub || liveSub.endpoint !== currentSubscription?.endpoint;
    const locationChanged = distKm >= PUSH_LOCATION_MOVE_KM || Boolean(currentConfig.lastSyncedLocKey && currentConfig.lastSyncedLocKey !== locKey);

    if (!relayMeta.connected || relayMeta.pendingSync || endpointChanged || staleSync) {
      return await syncToPushRelay({ forceSubscribe: endpointChanged });
    }
    if (locationChanged) {
      const secret = getOrCreateDeviceSecret();
      const locRes = await updateDeviceLocation({
        baseUrl: getConfiguredRelayUrl(),
        deviceSecret: secret,
        lat: effLoc.lat,
        lon: effLoc.lon,
        tz: getLocalTimezone(),
        locName: effLoc.name
      });
      if (locRes.ok) {
        currentConfig.lastSyncedLocKey = locKey;
        currentConfig.lastSyncedGps = { lat: effLoc.lat, lon: effLoc.lon, name: effLoc.name, updatedAt: effLoc.updatedAt || Date.now() };
        relayMeta.lastSyncAt = Date.now();
        saveNotificationState();
        updateUIElements();
      }
      return locRes;
    }
    return { ok: true, upToDate: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

// =============================================================================
// NATIVE iOS LOCAL NOTIFICATIONS
// =============================================================================

async function syncNativeLocalNotifications() {
  if (!isNativeIosApp()) return { ok: false, skipped: true };
  if (!currentConfig.enabled) {
    await cancelNativeLocalNotifications();
    return { ok: true, scheduled: false };
  }
  planNativePollenAlarm().catch(() => {});
  const { hour, minute } = parseBriefingTimeParts(currentConfig.briefingTime || '07:00');
  const effLoc = getEffectivePushLocation();
  const locName = effLoc.name || state.currentLocation?.name || 'Mein Standort';
  return scheduleNativeDailyBriefing({
    enabled: Boolean(currentConfig.enabled && currentConfig.briefingAlert),
    hour,
    minute,
    // Wiederholt sich täglich mit festem Text, deshalb ohne Wetterwerte.
    title: `📊 Tageswetter für ${locName}`,
    body: 'Tippe hier, um die aktuelle Vorhersage zu laden.'
  });
}

/** Letzte Antwort der App: `{ ok, upcoming, delivered, checkedUntil }` */
let _nativePollenPlan = null;

async function planNativePollenAlarm() {
  const target = getEffectivePushLocation();
  const plan = await syncNativePollenAlarm(isPollenAlarmActive() ? {
    lat: target.lat,
    lon: target.lon,
    elevation: Number(target.elevation) || null,
    locName: target.name || 'Dein Standort',
    threshold: Number(currentConfig.pollenThreshold) || 2,
    profile: normalizePollenProfile(state.pollenProfile)
  } : null);
  if (plan?.superseded) return;
  _nativePollenPlan = plan;

  // Bei geschlossener App zugestellte Meldungen in die Mitteilungsliste übernehmen, jede nur einmal
  const seenUntil = Number(relayMeta.pollenFeedUntil) || 0;
  const fresh = (plan?.delivered || []).filter((e) => e.fireAtMs > seenUntil);
  for (const e of fresh) {
    await saveNotification({ id: e.id, title: e.title, body: e.body, tag: e.id, type: 'pollen', timestamp: e.fireAtMs, data: { tab: 'tab-overview', timestamp: e.fireAtMs } }).catch(() => {});
  }
  if (fresh.length > 0) {
    relayMeta.pollenFeedUntil = Math.max(...fresh.map((e) => e.fireAtMs));
    saveNotificationState();
    renderNotificationFeed().catch(() => {});
  }
  renderPollenAlarm();
}

function describeNativePollenPlan(names) {
  const plan = _nativePollenPlan;
  const day = (key) => new Date(`${key}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
  if (!plan) return `Aktiv für ${names}.`;
  if (!plan.ok) return 'Gespeichert. Die Pollenvorhersage wird geladen, sobald du wieder online bist.';
  if (!plan.checkedUntil) return 'Für diesen Ort gibt es derzeit keine Pollendaten.';
  const next = (plan.upcoming || []).find((e) => e.fireAtMs > Date.now());
  if (next) return `Aktiv für ${names}. Nächste Meldung: ${day(next.dateKey)}, 6 Uhr.`;
  return `Aktiv für ${names}. Bis ${day(plan.checkedUntil)} wird deine Stufe voraussichtlich nicht erreicht.`;
}

const NATIVE_ALERT_STATE_KEY = 'bw_native_alert_state';
const NATIVE_ALERT_MAX_KM = 5;

/**
 * Prüft die Warnregeln mit den gerade geladenen Daten. Liefert nichts, wenn die Daten zu einem
 * anderen Ort gehören: Sonst stünde das Wetter eines Suchorts unter dem Namen des Mitteilungsorts.
 */
export function buildNativeLocalAlerts(weatherData, loadedLoc, targetLoc, config, alertState, nowMs = Date.now()) {
  if (!weatherData?.hourly || !loadedLoc || !targetLoc) return [];
  const km = haversineDistanceKm(Number(loadedLoc.lat), Number(loadedLoc.lon), Number(targetLoc.lat), Number(targetLoc.lon));
  if (!(km <= NATIVE_ALERT_MAX_KM)) return [];
  const timeInfo = getLocalTimeInfo(weatherData.timezone, config.quietStart, config.quietEnd, new Date(nowMs));
  return evaluateAlertRules(
    { rules: { ...config, briefingAlert: false }, location: { name: targetLoc.name } },
    weatherData, alertState, timeInfo, nowMs
  );
}

/**
 * Amtliche Warnungen ab Stufe Orange, jede nur einmal. Rot und Violett kommen auch in der Nachtruhe.
 * Nicht vollständig geprüfte Ergebnisse können alte Warnungen enthalten und lösen nichts aus.
 */
export function buildOfficialWarningAlerts(result, locName, alertState, isQuietHours, nowMs = Date.now()) {
  if (result?.status !== 'ok') return [];
  const sent = Object.fromEntries(Object.entries(alertState.official || {}).filter(([, expires]) => expires > nowMs));
  const alerts = [];
  for (const w of warningsForSpan(result.warnings, nowMs, nowMs + 24 * 3600000)) {
    const key = `${w.agency}|${w.event}|${w.level}`;
    if (w.level < 2 || sent[key] || (isQuietHours && w.level < 3)) continue;
    sent[key] = w.expiresMs ?? nowMs + 24 * 3600000;
    alerts.push({
      type: 'official',
      title: `⚠️ Amtliche Warnung: ${w.event}`,
      body: `${locName}: Stufe ${WARNING_LEVELS[w.level].name}, herausgegeben von ${w.agency}. Tippe für Details.`,
      tag: `official-${key}`,
      data: { tab: 'tab-overview' }
    });
  }
  alertState.official = sent;
  return alerts;
}

/** Pollen-Ausblick für den Mitteilungsort, berechnet auf dem Gerät (Testmeldung der iOS-App). */
async function loadPollenOutlook(target) {
  const aq = await MicroEngine.fetchAirQualityAndUV(target.lat, target.lon, target.elevation);
  if (!aq?.pollenHourly) throw new Error('Pollendaten sind gerade nicht erreichbar.');
  // Ortszeit der Vorhersage, nicht die Zeitzone des Geräts
  const dateKey = String(aq.timestamp).slice(0, 10);
  const hour = Number(String(aq.timestamp).slice(11, 13));
  return buildPollenOutlook(aq.pollenHourly, {
    dateKey,
    fromHour: hour >= 22 ? 0 : hour,
    profile: state.pollenProfile,
    elevation: target.elevation
  });
}

async function evaluateNativeLocalAlerts(weatherData, loadedLoc) {
  if (!isNativeIosApp() || !currentConfig.enabled || !weatherData?.hourly) return;
  if (await getNativePushPermissionState() !== 'granted') return;

  const stored = AlpineStorage.safeGetItem(NATIVE_ALERT_STATE_KEY, {});
  const alertState = stored && typeof stored === 'object' ? { ...stored } : {};
  const target = getEffectivePushLocation();
  const alerts = buildNativeLocalAlerts(weatherData, loadedLoc, target, currentConfig, alertState);
  if (currentConfig.severeAlert) {
    const official = await getOfficialWarnings(target.lat, target.lon).catch(() => null);
    const { isQuietHours } = getLocalTimeInfo(weatherData.timezone, currentConfig.quietStart, currentConfig.quietEnd, new Date());
    alerts.unshift(...buildOfficialWarningAlerts(official, target.name || 'Dein Standort', alertState, isQuietHours));
  }
  AlpineStorage.safeSetItem(NATIVE_ALERT_STATE_KEY, alertState);

  for (const item of alerts) {
    const id = `bw-native-${item.type}-${Date.now()}`;
    const tab = item.data?.tab || 'tab-overview';
    await saveNotification({ id, title: item.title, body: item.body, tag: item.tag, type: item.type, data: { tab, timestamp: Date.now() } }).catch(() => {});
    await sendNativeLocalNotification({ id, title: item.title, body: item.body, tab }).catch(() => {});
  }
  if (alerts.length > 0) renderNotificationFeed().catch(() => {});
}

export async function sendLocalTestPush() {
  const effLoc = getEffectivePushLocation();
  const locName = effLoc.name || state.currentLocation?.name || 'Kempten (Allgäu)';
  const currentTemp = state.weatherData?.current?.temperature_2m !== undefined
    ? `${Math.round(state.weatherData.current.temperature_2m)}°C`
    : '—';

  const notifEntry = {
    title: '🔔 Best Weather — Banner-Test',
    body: `Standort: ${locName} (${currentTemp}). Lokale Mitteilung erfolgreich ausgelöst.`,
    tag: 'best-weather-test-alert',
    type: 'test',
    data: { tab: 'tab-overview', timestamp: Date.now() }
  };

  if (isNativeIosApp()) {
    let perm = await getNativePushPermissionState();
    if (perm !== 'granted') {
      const granted = await requestNativePushPermission();
      if (!granted) throw new Error('Berechtigung für iOS-Mitteilungen nicht erteilt.');
    }
    await saveNotification(notifEntry).catch(() => {});
    renderNotificationFeed().catch(() => {});
    const res = await sendNativeLocalNotification({ id: `bw-test-${Date.now()}`, title: notifEntry.title, body: notifEntry.body, tab: 'tab-overview' });
    if (res && res.ok === false) throw new Error(res.error || 'Lokale Mitteilung fehlgeschlagen.');
    return { ok: true, native: true };
  }

  if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
    const p = await Notification.requestPermission();
    if (p !== 'granted') throw new Error('Berechtigung für Browser-Mitteilungen nicht erteilt.');
  }
  await saveNotification(notifEntry).catch(() => {});
  renderNotificationFeed().catch(() => {});

  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.ready;
    if (reg?.showNotification) {
      await reg.showNotification(notifEntry.title, { body: notifEntry.body, tag: notifEntry.tag, renotify: true, data: notifEntry.data });
      return { ok: true };
    }
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    new Notification(notifEntry.title, { body: notifEntry.body, tag: notifEntry.tag });
  }
  return { ok: true };
}

// =============================================================================
// UI RENDERING & FORM SYNCHRONIZATION
// =============================================================================

function setSyncStatus(msg) {
  const el = document.getElementById('notif-sync-status-msg');
  if (el) el.textContent = msg;
}

function cancelAutoSync() {
  clearTimeout(_autoSyncTimer);
  _autoSyncTimer = null;
}

/**
 * Speichert jede Änderung sofort auf dem Gerät und gibt sie gebündelt weiter: im Web an das
 * Push-Relay, in der iOS-App an die lokalen Mitteilungen. `pendingSync` bleibt gespeichert, bis die
 * Übertragung geklappt hat, damit eine Änderung auch nach Funkloch oder Neustart noch ankommt.
 */
function commitNotificationChange() {
  _configRevision++;
  _autoSyncRetries = 0;
  relayMeta.pendingSync = Boolean(currentConfig.enabled) && !isNativeIosApp();
  saveNotificationState();
  cancelAutoSync();
  if (!currentConfig.enabled) {
    setSyncStatus(SAVED_LABEL);
    return;
  }
  setSyncStatus('Wird gespeichert…');
  _autoSyncTimer = setTimeout(flushAutoSync, AUTO_SYNC_DEBOUNCE_MS);
}

async function flushAutoSync() {
  cancelAutoSync();
  if (!currentConfig.enabled) return;
  if (isNativeIosApp()) {
    const ok = await syncNativeLocalNotifications().then(() => true, () => false);
    setSyncStatus(ok ? SAVED_LABEL : 'Auf dem Gerät gespeichert, Erinnerung konnte nicht geplant werden');
    return;
  }
  // Eine laufende Übertragung kann noch den alten Stand enthalten
  if (_syncInFlight) await _syncInFlight.catch(() => {});
  if (!relayMeta.pendingSync || !currentConfig.enabled) return;
  const res = await syncToPushRelay().catch((err) => ({ ok: false, error: err?.message || String(err) }));
  if (res.ok) {
    _autoSyncRetries = 0;
    if (relayMeta.pendingSync && !_autoSyncTimer) _autoSyncTimer = setTimeout(flushAutoSync, AUTO_SYNC_DEBOUNCE_MS);
    return;
  }
  setSyncStatus('Auf dem Gerät gespeichert. Der Push-Server wird automatisch erneut versucht.');
  if (_autoSyncRetries < AUTO_SYNC_RETRY_MS.length && !_autoSyncTimer) {
    _autoSyncTimer = setTimeout(flushAutoSync, AUTO_SYNC_RETRY_MS[_autoSyncRetries++]);
  }
}

function readFormValues() {
  const map = [
    ['notif-rule-wind', 'windAlert', 'checked'],
    ['notif-rule-frost', 'frostAlert', 'checked'],
    ['notif-rule-briefing', 'briefingAlert', 'checked'],
    ['notif-rule-severe', 'severeAlert', 'checked'],
    ['notif-rule-hail', 'hailAlert', 'checked'],
    ['notif-rule-nowcast-rain', 'nowcastRainAlert', 'checked']
  ];
  for (const [id, key, prop] of map) {
    const el = document.getElementById(id);
    if (el) currentConfig[key] = Boolean(el[prop]);
  }
  const elWindVal = document.getElementById('notif-rule-wind-val');
  if (elWindVal) currentConfig.windThreshold = parseInt(elWindVal.value, 10) || 60;
  const elBriefingTime = document.getElementById('notif-rule-briefing-time');
  if (elBriefingTime) currentConfig.briefingTime = elBriefingTime.value || '07:00';
  const elHailVal = document.getElementById('notif-rule-hail-val');
  if (elHailVal) currentConfig.hailThreshold = parseInt(elHailVal.value, 10) || 50;
}

function syncRuleCardDimming() {
  const pairs = [
    ['notif-rule-item-wind', currentConfig.windAlert],
    ['notif-rule-item-frost', currentConfig.frostAlert],
    ['notif-rule-item-briefing', currentConfig.briefingAlert],
    ['notif-rule-item-severe', currentConfig.severeAlert],
    ['notif-rule-item-hail', currentConfig.hailAlert],
    ['notif-rule-item-nowcast-rain', currentConfig.nowcastRainAlert]
  ];
  for (const [id, active] of pairs) {
    const card = document.getElementById(id);
    if (card) card.classList.toggle('is-disabled', !active);
  }
}

function populateNotificationFormFromState() {
  const setChecked = (id, val) => { const el = document.getElementById(id); if (el) el.checked = Boolean(val); };
  const setValue = (id, val) => { const el = document.getElementById(id); if (el) el.value = String(val); };

  setChecked('notif-master-toggle', currentConfig.enabled);
  setChecked('notif-rule-wind', currentConfig.windAlert);
  setValue('notif-rule-wind-val', currentConfig.windThreshold || 60);
  setChecked('notif-rule-frost', currentConfig.frostAlert);
  setChecked('notif-rule-briefing', currentConfig.briefingAlert);
  setValue('notif-rule-briefing-time', currentConfig.briefingTime || '07:00');
  setChecked('notif-rule-severe', currentConfig.severeAlert);
  setChecked('notif-rule-hail', currentConfig.hailAlert);
  setValue('notif-rule-hail-val', currentConfig.hailThreshold || 50);
  setChecked('notif-rule-nowcast-rain', currentConfig.nowcastRainAlert);
  setValue('notif-rule-pollen-val', currentConfig.pollenThreshold || 2);
  setValue('notif-relay-env-select', getRelayEnvKey());
  syncRuleCardDimming();
}

function updateLiveTimelineClock() {
  const badge = document.getElementById('notif-live-clock-badge');
  const tzLabel = document.getElementById('notif-live-tz-label');
  const indicator = document.getElementById('notif-timeline-indicator');
  const tz = getLocalTimezone();
  if (tzLabel) tzLabel.textContent = `Zeitzone: ${tz}`;

  const now = new Date();
  const h = now.getHours();
  const m = now.getMinutes();
  const pct = ((h + m / 60) / 24) * 100;
  if (indicator) indicator.style.left = `${pct.toFixed(1)}%`;
  if (badge) {
    const isQuiet = h >= 22 || h < 6;
    badge.textContent = isQuiet ? `🌙 Jetzt (${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}): Nachtruhe` : `📍 Jetzt (${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}): Aktiv`;
  }
}

function renderBackendBanner() {
  const banner = document.getElementById('notif-backend-status-banner');
  if (!banner) return;

  if (isNativeIosApp()) {
    banner.style.display = 'block';
    banner.className = 'notif-backend-banner is-info';
    banner.innerHTML = 'Die App prüft Warnungen, wenn sie geöffnet ist und das Wetter lädt. Bei geschlossener App kommen nur die tägliche Erinnerung und der Pollen-Alarm. Für amtliche Warnungen nutze bitte eine amtliche Warn-App.';
    return;
  }

  if (!currentConfig.enabled) {
    banner.style.display = 'none';
    return;
  }

  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
    banner.style.display = 'block';
    banner.className = 'notif-backend-banner is-warning';
    banner.innerHTML = '<strong>🔴 Mitteilungs-Berechtigung blockiert</strong><br>Bitte erlaube Benachrichtigungen für Best Weather in den iOS- bzw. Browser-Einstellungen.';
    return;
  }

  if (relayMeta.connected && isPushRelayEnabled()) {
    const envLabel = relayMeta.env === 'production' ? 'Production' : 'Staging';
    const tsLabel = relayMeta.lastSyncAt
      ? new Date(relayMeta.lastSyncAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
      : '';
    banner.style.display = 'block';
    banner.className = 'notif-backend-banner is-connected';
    banner.innerHTML = `<strong>🟢 Push-Relay verbunden (${escapeHtml(envLabel)})</strong>${tsLabel ? ` · Letzter Sync: ${escapeHtml(tsLabel)} Uhr` : ''}<br>Prüfung alle 10 Min. mit verschlüsseltem RFC-8291-Push &amp; ~1,1 km Rundung.`;
    return;
  }

  banner.style.display = 'block';
  banner.className = 'notif-backend-banner is-warning';
  banner.innerHTML = `<strong>🟡 Nur lokal aktiv · Relay nicht verbunden</strong><br>${escapeHtml(relayMeta.lastError || 'Tippe auf „Jetzt verbinden“, um Alarme & Morgenbericht auf dem Sperrbildschirm zu empfangen.')}<div style="margin-top:8px;"><button type="button" class="action-btn action-btn-primary" id="notif-banner-connect-btn">🔄 Jetzt mit Relay verbinden</button></div>`;
  const btn = document.getElementById('notif-banner-connect-btn');
  if (btn) {
    btn.addEventListener('click', () => {
      syncToPushRelay({ forceSubscribe: true }).catch((err) => setSyncStatus(`Fehler: ${err.message}`));
    });
  }
}

function applyNativeNotificationUi() {
  if (!isNativeIosApp()) return;
  document.querySelectorAll('#settings-sec-notifications [data-web-push-only]').forEach((el) => { el.hidden = true; });
  const setText = (selector, text) => {
    const el = document.querySelector(`#settings-sec-notifications ${selector}`);
    if (el) el.textContent = text;
  };
  setText('.settings-notif-title', 'MITTEILUNGEN');
  setText('.notif-master-title', 'Mitteilungen erlauben');
  setText('#notif-rule-item-briefing .notif-rule-title', 'Tägliche Erinnerung');
  setText('#notif-rule-item-briefing .notif-rule-desc', 'Erinnert dich zur gewählten Zeit an die aktuelle Vorhersage.');
  setText('#notif-rule-item-nowcast-rain .notif-rule-title', 'Regen in Kürze');
  setText('#notif-section-location .notif-card-title', 'Ort für Mitteilungen');
  setText('#notif-legend-active', '06:00–22:00 Uhr: Alle Warnungen');
}

function renderPollenAlarm({ askConsent = null } = {}) {
  const row = document.getElementById('notif-rule-item-pollen');
  if (!row) return;
  const active = isPollenAlarmActive();
  row.hidden = state.pollenEnabled === false;
  const toggle = /** @type {HTMLInputElement} */ (document.getElementById('notif-rule-pollen'));
  toggle.checked = active;
  // Ohne Angabe bleibt eine offene Einwilligungsfrage stehen, etwa wenn nebenbei ein Abgleich fertig wird
  const consentBox = document.getElementById('pollen-alarm-consent');
  consentBox.hidden = active || !(askConsent ?? !consentBox.hidden);

  const statusEl = document.getElementById('pollen-alarm-status');
  const enableBtn = document.getElementById('pollen-alarm-enable-push-btn');
  const testBtn = document.getElementById('pollen-alarm-test-btn');
  const native = isNativeIosApp();
  const connected = native || (relayMeta.connected && isPushRelayEnabled());
  const supported = native || relayMeta.features?.includes('pollen');

  let text = '';
  if (active) {
    const names = POLLEN_SPECIES.filter((s) => normalizePollenProfile(state.pollenProfile).allergens.includes(s.key)).map((s) => s.name).join(', ');
    if (!currentConfig.enabled) text = 'Mitteilungen sind noch aus. Ohne sie kann kein Alarm kommen.';
    else if (!connected) text = 'Gespeichert. Der Push-Server ist gerade nicht verbunden, die App versucht es weiter.';
    else if (!supported) text = 'Gespeichert. Der Push-Server kann den Pollen-Alarm noch nicht senden.';
    else if (native) text = describeNativePollenPlan(names);
    else text = `Aktiv für ${names}. Höchstens eine Meldung am Tag, eine weitere nur bei höherer Stufe.`;
  }
  statusEl.textContent = text;
  statusEl.hidden = !text;
  enableBtn.hidden = !active || currentConfig.enabled;
  testBtn.hidden = !active || !currentConfig.enabled || !connected || !supported;
}

function setPollenStatus(text) {
  const el = document.getElementById('pollen-alarm-status');
  if (!el) return;
  el.textContent = text;
  el.hidden = !text;
}

/** Nach Änderungen am Allergieprofil: Der Alarm muss immer die aktuellen Allergene kennen. */
export function onPollenProfileChanged() {
  if (currentConfig.pollenAlert) commitNotificationChange();
  renderPollenAlarm();
}

async function testPollenAlarm() {
  if (isNativeIosApp()) {
    const target = getEffectivePushLocation();
    const { title, body } = describePollenOutlook(await loadPollenOutlook(target), target.name || 'Dein Standort');
    await sendNativeLocalNotification({ id: `bw-pollen-test-${Date.now()}`, title, body, tab: 'tab-overview' });
    return;
  }
  // Erst die letzte Änderung übertragen, sonst prüft der Server noch das alte Profil
  await flushAutoSync();
  if (relayMeta.pendingSync) throw new Error('Der Push-Server ist gerade nicht erreichbar.');
  await triggerRelayTestPush('pollen');
}

function initPollenAlarm() {
  const toggle = /** @type {HTMLInputElement} */ (document.getElementById('notif-rule-pollen'));
  if (!toggle) return;
  const activate = () => {
    currentConfig.pollenAlert = true;
    commitNotificationChange();
    renderPollenAlarm();
  };
  toggle.addEventListener('change', () => {
    if (toggle.checked && !isNativeIosApp()) {
      renderPollenAlarm({ askConsent: true });
      document.getElementById('pollen-consent-accept-btn')?.focus({ preventScroll: true });
      return;
    }
    if (toggle.checked) return void activate();
    // Ausschalten ist zugleich der Widerruf: Die nächste Übertragung löscht die Allergene vom Server
    currentConfig.pollenAlert = false;
    currentConfig.pollenConsentAt = null;
    commitNotificationChange();
    renderPollenAlarm();
  });
  document.getElementById('pollen-consent-accept-btn')?.addEventListener('click', () => {
    currentConfig.pollenConsentAt = Date.now();
    activate();
    toggle.focus({ preventScroll: true });
  });
  document.getElementById('pollen-consent-cancel-btn')?.addEventListener('click', () => {
    renderPollenAlarm({ askConsent: false });
    toggle.focus({ preventScroll: true });
  });
  document.getElementById('notif-rule-pollen-val')?.addEventListener('change', (e) => {
    currentConfig.pollenThreshold = Number(/** @type {HTMLSelectElement} */ (e.target).value) || 2;
    commitNotificationChange();
  });
  document.getElementById('pollen-alarm-enable-push-btn')?.addEventListener('click', async () => {
    try {
      await enablePushNotifications();
      populateNotificationFormFromState();
      renderPollenAlarm();
    } catch (err) {
      setPollenStatus(err.message);
    }
  });
  document.getElementById('pollen-alarm-test-btn')?.addEventListener('click', async () => {
    setPollenStatus('Sende Pollen-Test…');
    try {
      await testPollenAlarm();
      setPollenStatus('✓ Pollen-Test gesendet');
    } catch (err) {
      setPollenStatus(`Pollen-Test fehlgeschlagen: ${err.message}`);
    }
  });
}

function updateLocationUI() {
  const gpsBtn = document.getElementById('notif-loc-mode-gps');
  const fixedBtn = document.getElementById('notif-loc-mode-fixed');
  const fixCurrentBtn = document.getElementById('notif-use-current-as-fixed-btn');
  const locNameEl = document.getElementById('notif-push-loc-name');
  const locMetaEl = document.getElementById('notif-push-loc-meta');
  const shortcutUrlEl = document.getElementById('notif-shortcut-url');

  const isFixed = currentConfig.locationMode === 'fixed';
  if (gpsBtn) { gpsBtn.classList.toggle('is-selected', !isFixed); gpsBtn.setAttribute('aria-checked', String(!isFixed)); }
  if (fixedBtn) { fixedBtn.classList.toggle('is-selected', isFixed); fixedBtn.setAttribute('aria-checked', String(isFixed)); }
  if (fixCurrentBtn) fixCurrentBtn.style.display = isFixed ? 'inline-flex' : 'none';
  if (shortcutUrlEl) shortcutUrlEl.textContent = `${getConfiguredRelayUrl()}/v1/devices/me/location`;

  const eff = getEffectivePushLocation();
  if (locNameEl) {
    locNameEl.textContent = eff.source === 'gps'
      ? `🛰️ ${eff.name} (GPS)`
      : eff.source === 'fixed'
        ? `📌 ${eff.name} (Fixiert)`
        : `📍 ${eff.name} (Standard)`;
  }
  if (locMetaEl) {
    locMetaEl.textContent = isFixed
      ? 'Mitteilungen gelten fest für diesen gespeicherten Ort.'
      : 'Gesuchte Orte ändern den Ort für Mitteilungen nicht.';
  }
}

function updateUIElements() {
  const enabled = Boolean(currentConfig.enabled);
  const pane = document.getElementById('notif-view-settings');
  if (pane) pane.classList.toggle('is-notif-disabled', !enabled);

  const headerBtn = document.getElementById('notif-settings-btn');
  if (headerBtn) headerBtn.style.display = enabled ? 'inline-flex' : 'none';

  const feedBtn = document.getElementById('settings-open-notif-feed-btn');
  if (feedBtn) feedBtn.style.display = enabled ? 'inline-flex' : 'none';

  const badge = document.getElementById('notif-status-badge-settings');
  if (badge) {
    if (!enabled) {
      badge.textContent = 'Inaktiv';
      badge.className = 'notif-status-badge badge-inactive';
    } else if (isNativeIosApp()) {
      badge.textContent = _nativePushPermState === 'granted' ? 'Aktiv' : 'Berechtigung fehlt';
      badge.className = `notif-status-badge ${_nativePushPermState === 'granted' ? 'badge-active' : 'badge-inactive'}`;
    } else if (relayMeta.connected && isPushRelayEnabled()) {
      badge.textContent = relayMeta.env === 'production' ? 'Aktiv · Live' : 'Aktiv · Staging';
      badge.className = 'notif-status-badge badge-active';
    } else {
      badge.textContent = 'Lokal aktiv';
      badge.className = 'notif-status-badge badge-active';
    }
  }

  const supportHint = document.getElementById('notif-support-hint');
  if (supportHint) {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator?.standalone === true;
    if (!isNativeIosApp() && isIOS && !isStandalone) {
      supportHint.style.display = 'block';
      supportHint.innerHTML = '💡 <strong>iPhone-Tipp:</strong> Für echte Sperrbildschirm-Pushs tippe in Safari auf <em>Teilen → Zum Home-Bildschirm</em> und aktiviere Push dort.';
    } else {
      supportHint.style.display = 'none';
    }
  }

  const uuidLabel = document.getElementById('notif-device-uuid-label');
  if (uuidLabel) {
    if (relayMeta.fingerprint) {
      uuidLabel.textContent = `${relayMeta.fingerprint}…`;
    } else if (isPushRelayEnabled()) {
      getDeviceSecretFingerprint(getOrCreateDeviceSecret()).then((fp) => {
        relayMeta.fingerprint = fp;
        uuidLabel.textContent = `${fp}…`;
      }).catch(() => {});
    } else {
      uuidLabel.textContent = 'nicht verbunden';
    }
  }

  updateLocationUI();
  renderPollenAlarm();
  renderBackendBanner();
  updateLiveTimelineClock();
  syncRuleCardDimming();
}

// =============================================================================
// NOTIFICATION FEED MODAL
// =============================================================================

async function updateHeaderUnreadBadge() {
  const count = await getUnreadNotificationCount().catch(() => 0);
  const badge = document.getElementById('notif-unread-badge');
  if (!badge) return;
  if (count > 0) {
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

export async function renderNotificationFeed(highlightId = null) {
  const listEl = document.getElementById('notif-feed-list');
  const emptyEl = document.getElementById('notif-feed-empty');
  if (!listEl) return;

  const notifications = await getNotifications();
  await updateHeaderUnreadBadge();

  if (notifications.length === 0) {
    listEl.innerHTML = '';
    listEl.style.display = 'none';
    if (emptyEl) emptyEl.style.display = 'block';
    return;
  }

  if (emptyEl) emptyEl.style.display = 'none';
  listEl.style.display = 'flex';
  listEl.innerHTML = notifications.map((notif) => {
    const meta = getNotifTypeMeta(notif.type, notif.tag);
    return `
      <article class="notif-feed-card ${notif.read ? '' : 'is-unread'} ${notif.id === highlightId ? 'is-highlighted' : ''}" data-notif-id="${escapeHtml(notif.id)}">
        <div class="notif-feed-card-header">
          <span class="notif-feed-badge ${escapeHtml(meta.className)}">
            <span aria-hidden="true">${escapeHtml(meta.icon)}</span> ${escapeHtml(meta.label)}
          </span>
          <time class="notif-feed-time">${escapeHtml(formatNotifRelativeTime(notif.timestamp))}</time>
        </div>
        <div class="notif-feed-title">${escapeHtml(notif.title)}</div>
        <div class="notif-feed-body">${escapeHtml(notif.body)}</div>
      </article>
    `;
  }).join('');

  listEl.querySelectorAll('.notif-feed-card').forEach((card) => {
    card.addEventListener('click', async () => {
      const id = card.getAttribute('data-notif-id');
      if (id) {
        await markNotificationAsRead(id);
        card.classList.remove('is-unread');
        await updateHeaderUnreadBadge();
      }
    });
  });
}

function forceCloseNotificationModal() {
  const modal = document.getElementById('notif-modal-overlay');
  if (modal) {
    modal.style.display = 'none';
    ModalManager.close(modal);
  }
}

export function closeNotificationModal() {
  forceCloseNotificationModal();
}

export function switchNotificationView(targetView = 'feed') {
  if (targetView === 'settings') {
    forceCloseNotificationModal();
    if (window.openSettingsSection) window.openSettingsSection('settings-sec-notifications');
    else if (window.switchTab) window.switchTab('tab-settings');
    return;
  }
  const viewFeed = document.getElementById('notif-view-feed');
  if (viewFeed) viewFeed.classList.remove('is-hidden');
  renderNotificationFeed(_activeHighlightNotifId);
}

export function openNotificationModal(targetView = 'feed') {
  loadNotificationState();
  const modal = document.getElementById('notif-modal-overlay');
  if (!modal) return;
  if (targetView === 'settings') {
    switchNotificationView('settings');
    return;
  }
  switchNotificationView('feed');
  modal.style.display = 'flex';
  ModalManager.open(modal, { onClose: () => forceCloseNotificationModal() });
}

// =============================================================================
// INITIALIZATION
// =============================================================================

async function copyTextFeedback(btn, text, origLabel) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = '✓ Kopiert';
    setTimeout(() => { btn.textContent = origLabel; }, 1600);
  } catch {
    btn.textContent = '⚠️ Kopieren fehlgeschlagen';
    setTimeout(() => { btn.textContent = origLabel; }, 1800);
  }
}

export function initNotifications() {
  initNativeLegalLinks();
  loadNotificationState();
  populateNotificationFormFromState();
  applyNativeNotificationUi();
  updateUIElements();
  setSyncStatus(SAVED_LABEL);

  if (!_clockTimer) {
    _clockTimer = setInterval(updateLiveTimelineClock, 60000);
  }

  if (isNativeIosApp()) {
    getNativePushPermissionState().then((perm) => {
      _nativePushPermState = perm || 'default';
      if (perm === 'denied' && currentConfig.enabled) {
        currentConfig.enabled = false;
        saveNotificationState();
      } else if (perm === 'granted' && currentConfig.enabled) {
        syncNativeLocalNotifications().catch(() => {});
      }
      updateUIElements();
    }).catch(() => {});
    const pendingTab = consumePendingNotificationTab();
    if (pendingTab) {
      if (window.switchTab && document.getElementById(pendingTab)) window.switchTab(pendingTab);
      openNotificationModal('feed');
    }
    dispatcher.on(ACTIONS.WEATHER_UPDATED, (payload) => {
      if (payload?.weatherData) {
        evaluateNativeLocalAlerts(payload.weatherData, payload.location || state.currentLocation).catch(() => {});
        syncNativeLocalNotifications().catch(() => {});
      }
    });
    // Eine Änderung kurz vor dem Schließen der App noch übernehmen
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && _autoSyncTimer) flushAutoSync();
    });
  } else {
    selfHealPushSubscription().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') selfHealPushSubscription().catch(() => {});
      else if (_autoSyncTimer) flushAutoSync();
    });
    window.addEventListener('online', () => selfHealPushSubscription().catch(() => {}));
  }

  // Feed modal & header controls
  document.getElementById('notif-settings-btn')?.addEventListener('click', () => openNotificationModal('feed'));
  document.getElementById('notif-modal-close')?.addEventListener('click', () => forceCloseNotificationModal());
  document.getElementById('notif-modal-close-action')?.addEventListener('click', () => forceCloseNotificationModal());
  document.getElementById('notif-tab-settings-btn')?.addEventListener('click', () => switchNotificationView('settings'));
  document.getElementById('notif-mark-all-read-btn')?.addEventListener('click', async () => {
    await markAllNotificationsAsRead();
    await renderNotificationFeed();
  });
  document.getElementById('notif-clear-all-btn')?.addEventListener('click', async () => {
    await clearAllNotifications();
    await renderNotificationFeed();
  });
  document.getElementById('notif-modal-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'notif-modal-overlay') forceCloseNotificationModal();
  });

  // Quick-scroll pills inside settings
  document.querySelectorAll('#settings-sec-notifications .notif-nav-pill[data-scroll-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.scrollTo);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  // Master toggle
  const masterToggle = document.getElementById('notif-master-toggle');
  masterToggle?.addEventListener('change', async (e) => {
    const wantsEnable = Boolean(e.target.checked);
    try {
      if (wantsEnable) await enablePushNotifications();
      else await disablePushNotifications();
    } catch (err) {
      e.target.checked = Boolean(currentConfig.enabled);
      setSyncStatus(`Fehler: ${err.message}`);
    }
  });

  // Rule inputs change tracking
  const ruleIds = [
    'notif-rule-wind', 'notif-rule-wind-val', 'notif-rule-frost',
    'notif-rule-briefing', 'notif-rule-briefing-time', 'notif-rule-severe',
    'notif-rule-hail', 'notif-rule-hail-val', 'notif-rule-nowcast-rain'
  ];
  for (const id of ruleIds) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('change', () => {
      readFormValues();
      syncRuleCardDimming();
      commitNotificationChange();
    });
  }

  initPollenAlarm();

  // Location mode toggle
  document.getElementById('notif-loc-mode-gps')?.addEventListener('click', () => {
    currentConfig.locationMode = 'gps';
    updateLocationUI();
    commitNotificationChange();
  });
  document.getElementById('notif-loc-mode-fixed')?.addEventListener('click', () => {
    currentConfig.locationMode = 'fixed';
    if (!currentConfig.fixedLocation && state.currentLocation) {
      currentConfig.fixedLocation = { ...state.currentLocation, updatedAt: Date.now() };
    }
    updateLocationUI();
    commitNotificationChange();
  });
  document.getElementById('notif-use-current-as-fixed-btn')?.addEventListener('click', () => {
    if (state.currentLocation) {
      currentConfig.fixedLocation = { ...state.currentLocation, updatedAt: Date.now() };
      updateLocationUI();
      commitNotificationChange();
    }
  });
  document.getElementById('notif-refresh-gps-sync-btn')?.addEventListener('click', async () => {
    window.dispatchEvent(new CustomEvent('bestweather:request-gps'));
    updateLocationUI();
    if (currentConfig.enabled && !isNativeIosApp()) {
      await selfHealPushSubscription().catch(() => {});
    }
    setSyncStatus('Standort aktualisiert');
  });
  window.addEventListener('bestweather:gps-updated', () => {
    updateLocationUI();
    if (currentConfig.enabled && currentConfig.locationMode === 'gps' && !isNativeIosApp()) {
      selfHealPushSubscription().catch(() => {});
    }
  });

  // Shortcut copy buttons
  document.getElementById('notif-copy-shortcut-url-btn')?.addEventListener('click', (e) => {
    copyTextFeedback(e.currentTarget, `${getConfiguredRelayUrl()}/v1/devices/me/location`, '📋 Kopieren');
  });
  document.getElementById('notif-copy-shortcut-body-btn')?.addEventListener('click', (e) => {
    copyTextFeedback(e.currentTarget, '{"lat":LAT,"lon":LON}', '📋 Kopieren');
  });
  document.getElementById('notif-copy-shortcut-auth-btn')?.addEventListener('click', (e) => {
    const secret = getOrCreateDeviceSecret();
    copyTextFeedback(e.currentTarget, `Authorization: Bearer ${secret}`, '🔑 Kopieren');
  });

  // Actions
  document.getElementById('notif-local-test-btn')?.addEventListener('click', async () => {
    try {
      await sendLocalTestPush();
      setSyncStatus('✓ Banner-Test ausgelöst');
    } catch (err) {
      setSyncStatus(`Banner-Test: ${err.message}`);
    }
  });
  document.getElementById('notif-test-btn')?.addEventListener('click', async () => {
    setSyncStatus('Sende Test-Push über Push-Relay…');
    try {
      await triggerRelayTestPush('test');
      setSyncStatus('✓ Test-Push gesendet!');
    } catch (err) {
      setSyncStatus(`Test-Push Fehler: ${err.message}`);
    }
  });
  document.getElementById('notif-test-briefing-btn')?.addEventListener('click', async () => {
    setSyncStatus('Erstelle & sende Morgenbericht…');
    try {
      await triggerRelayTestPush('briefing');
      setSyncStatus('✓ Morgenbericht-Push gesendet!');
    } catch (err) {
      setSyncStatus(`Morgenbericht Fehler: ${err.message}`);
    }
  });

  // Relay environment selector & maintenance buttons
  document.getElementById('notif-relay-env-select')?.addEventListener('change', (e) => {
    const targetUrl = e.target.value === 'production' ? PRODUCTION_PUSH_RELAY_URL : STAGING_PUSH_RELAY_URL;
    setConfiguredRelayUrl(targetUrl);
    relayMeta.env = e.target.value;
    relayMeta.connected = false;
    relayMeta.lastSyncStatus = 'Umgebung gewechselt';
    updateUIElements();
    commitNotificationChange();
  });
  document.getElementById('notif-relay-reconnect-btn')?.addEventListener('click', () => {
    syncToPushRelay({ forceSubscribe: true }).catch((err) => setSyncStatus(`Fehler: ${err.message}`));
  });
  document.getElementById('notif-relay-delete-btn')?.addEventListener('click', async () => {
    try {
      await deleteDeviceFromPushRelay();
      setSyncStatus('✓ Registrierung auf Server gelöscht');
    } catch (err) {
      setSyncStatus(`Löschen fehlgeschlagen: ${err.message}`);
    }
  });

  // Deep-link ?openNotif=1 (Cold launch from iOS notification tap)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('openNotif')) {
      _activeHighlightNotifId = urlParams.get('notifId') || null;
      urlParams.delete('openNotif');
      urlParams.delete('notifId');
      const newQuery = urlParams.toString();
      window.history.replaceState({}, '', window.location.pathname + (newQuery ? `?${newQuery}` : '') + window.location.hash);
      openNotificationModal('feed');
    }
  } catch {}

  // Warm launch from iOS / PWA notification tap (Service Worker postMessage)
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.addEventListener) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event?.data;
      if (!msg || msg.type !== 'NOTIFICATION_OPENED') return;
      _activeHighlightNotifId = msg.notifId || null;
      if (msg.tab && typeof window.switchTab === 'function' && document.getElementById(msg.tab)) {
        window.switchTab(msg.tab);
      }
      openNotificationModal('feed');
      renderNotificationFeed().catch(() => {});
    });
  }

  window.addEventListener('best-weather:notif-updated', () => {
    renderNotificationFeed().catch(() => {});
  });
  updateHeaderUnreadBadge().catch(() => {});
}

// Public window bindings (for tests & cross-module calls)
window.openNotificationModal = openNotificationModal;
window.closeNotificationModal = closeNotificationModal;
window.switchNotificationView = switchNotificationView;
window.renderNotificationFeed = renderNotificationFeed;
window.getActiveBackendMode = getActiveBackendMode;
window.getEffectivePushLocation = getEffectivePushLocation;
window.enablePushNotifications = enablePushNotifications;
window.disablePushNotifications = disablePushNotifications;
window.sendLocalTestPush = sendLocalTestPush;
window.syncToPushRelay = syncToPushRelay;
window.triggerRelayTestPush = triggerRelayTestPush;
window.deleteDeviceFromPushRelay = deleteDeviceFromPushRelay;
window.selfHealPushSubscription = selfHealPushSubscription;
