/**
 * BEST WEATHER — All-in-GitLab Push Notifications & OAuth 2.0 PKCE Engine
 * Enterprise Web Push Engine for iOS 16.4+ (APNs Lock Screen) & macOS Notification Center.
 *
 * Privacy-First Multi-Device Architecture:
 * - Each Apple device is identified EXCLUSIVELY by a locally generated anonymous RFC 4122 UUID v4
 *   stored in its own conflict-free GitLab CI variable: WEATHER_PUSH_DEV_<UUID_HEX>
 * - Zero device metadata (no User-Agent, no model, no OS, no hardware fingerprinting)
 * - GitLab OAuth 2.0 + PKCE (RFC 7636) for 1-Tap Face ID / Touch ID sign-in with automatic token refresh
 * - Automatic GitLab Pipeline Schedule provisioning & 15-second E2E Server->APNs test push
 */

import { AlpineStorage } from '../storage.js';
import { state } from '../core/state.js';
import { escapeHtml, validateHttpsUrl } from '../core/domUtils.js';
import { ModalManager } from '../core/modalManager.js';
import {
  isNativeIosApp,
  initNativeLegalLinks,
  getNativePushPermissionState,
  requestNativePushPermission,
  sendNativeLocalNotification,
  scheduleNativeDailyBriefing,
  cancelNativeLocalNotifications,
  consumePendingNotificationTab
} from '../core/nativeBridge.js';

let _nativePushPermState = 'default';
import { dispatcher, ACTIONS } from '../core/dispatcher.js';
import { recommendStormBoostCron } from '../core/nowcastEngine.js';
import { haversineDistanceKm, refreshGpsForPushSilently } from './search.js';
import {
  saveNotification,
  getNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  clearAllNotifications,
  getUnreadNotificationCount,
  formatNotifRelativeTime,
  getNotifTypeMeta
} from './notification-store.js';

export const DEFAULT_VAPID_PUBLIC_KEY = 'BFXeGAET8G6YxsiL0HvXELcaDIoZyeIgPYokZuqpueq3NFJs8xG7KsyvViif44MAxMkBI_OQ93OXewHGRhMSOmI';

// Öffentliche GitLab OAuth 2.0 PKCE Defaults (kein Secret — 100% sicher im Client-Code!)
export const DEFAULT_GITLAB_OAUTH = {
  host: 'https://gitlab.com',
  clientId: 'a38b251893806b338ec673aa00b56edb09057e77e0ff6b4394c82aa4e842922c',
  projectId: '89124873'
};

const STORAGE_KEYS = {
  CONFIG: 'bw_push_config',
  GITLAB: 'bw_gitlab_config',
  OAUTH: 'bw_gitlab_oauth',
  OAUTH_PKCE: 'bw_gitlab_oauth_pkce',
  SUBSCRIPTION: 'bw_push_subscription',
  DEVICE_UUID: 'bw_push_device_uuid'
};

export const DEVICE_VAR_PREFIX = 'WEATHER_PUSH_DEV_';
export const LOCATION_VAR_PREFIX = 'WEATHER_PUSH_LOC_';
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PUSH_LOCATION_MOVE_KM = 2.0;

export const SCHEDULE_PRESETS = {
  eco: {
    key: 'eco',
    name: 'Eco (05:00–22:00 Uhr, 100% Free-Tier Safe)',
    cron: '0 5,7,8,10,12,14,16,17,18,19,20,21 * * *',
    runsPerDay: 12,
    monthlyMinutes: 120,
    description: '12 Läufe/Tag verteilt auf 05:00 bis 21:00 Uhr. 22:00–05:00 Uhr Pause (~120 Compute-Min./Monat).'
  },
  hourly: {
    key: 'hourly',
    name: 'Stündlich (05:00–22:00 Uhr)',
    cron: '0 5-21 * * *',
    runsPerDay: 17,
    monthlyMinutes: 170,
    description: '17 Läufe/Tag stündlich von 05:00 bis 21:00 Uhr. 22:00–05:00 Uhr Pause (~170 Compute-Min./Monat, 100% Free-Tier Safe).'
  },
  highfreq: {
    key: 'highfreq',
    name: 'Alle 20 Min tagsüber (05:00–22:00 Uhr)',
    cron: '*/20 5-21 * * *',
    runsPerDay: 51,
    monthlyMinutes: 510,
    description: '51 Läufe/Tag von 05:00 bis 21:40 Uhr. Ideal für eigenen Runner.'
  }
};

const DEFAULT_CONFIG = {
  enabled: false,
  windAlert: true,
  windThreshold: 60, // km/h
  frostAlert: true,
  frostThreshold: 0, // °C
  briefingAlert: true,
  briefingTime: '07:00',
  severeAlert: true,
  nowcastRainAlert: true,
  hailAlert: true,
  hailThreshold: 50,
  stormBoostAlert: false,
  pollenAlert: false,
  pollenThreshold: 2,
  quietHoursStart: 22,
  quietHoursEnd: 6,
  bypassQuietHoursOnSevere: true,
  locationMode: 'gps',
  fixedLocation: null,
  lastSyncedGps: null,
  lastSyncAt: 0
};

const DEFAULT_GITLAB = {
  host: DEFAULT_GITLAB_OAUTH.host,
  clientId: DEFAULT_GITLAB_OAUTH.clientId,
  projectId: DEFAULT_GITLAB_OAUTH.projectId,
  token: '', // Optionaler Fallback Personal Access Token (glpat-...)
  schedulePreset: 'eco',
  lastSyncStatus: 'Nicht mit GitLab verbunden',
  lastSyncAt: 0
};

let currentConfig = { ...DEFAULT_CONFIG };
let currentGitLab = { ...DEFAULT_GITLAB };
let currentOAuth = null; // { accessToken, refreshToken, expiresAt, tokenType, scope, connectedAt }
let currentSubscription = null;
let savedFormSnapshot = null;

// =============================================================================
// CRYPTO & ANONYMOUS UUID v4 IDENTITY (ZERO DEVICE METADATA)
// =============================================================================

function base64UrlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return window.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Erzeugt eine rein zufällige kryptographische UUID v4 (RFC 4122).
 * Verwendet KEINERLEI Geräteinformationen (kein User-Agent, kein Modell, kein OS, kein Fingerprinting).
 */
export function generateAnonymousUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Lädt oder erzeugt einmalig die stabile, rein anonyme Geräte-UUID für dieses Gerät.
 */
export function getOrCreateDeviceUuid() {
  const existing = AlpineStorage.safeGetItem(STORAGE_KEYS.DEVICE_UUID, null);
  if (typeof existing === 'string' && UUID_V4_REGEX.test(existing.trim())) {
    return existing.trim().toLowerCase();
  }
  const freshUuid = generateAnonymousUuid();
  AlpineStorage.safeSetItem(STORAGE_KEYS.DEVICE_UUID, freshUuid);
  return freshUuid;
}

function deriveUuidVariableKey(prefix, deviceUuid = getOrCreateDeviceUuid()) {
  const cleanHex = String(deviceUuid || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (cleanHex.length !== 32) {
    const fallbackHex = getOrCreateDeviceUuid().replace(/-/g, '').toUpperCase();
    return `${prefix}${fallbackHex}`;
  }
  return `${prefix}${cleanHex}`;
}

/**
 * Leitet den konfliktfreien GitLab CI-Variablennamen ausschließlich aus der anonymen UUID ab.
 * Format: WEATHER_PUSH_DEV_<32 HEX CHARS> (strictly ^[A-Z0-9_]+$, 0 Gerätedaten).
 */
export function getDeviceVariableKey(deviceUuid = getOrCreateDeviceUuid()) {
  return deriveUuidVariableKey(DEVICE_VAR_PREFIX, deviceUuid);
}

/**
 * Begleitende Standort-Variable für iPhone-Kurzbefehle (überschreibt nur Lat/Lon, nie Regeln/Subscription).
 */
export function getDeviceLocationVariableKey(deviceUuid = getOrCreateDeviceUuid()) {
  return deriveUuidVariableKey(LOCATION_VAR_PREFIX, deviceUuid);
}

/**
 * Liefert den maßgeblichen Push-Standort abhängig vom gewählten Modus ('gps' vs 'fixed').
 * Im GPS-Modus wird ein manuell gesuchter Urlaubs-/Bergort NIEMALS als Push-Ziel missbraucht,
 * sobald ein echter GPS-Fix vorliegt.
 */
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

  // GPS-Modus: Bevorzuge frischesten echten GPS-Fix (aus currentLocation wenn isGps, sonst best_weather_last_gps)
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

  // Erst-Fallback solange der Nutzer noch nie GPS erlaubt hat
  return {
    name: curLoc?.name || 'Kempten (Allgäu)',
    lat: Number(curLoc?.lat) || 47.7267,
    lon: Number(curLoc?.lon) || 10.3168,
    elevation: Number(curLoc?.elevation) || 674,
    source: 'fallback',
    updatedAt: Date.now()
  };
}

export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// =============================================================================
// GITLAB OAUTH 2.0 + PKCE (RFC 7636 — 1-TAP FACE ID / TOUCH ID LOGIN)
// =============================================================================

export function getOAuthRedirectUri() {
  let path = window.location.pathname || '/';
  path = path.replace(/\/index\.html$/i, '/');
  if (!path.endsWith('/')) {
    path = path + '/';
  }
  return `${window.location.origin}${path}`;
}

export function generatePkceVerifier() {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function computePkceChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

export function generateOAuthState() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/**
 * Ermittelt die effektive GitLab-Projekt-ID oder den Projektpfad.
 * Priorität:
 * 1. Vom Nutzer explizit im Formular/State eingetragen (currentGitLab.projectId)
 * 2. DEFAULT_GITLAB_OAUTH.projectId (z. B. durch scripts/setup_gitlab.py vorkonfiguriert)
 * 3. Vollautomatische Auto-Discovery auf GitLab Pages (https://<user>.gitlab.io/<repo>/)
 */
export function getEffectiveProjectId() {
  const explicit = (currentGitLab.projectId || DEFAULT_GITLAB_OAUTH.projectId || '').trim();
  if (explicit) return explicit;

  if (typeof window !== 'undefined' && window.location) {
    const hostname = (window.location.hostname || '').toLowerCase();
    if (hostname.endsWith('.gitlab.io')) {
      const namespace = hostname.replace(/\.gitlab\.io$/, '');
      const pathParts = (window.location.pathname || '').replace(/^\/+|\/+$/g, '').split('/');
      const repo = pathParts[0];
      if (namespace && repo) {
        return `${namespace}/${repo}`;
      }
    }
  }
  return '';
}

/**
 * Ermittelt den aktuellen GitLab-Authentifizierungsmodus:
 * 'oauth' (OAuth 2.0 PKCE), 'pat' (Fallback Access Token) oder 'disconnected'
 */
export function getGitLabAuthMode() {
  const projectId = getEffectiveProjectId();
  if (!projectId) return 'disconnected';
  if (currentOAuth && currentOAuth.accessToken) return 'oauth';
  if ((currentGitLab.token || '').trim()) return 'pat';
  return 'disconnected';
}

export function getActiveBackendMode() {
  const authMode = getGitLabAuthMode();
  return authMode === 'disconnected' ? 'local-only' : `gitlab-${authMode}`;
}

function normalizeValidatedGitLabHost(rawHost) {
  const valid = validateHttpsUrl(rawHost || 'https://gitlab.com');
  if (!valid) {
    throw new Error('Ungültige GitLab-Host-URL. Es sind ausschließlich https://-URLs erlaubt.');
  }
  return valid.origin;
}

let _refreshTokenPromise = null;

/**
 * Startet den offiziellen GitLab OAuth 2.0 + PKCE Flow (1-Tipp Anmeldung via Face ID / Touch ID)
 */
export async function startGitLabOAuthLogin() {
  readFormValues();
  const host = normalizeValidatedGitLabHost(currentGitLab.host);
  if (currentOAuth.origin && currentOAuth.origin !== host) {
    disconnectGitLabOAuth();
    throw new Error('GitLab Host wurde geändert. Bitte aus Sicherheitsgründen erneut verbinden.');
  }
  const clientId = (currentGitLab.clientId || DEFAULT_GITLAB_OAUTH.clientId || '').trim();
  const projectId = getEffectiveProjectId();

  if (!projectId) {
    throw new Error('Bitte trage zuerst deine GitLab Projekt-ID oder deinen Projektpfad ein (z. B. benutzer/wetter_app).');
  }
  if (!clientId) {
    throw new Error('Bitte trage zuerst deine öffentliche GitLab OAuth Application ID (Client ID) ein.');
  }

  saveNotificationState();

  const verifier = generatePkceVerifier();
  const challenge = await computePkceChallenge(verifier);
  const oauthState = generateOAuthState();
  const redirectUri = getOAuthRedirectUri();

  AlpineStorage.safeSetItem(STORAGE_KEYS.OAUTH_PKCE, {
    verifier,
    state: oauthState,
    redirectUri,
    host,
    clientId,
    projectId,
    createdAt: Date.now()
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'api',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: oauthState
  });

  window.location.assign(`${host}/oauth/authorize?${params.toString()}`);
}

/**
 * Verarbeitet automatisch den GitLab OAuth 2.0 + PKCE Redirect Callback beim App-Start
 */
export async function handleGitLabOAuthCallback() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const returnedState = params.get('state');
  const oauthError = params.get('error');

  if (!code && !oauthError) return { handled: false };

  const cleanUrl = getOAuthRedirectUri();
  const cleanupUrl = () => {
    try {
      window.history.replaceState({}, document.title, cleanUrl);
    } catch {}
  };

  if (oauthError) {
    AlpineStorage.safeRemoveItem(STORAGE_KEYS.OAUTH_PKCE);
    cleanupUrl();
    const desc = params.get('error_description') || oauthError;
    console.warn('GitLab OAuth abgebrochen/Fehler:', desc);
    return { handled: true, error: desc };
  }

  const pkce = AlpineStorage.safeGetItem(STORAGE_KEYS.OAUTH_PKCE, null);
  AlpineStorage.safeRemoveItem(STORAGE_KEYS.OAUTH_PKCE);
  cleanupUrl();

  if (!pkce || !pkce.verifier || !pkce.state || pkce.state !== returnedState) {
    console.error('GitLab OAuth PKCE State-Prüfung fehlgeschlagen (CSRF-Schutz).');
    return { handled: true, error: 'Ungültiger OAuth-Sicherheitsstatus. Bitte erneut anmelden.' };
  }

  if (Date.now() - (pkce.createdAt || 0) > 15 * 60 * 1000) {
    return { handled: true, error: 'OAuth-Anmeldung abgelaufen (>15 Min.). Bitte erneut anmelden.' };
  }

  const validHost = normalizeValidatedGitLabHost(pkce.host);
  const tokenUrl = `${validHost}/oauth/token`;
  const body = new URLSearchParams({
    client_id: pkce.clientId,
    code,
    grant_type: 'authorization_code',
    redirect_uri: pkce.redirectUri,
    code_verifier: pkce.verifier
  });

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`GitLab OAuth Token-Austausch fehlgeschlagen (${res.status}): ${errTxt || res.statusText}`);
  }

  const tokenData = await res.json();
  if (!tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token.trim()) {
    throw new Error('GitLab OAuth Antwort enthielt kein gültiges Access Token.');
  }
  const boundOrigin = normalizeValidatedGitLabHost(pkce.host);
  currentOAuth = {
    accessToken: tokenData.access_token.trim(),
    refreshToken: (typeof tokenData.refresh_token === 'string' && tokenData.refresh_token.trim()) ? tokenData.refresh_token.trim() : null,
    expiresAt: Date.now() + ((Number(tokenData.expires_in) || 7200) * 1000),
    tokenType: tokenData.token_type || 'Bearer',
    scope: tokenData.scope || 'api',
    origin: boundOrigin,
    connectedAt: Date.now()
  };

  currentGitLab.host = pkce.host;
  currentGitLab.clientId = pkce.clientId;
  currentGitLab.projectId = pkce.projectId;
  currentGitLab.lastSyncStatus = 'Mit GitLab verbunden (OAuth PKCE)';
  currentGitLab.lastSyncAt = Date.now();
  saveNotificationState();
  updateUIElements();

  // Vollautomatischer Erst-Sync + Schedule-Einrichtung direkt nach OAuth Login!
  try {
    await syncAndProvisionGitLab();
  } catch (err) {
    console.warn('Auto-Sync nach OAuth Info:', err.message);
  }

  return { handled: true, ok: true };
}

/**
 * Erneuert ein ablaufendes GitLab OAuth Access Token lautlos über das Refresh Token (Mutex-gesichert)
 */
export async function refreshGitLabOAuthToken() {
  if (_refreshTokenPromise) return _refreshTokenPromise;
  if (!currentOAuth || !currentOAuth.refreshToken) {
    throw new Error('GitLab-Sitzung abgelaufen. Bitte kurz erneut mit GitLab verbinden.');
  }

  const host = normalizeValidatedGitLabHost(currentGitLab.host);
  if (currentOAuth.origin && currentOAuth.origin !== host) {
    disconnectGitLabOAuth();
    throw new Error('GitLab Host wurde geändert. Bitte aus Sicherheitsgründen erneut verbinden.');
  }
  const clientId = (currentGitLab.clientId || DEFAULT_GITLAB_OAUTH.clientId || '').trim();
  if (!clientId) {
    throw new Error('GitLab OAuth Client ID fehlt für Token-Erneuerung.');
  }

  _refreshTokenPromise = (async () => {
    const body = new URLSearchParams({
      client_id: clientId,
      refresh_token: currentOAuth.refreshToken,
      grant_type: 'refresh_token',
      redirect_uri: getOAuthRedirectUri()
    });

    const res = await fetch(`${host}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });

    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        disconnectGitLabOAuth();
        throw new Error(`GitLab OAuth Refresh abgelehnt (${res.status}). Bitte erneut verbinden.`);
      }
      throw new Error(`GitLab OAuth Refresh temporär fehlgeschlagen (${res.status}).`);
    }

    const tokenData = await res.json();
    currentOAuth = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || currentOAuth.refreshToken,
      expiresAt: Date.now() + ((Number(tokenData.expires_in) || 7200) * 1000),
      tokenType: tokenData.token_type || 'Bearer',
      scope: tokenData.scope || currentOAuth.scope || 'api',
      connectedAt: currentOAuth.connectedAt || Date.now()
    };
    saveNotificationState();
    return currentOAuth;
  })();

  try {
    return await _refreshTokenPromise;
  } finally {
    _refreshTokenPromise = null;
  }
}

/**
 * Trennt die GitLab OAuth-Verbindung lokal auf diesem Gerät
 */
export function disconnectGitLabOAuth() {
  currentOAuth = null;
  AlpineStorage.safeRemoveItem(STORAGE_KEYS.OAUTH);
  currentGitLab.lastSyncStatus = 'GitLab-Verbindung getrennt';
  currentGitLab.lastSyncAt = 0;
  saveNotificationState();
  updateUIElements();
}

/**
 * Zentraler GitLab REST API Client mit automatischem OAuth PKCE Refresh & PAT-Fallback
 */
async function gitlabApiFetch(apiPath, options = {}, allowRetry = true) {
  const host = normalizeValidatedGitLabHost(currentGitLab.host);
  if (currentOAuth.origin && currentOAuth.origin !== host) {
    disconnectGitLabOAuth();
    throw new Error('GitLab Host wurde geändert. Bitte aus Sicherheitsgründen erneut verbinden.');
  }
  const authMode = getGitLabAuthMode();

  if (authMode === 'disconnected') {
    throw new Error('Nicht mit GitLab verbunden. Bitte zuerst per „Mit GitLab verbinden“ anmelden.');
  }

  const headers = { ...(options.headers || {}) };

  if (authMode === 'oauth') {
    if (currentOAuth.origin && currentOAuth.origin !== host) {
      disconnectGitLabOAuth();
      throw new Error('GitLab Host stimmt nicht mit der OAuth-Verbindung überein. Bitte erneut anmelden.');
    }
    // Proaktiver Auto-Refresh 2 Minuten vor Ablauf
    if (currentOAuth.expiresAt && Date.now() >= (currentOAuth.expiresAt - 120_000) && currentOAuth.refreshToken) {
      await refreshGitLabOAuthToken();
    }
    headers['Authorization'] = `Bearer ${currentOAuth.accessToken}`;
  } else {
    headers['PRIVATE-TOKEN'] = (currentGitLab.token || '').trim();
  }

  const response = await fetch(`${host}/api/v4${apiPath}`, {
    ...options,
    headers
  });

  // Bei abgelaufenem OAuth Token einmalig automatisch refreshen & wiederholen
  if (response.status === 401 && authMode === 'oauth' && allowRetry && currentOAuth?.refreshToken) {
    await refreshGitLabOAuthToken();
    return gitlabApiFetch(apiPath, options, false);
  }

  return response;
}

// =============================================================================
// PUSH SUPPORT & PERSISTENCE
// =============================================================================

export function checkPushSupport() {
  if (isNativeIosApp()) {
    return {
      supported: true,
      hasSW: false,
      hasPush: true,
      hasNotification: true,
      isIOS: true,
      isStandalone: true,
      permission: _nativePushPermState === 'denied' ? 'denied' : (currentConfig.enabled ? 'granted' : _nativePushPermState)
    };
  }
  const hasSW = 'serviceWorker' in navigator;
  const hasPush = 'PushManager' in window;
  const hasNotification = 'Notification' in window;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = Boolean(window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches);

  return {
    supported: hasSW && hasPush && hasNotification,
    hasSW,
    hasPush,
    hasNotification,
    isIOS,
    isStandalone,
    permission: hasNotification ? Notification.permission : 'unsupported'
  };
}

export function loadNotificationState() {
  const savedConfig = AlpineStorage.safeGetItem(STORAGE_KEYS.CONFIG, null);
  if (savedConfig) {
    currentConfig = { ...DEFAULT_CONFIG, ...savedConfig };
  }

  const savedGitLab = AlpineStorage.safeGetItem(STORAGE_KEYS.GITLAB, null);
  if (savedGitLab) {
    currentGitLab = { ...DEFAULT_GITLAB, ...savedGitLab };
    if (!String(currentGitLab.clientId || '').trim() && DEFAULT_GITLAB_OAUTH.clientId) {
      currentGitLab.clientId = DEFAULT_GITLAB_OAUTH.clientId;
    }
    if (!String(currentGitLab.projectId || '').trim() && DEFAULT_GITLAB_OAUTH.projectId) {
      currentGitLab.projectId = DEFAULT_GITLAB_OAUTH.projectId;
    }
  }

  const savedOAuth = AlpineStorage.safeGetItem(STORAGE_KEYS.OAUTH, null);
  currentOAuth = (savedOAuth && savedOAuth.accessToken) ? savedOAuth : null;

  const savedSub = AlpineStorage.safeGetItem(STORAGE_KEYS.SUBSCRIPTION, null);
  if (savedSub) {
    currentSubscription = savedSub;
  }

  return { config: currentConfig, gitlab: currentGitLab, oauth: currentOAuth, subscription: currentSubscription };
}

export function saveNotificationState() {
  AlpineStorage.safeSetItem(STORAGE_KEYS.CONFIG, currentConfig);
  AlpineStorage.setMeta('bw_push_location_mode', currentConfig.locationMode === 'fixed' ? 'fixed' : 'gps').catch(() => {});
  AlpineStorage.safeSetItem(STORAGE_KEYS.GITLAB, currentGitLab);
  if (currentOAuth) {
    AlpineStorage.safeSetItem(STORAGE_KEYS.OAUTH, currentOAuth);
  }
  if (currentSubscription) {
    AlpineStorage.safeSetItem(STORAGE_KEYS.SUBSCRIPTION, currentSubscription);
  }
}

export async function enablePushNotifications() {
  if (isNativeIosApp()) {
    const granted = await requestNativePushPermission();
    _nativePushPermState = granted ? 'granted' : 'denied';
    if (granted === false) {
      currentConfig.enabled = false;
      saveNotificationState();
      updateUIElements();
      throw new Error('Berechtigung für Mitteilungen wurde abgelehnt. Bitte in den iOS-Einstellungen unter „Best Weather → Mitteilungen“ erlauben.');
    }
    currentConfig.enabled = true;
    saveNotificationState();
    await syncNativeLocalNotifications().catch(() => {});
    updateUIElements();
    return { native: true, granted: Boolean(granted) };
  }

  const support = checkPushSupport();
  if (!support.supported) {
    if (support.isIOS && !support.isStandalone) {
      throw new Error('Auf iOS muss die App zuerst zum Home-Bildschirm hinzugefügt werden ("Zum Home-Bildschirm"), um Push-Nachrichten zu erlauben.');
    }
    throw new Error('Push-Benachrichtigungen werden von diesem Browser nicht vollständig unterstützt.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    currentConfig.enabled = false;
    saveNotificationState();
    updateUIElements();
    throw new Error('Berechtigung für Benachrichtigungen wurde abgelehnt.');
  }

  const reg = await navigator.serviceWorker.ready;
  if (!reg) {
    throw new Error('Service Worker nicht bereit.');
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const keyArray = urlBase64ToUint8Array(DEFAULT_VAPID_PUBLIC_KEY);
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyArray
    });
  }

  currentSubscription = sub.toJSON();
  currentConfig.enabled = true;
  saveNotificationState();
  updateUIElements();

  if (getGitLabAuthMode() !== 'disconnected') {
    syncAndProvisionGitLab().catch(err => console.debug('GitLab Auto-Sync Info:', err.message));
  }

  return currentSubscription;
}

/**
 * Intelligente Subscription-Selbstheilung & Token-Drift-Erkennung:
 * Prüft beim App-Start und beim Reconnect in den Vordergrund, ob die im Browser hinterlegte
 * Push-Subscription noch gültig ist und mit GitLab übereinstimmt.
 * Heilt verlorene oder nach iOS-Updates rotierte Subscriptions vollautomatisch im Hintergrund.
 */
export async function selfHealPushSubscription() {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker || typeof Notification === 'undefined') {
    return { ok: false, reason: 'unsupported' };
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    if (!reg || !reg.pushManager) return { ok: false, reason: 'no-push-manager' };

    let sub = await reg.pushManager.getSubscription();

    // Wenn Benachrichtigungen im System erlaubt sind und die App Push aktiviert hatte, aber die Subscription
    // z. B. nach iOS-Cache-Bereinigung oder PWA-Update verloren ging:
    if (!sub && Notification.permission === 'granted' && currentConfig.enabled) {
      console.log('🔄 [Push Self-Healing] Stelle verlorene iOS Push-Subscription wieder her...');
      const keyArray = urlBase64ToUint8Array(DEFAULT_VAPID_PUBLIC_KEY);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyArray
      });
    }

    if (sub) {
      // Im GPS-Modus im Hintergrund einen stillen GPS-Fix abholen (überschreibt keinen gesuchten Ort im UI)
      if ((currentConfig.locationMode || 'gps') === 'gps') {
        await refreshGpsForPushSilently().catch(() => null);
      }
      const freshSubJson = sub.toJSON();
      const currentEndpoint = currentSubscription?.endpoint || '';
      const freshEndpoint = freshSubJson?.endpoint || '';
      const effectiveLoc = getEffectivePushLocation();

      const endpointChanged = currentEndpoint !== freshEndpoint;
      const keysChanged = JSON.stringify(currentSubscription?.keys || {}) !== JSON.stringify(freshSubJson?.keys || {});
      const prevGps = currentConfig.lastSyncedGps;
      const distKm = (prevGps && Number.isFinite(prevGps.lat) && Number.isFinite(prevGps.lon))
        ? haversineDistanceKm(prevGps.lat, prevGps.lon, effectiveLoc.lat, effectiveLoc.lon)
        : 0;
      const locKey = `${effectiveLoc.name}:${effectiveLoc.lat.toFixed(2)},${effectiveLoc.lon.toFixed(2)}`;
      const locationChanged = (distKm >= PUSH_LOCATION_MOVE_KM) ||
        Boolean(currentConfig.lastSyncedLocKey && currentConfig.lastSyncedLocKey !== locKey);
      const staleSync = (Date.now() - (currentGitLab.lastSyncAt || 0)) > 12 * 60 * 60 * 1000;

      if (endpointChanged || keysChanged || !currentConfig.enabled || locationChanged || staleSync) {
        console.log('🔄 [Push Self-Healing] Sync/Refresh erkannt — aktualisiere lokalen State & GitLab...');
        currentSubscription = freshSubJson;
        currentConfig.enabled = true;
        currentConfig.lastSyncedLocKey = locKey;
        currentConfig.lastSyncedGps = {
          lat: effectiveLoc.lat,
          lon: effectiveLoc.lon,
          name: effectiveLoc.name,
          updatedAt: effectiveLoc.updatedAt || Date.now()
        };
        saveNotificationState();
        updateUIElements();

        if (getGitLabAuthMode() !== 'disconnected') {
          await syncToGitLab();
          console.log('✓ [Push Self-Healing] Push-Subscription & Standort mit GitLab synchronisiert.');
        }
      }
      return { ok: true, healed: endpointChanged || keysChanged };
    }
  } catch (err) {
    console.warn('⚠️ [Push Self-Healing] Prüfung fehlgeschlagen:', err.message);
    return { ok: false, error: err.message };
  }
  return { ok: true, upToDate: true };
}

/**
 * Entfernt ausschließlich die eigene anonyme Geräte-Variable aus GitLab CI,
 * ohne andere verknüpfte Geräte zu beeinflussen.
 */
export async function deleteDeviceFromGitLab() {
  if (getGitLabAuthMode() === 'disconnected') return { skipped: true };

  const projectId = getEffectiveProjectId();
  const deviceUuid = getOrCreateDeviceUuid();
  const varKey = getDeviceVariableKey(deviceUuid);
  const encodedId = encodeURIComponent(projectId);

  const response = await gitlabApiFetch(`/projects/${encodedId}/variables/${encodeURIComponent(varKey)}`, {
    method: 'DELETE'
  });

  if (response.status === 404) {
    return { ok: true, alreadyRemoved: true, variableKey: varKey };
  }
  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`GitLab DELETE Fehler (${response.status}): ${errorText || response.statusText}`);
  }
  return { ok: true, variableKey: varKey };
}

function parseBriefingTimeParts(timeStr = '07:00') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '').trim());
  const hour = m ? Math.max(0, Math.min(23, parseInt(m[1], 10))) : 7;
  const minute = m ? Math.max(0, Math.min(59, parseInt(m[2], 10))) : 0;
  return { hour, minute };
}

async function syncNativeLocalNotifications() {
  if (!isNativeIosApp()) return { ok: false, skipped: true };
  if (!currentConfig.enabled) {
    await cancelNativeLocalNotifications();
    return { ok: true, scheduled: false };
  }
  const { hour, minute } = parseBriefingTimeParts(currentConfig.briefingTime || '07:00');
  const effLoc = getEffectivePushLocation();
  const locName = effLoc.name || state.currentLocation?.name || 'Mein Standort';
  const curTemp = state.weatherData?.current?.temperature_2m;
  const tempSuffix = Number.isFinite(Number(curTemp)) ? ` (${Math.round(Number(curTemp))}°C)` : '';
  return scheduleNativeDailyBriefing({
    enabled: Boolean(currentConfig.enabled && currentConfig.briefingAlert),
    hour,
    minute,
    title: `📊 Morgenbericht — ${locName}`,
    body: `Aktuelle Tagesprognose${tempSuffix}, Schneefallgrenze & Warnlage in Best Weather prüfen.`
  });
}

async function evaluateNativeLocalAlerts(weatherData) {
  if (!isNativeIosApp() || !currentConfig.enabled || !weatherData?.hourly) return;
  const perm = await getNativePushPermissionState();
  if (perm !== 'granted') return;

  const times = Array.isArray(weatherData.hourly.time) ? weatherData.hourly.time : [];
  const temps = Array.isArray(weatherData.hourly.temperature_2m) ? weatherData.hourly.temperature_2m : [];
  const gusts = Array.isArray(weatherData.hourly.wind_gusts_10m) ? weatherData.hourly.wind_gusts_10m : [];
  const codes = Array.isArray(weatherData.hourly.weather_code) ? weatherData.hourly.weather_code : [];
  const precips = Array.isArray(weatherData.hourly.precipitation) ? weatherData.hourly.precipitation : [];
  const capes = Array.isArray(weatherData.hourly.cape) ? weatherData.hourly.cape : [];
  const curPrecip = Number(weatherData.current?.precipitation ?? 0);
  const nowMs = Date.now();
  const effLoc = getEffectivePushLocation();
  const locName = effLoc.name || state.currentLocation?.name || 'Mein Standort';

  let dedupeMap = AlpineStorage.safeGetItem('bw_native_alert_dedupe', {});
  if (!dedupeMap || typeof dedupeMap !== 'object') dedupeMap = {};
  const canFire = (key) => !dedupeMap[key] || (nowMs - Number(dedupeMap[key])) > 6 * 3600 * 1000;
  const markFired = (key) => { dedupeMap[key] = nowMs; AlpineStorage.safeSetItem('bw_native_alert_dedupe', dedupeMap); };

  let minTemp = Infinity;
  let maxGust = 0;
  let maxCape = 0;
  let hasThunder = false;
  let hasHailCode = false;
  let nextRainMm = 0;
  let nextRainOffsetH = null;

  for (let i = 0; i < times.length; i++) {
    const tMs = new Date(times[i]).getTime();
    if (!Number.isFinite(tMs) || tMs < nowMs || tMs > nowMs + 12 * 3600 * 1000) continue;
    const t = Number(temps[i]);
    const g = Number(gusts[i]);
    const c = Number(codes[i]);
    const p = Number(precips[i]);
    const cape = Number(capes[i]);
    if (Number.isFinite(t) && t < minTemp) minTemp = t;
    if (Number.isFinite(g) && g > maxGust) maxGust = g;
    if (Number.isFinite(cape) && cape > maxCape) maxCape = cape;
    if (Number.isFinite(c) && c >= 95) hasThunder = true;
    if (Number.isFinite(c) && (c === 96 || c === 99)) hasHailCode = true;
    if (tMs <= nowMs + 2 * 3600 * 1000 && Number.isFinite(p) && p >= 0.4 && nextRainOffsetH === null) {
      nextRainMm = p;
      nextRainOffsetH = Math.max(1, Math.round((tMs - nowMs) / 3600000));
    }
  }

  const candidates = [];
  if (currentConfig.severeAlert && hasThunder && canFire(`severe:${locName}`)) {
    candidates.push({
      key: `severe:${locName}`,
      type: 'severe',
      tag: 'best-weather-severe',
      title: `⚡ Unwetterwarnung — ${locName}`,
      body: 'In den nächsten 12 Stunden besteht akute Gewitter- oder Unwettergefahr.'
    });
  }
  const hailThreshold = Number(currentConfig.hailThreshold) || 50;
  const hailLikely = hasHailCode || (hailThreshold <= 50 ? (hasThunder || maxCape >= 700) : maxCape >= 1200);
  if (currentConfig.hailAlert && hailLikely && canFire(`hail:${locName}`)) {
    candidates.push({
      key: `hail:${locName}`,
      type: 'hail',
      tag: 'best-weather-hail',
      title: `🧊 Hagel- & Gewitterwarnung — ${locName}`,
      body: maxCape >= 700
        ? `Hohe Gewitterenergie (CAPE ${Math.round(maxCape)} J/kg) — mögliche Starkregen- oder Hagelschauer.`
        : 'Starkes Gewitter- und Hagelrisiko in den nächsten Stunden.'
    });
  }
  const windLimit = Number(currentConfig.windThreshold) || 60;
  if (currentConfig.windAlert && maxGust >= windLimit && canFire(`wind:${locName}`)) {
    candidates.push({
      key: `wind:${locName}`,
      type: 'wind',
      tag: 'best-weather-wind',
      title: `💨 Sturm- & Böenwarnung — ${locName}`,
      body: `Erwartete Windböen bis ${Math.round(maxGust)} km/h (Schwelle > ${windLimit} km/h).`
    });
  }
  if (currentConfig.frostAlert && minTemp <= 0 && canFire(`frost:${locName}`)) {
    candidates.push({
      key: `frost:${locName}`,
      type: 'frost',
      tag: 'best-weather-frost',
      title: `❄️ Frost- & Glättewarnung — ${locName}`,
      body: `Temperaturen sinken in den nächsten Stunden auf ${minTemp.toFixed(1)}°C.`
    });
  }
  if (currentConfig.nowcastRainAlert && curPrecip < 0.2 && nextRainOffsetH !== null && canFire(`rain:${locName}`)) {
    candidates.push({
      key: `rain:${locName}`,
      type: 'nowcast',
      tag: 'best-weather-nowcast-rain',
      title: `🌧️ Regen kündigt sich an — ${locName}`,
      body: `Niederschlag (~${nextRainMm.toFixed(1)} mm/h) setzt voraussichtlich in ca. ${nextRainOffsetH} Std. ein.`
    });
  }

  for (const item of candidates) {
    markFired(item.key);
    const id = `bw-native-${item.type}-${Date.now()}`;
    try {
      await saveNotification({
        id,
        title: item.title,
        body: item.body,
        tag: item.tag,
        type: item.type,
        data: { tab: 'tab-overview', timestamp: Date.now() }
      });
    } catch (_) {}
    await sendNativeLocalNotification({ id, title: item.title, body: item.body, tab: 'tab-overview' }).catch(() => {});
  }
  if (candidates.length > 0) {
    renderNotificationFeed().catch(() => {});
  }
}

export async function disablePushNotifications() {
  if (isNativeIosApp()) {
    await cancelNativeLocalNotifications().catch(() => {});
    currentConfig.enabled = false;
    currentSubscription = null;
    AlpineStorage.safeRemoveItem(STORAGE_KEYS.SUBSCRIPTION);
    saveNotificationState();
    updateUIElements();
    return;
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await sub.unsubscribe();
    }
  } catch (err) {
    console.warn('Fehler beim Unsubscribe:', err);
  }

  currentConfig.enabled = false;
  currentSubscription = null;
  AlpineStorage.safeRemoveItem(STORAGE_KEYS.SUBSCRIPTION);
  saveNotificationState();
  updateUIElements();

  if (getGitLabAuthMode() !== 'disconnected') {
    deleteDeviceFromGitLab().catch(err => console.debug('GitLab Cleanup Info:', err.message));
  }
}

export async function sendLocalTestPush() {
  const effLoc = getEffectivePushLocation();
  const locName = effLoc.name || state.currentLocation?.name || 'Kempten (Allgäu)';
  const currentTemp = state.weatherData?.current?.temperature_2m !== undefined
    ? `${Math.round(state.weatherData.current.temperature_2m)}°C`
    : '12°C';

  if (isNativeIosApp()) {
    let perm = await getNativePushPermissionState();
    if (perm !== 'granted') {
      const granted = await requestNativePushPermission();
      if (!granted) {
        throw new Error('Berechtigung für iOS-Mitteilungen nicht erteilt.');
      }
    }
    const notifEntry = {
      title: '🔔 Best Weather — Banner-Test',
      body: `Standort: ${locName} (${currentTemp}). Native iOS-Mitteilung erfolgreich ausgelöst.`,
      tag: 'best-weather-test-alert',
      type: 'test',
      data: { tab: 'tab-overview', timestamp: Date.now() }
    };
    try {
      await saveNotification(notifEntry);
      renderNotificationFeed();
    } catch (_) {}
    const res = await sendNativeLocalNotification({
      id: `bw-test-${Date.now()}`,
      title: notifEntry.title,
      body: notifEntry.body,
      tab: 'tab-overview'
    });
    if (res && res.ok === false) {
      throw new Error(res.error || 'Mitteilung konnte nicht geplant werden.');
    }
    return true;
  }

  const support = checkPushSupport();
  if (!support.hasNotification) {
    throw new Error('Notification API nicht verfügbar');
  }

  if (Notification.permission !== 'granted') {
    const p = await Notification.requestPermission();
    if (p !== 'granted') throw new Error('Berechtigung nicht erteilt');
  }

  const reg = await navigator.serviceWorker.ready;

  const baseUrl = reg?.scope || (typeof window !== 'undefined' ? window.location.origin : '');
  const iconUrl = baseUrl ? new URL('icon-192.png', baseUrl).href : './icon-192.png';
  const badgeUrl = baseUrl ? new URL('favicon.png', baseUrl).href : './favicon.png';

  const notifEntry = {
    title: `🔔 Best Weather — Banner-Test`,
    body: `Standort: ${locName} (${currentTemp}). Lokale iOS-Mitteilung erfolgreich dargestellt.`,
    icon: iconUrl,
    badge: badgeUrl,
    tag: 'best-weather-test-alert',
    type: 'test',
    data: {
      url: './',
      tab: 'tab-overview',
      timestamp: Date.now()
    }
  };

  try {
    await saveNotification(notifEntry);
    renderNotificationFeed();
  } catch (_) {}

  await reg.showNotification(notifEntry.title, {
    body: notifEntry.body,
    icon: iconUrl,
    badge: badgeUrl,
    tag: notifEntry.tag,
    data: notifEntry.data
  });

  return true;
}

// =============================================================================
// ANONYMOUS PER-DEVICE GITLAB SYNC, AUTO-SCHEDULE & 15s E2E SERVER TEST-PUSH
// =============================================================================

/**
 * Erzeugt das streng anonyme Per-Device Sync-Payload (Schema v2).
 * Enthält ausschließlich die generierte Zufalls-UUID, Push-Subscription, Alarmregeln und Standort —
 * keinerlei Geräteinformationen (kein User-Agent, kein Modell, kein OS, kein Fingerprinting).
 */
export function buildDeviceSyncPayload() {
  const deviceUuid = getOrCreateDeviceUuid();
  let timezone = 'Europe/Berlin';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
  } catch {}

  const effectiveLoc = getEffectivePushLocation();

  return {
    schemaVersion: 2,
    deviceId: deviceUuid,
    enabled: Boolean(currentConfig.enabled),
    subscription: currentSubscription,
    rules: {
      windAlert: Boolean(currentConfig.windAlert),
      windThreshold: Number(currentConfig.windThreshold) || 60,
      frostAlert: Boolean(currentConfig.frostAlert),
      frostThreshold: Number(currentConfig.frostThreshold) || 0,
      briefingAlert: Boolean(currentConfig.briefingAlert),
      briefingTime: currentConfig.briefingTime || '07:00',
      severeAlert: Boolean(currentConfig.severeAlert),
      nowcastRainAlert: Boolean(currentConfig.nowcastRainAlert ?? true),
      hailAlert: Boolean(currentConfig.hailAlert ?? true),
      hailThreshold: Number(currentConfig.hailThreshold) || 50,
      stormBoostAlert: Boolean(currentConfig.stormBoostAlert ?? false),
      pollenAlert: Boolean(currentConfig.pollenAlert ?? false),
      pollenThreshold: Number(currentConfig.pollenThreshold) || 2,
      locationMode: currentConfig.locationMode || 'gps',
      quietHoursStart: currentConfig.quietHoursStart ?? 22,
      quietHoursEnd: currentConfig.quietHoursEnd ?? 6,
      bypassQuietHoursOnSevere: currentConfig.bypassQuietHoursOnSevere ?? true
    },
    schedulePreset: currentGitLab.schedulePreset || 'eco',
    pollenProfile: state.pollenProfile || { enabled: true, allergens: ['alder', 'birch', 'grass', 'mugwort', 'ragweed'], sensitivity: 'normal' },
    location: {
      name: effectiveLoc.name,
      lat: effectiveLoc.lat,
      lon: effectiveLoc.lon,
      elevation: effectiveLoc.elevation,
      timezone,
      source: effectiveLoc.source,
      updatedAt: effectiveLoc.updatedAt || Date.now()
    },
    vapidPublicKey: DEFAULT_VAPID_PUBLIC_KEY,
    updatedAt: new Date().toISOString()
  };
}

let _cachedDefaultBranch = null;
async function getEffectiveProjectDefaultBranch(projectId) {
  if (_cachedDefaultBranch) return _cachedDefaultBranch;
  try {
    const res = await gitlabApiFetch(`/projects/${encodeURIComponent(projectId)}`);
    if (res.ok) {
      const data = await res.json();
      if (data?.default_branch) {
        _cachedDefaultBranch = String(data.default_branch);
        return _cachedDefaultBranch;
      }
    }
  } catch (_) {}
  return 'main';
}

/**
 * Hilfsfunktion: Upsert einer GitLab CI Project Variable (PUT -> POST bei 404)
 */
async function upsertGitLabVariable(projectId, key, value, { protectedVar = false, masked = false } = {}) {
  const encodedId = encodeURIComponent(projectId);
  let response = await gitlabApiFetch(`/projects/${encodedId}/variables/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value, protected: protectedVar, masked })
  });

  if (response.status === 404) {
    response = await gitlabApiFetch(`/projects/${encodedId}/variables`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value, protected: protectedVar, masked })
    });
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`GitLab Variable ${key} Fehler (${response.status}): ${errorText || response.statusText}`);
  }
  return await response.json().catch(() => ({}));
}

/**
 * Synchronisiert die individuellen Einstellungen & Subscription dieses Geräts
 * in seine eigene, konfliktfreie GitLab CI-Variable (WEATHER_PUSH_DEV_<UUID_HEX>).
 */
export async function syncToGitLab() {
  const projectId = getEffectiveProjectId();
  const deviceUuid = getOrCreateDeviceUuid();
  const varKey = getDeviceVariableKey(deviceUuid);

  if (!projectId) {
    throw new Error('Bitte gib deine GitLab Projekt-ID oder den Projektpfad ein.');
  }

  const configPayload = buildDeviceSyncPayload();
  const payloadString = JSON.stringify(configPayload);

  if (getGitLabAuthMode() === 'disconnected') {
    currentGitLab.lastSyncStatus = 'Nicht mit GitLab verbunden (nur lokal)';
    currentGitLab.lastSyncAt = 0;
    saveNotificationState();
    updateUIElements();
    return {
      mode: 'manual',
      deviceId: deviceUuid,
      variableKey: varKey,
      json: payloadString,
      message: 'Bitte verbinde dich mit GitLab (OAuth), um Cloud-Push zu aktivieren.'
    };
  }

  const result = await upsertGitLabVariable(projectId, varKey, payloadString, {
    protectedVar: true,
    masked: false
  });

  currentGitLab.lastSyncStatus = getGitLabAuthMode() === 'oauth'
    ? 'GitLab OAuth aktiv & synchronisiert'
    : 'GitLab CI aktiv & synchronisiert';
  currentGitLab.lastSyncAt = Date.now();
  currentConfig.lastSyncAt = Date.now();
  if (configPayload?.location) {
    currentConfig.lastSyncedLocKey = `${configPayload.location.name}:${Number(configPayload.location.lat).toFixed(2)},${Number(configPayload.location.lon).toFixed(2)}`;
    currentConfig.lastSyncedGps = {
      lat: configPayload.location.lat,
      lon: configPayload.location.lon,
      name: configPayload.location.name,
      updatedAt: configPayload.location.updatedAt || Date.now()
    };
  }
  saveNotificationState();
  updateUIElements();

  return {
    mode: 'api',
    deviceId: deviceUuid,
    variableKey: varKey,
    result,
    message: `Erfolgreich in individueller Geräte-Variable (${varKey}) gespeichert!`
  };
}

/**
 * Vollautomatische Komplett-Synchronisation:
 * 1. Speichert eigene anonyme Geräte-UUID-Variable (WEATHER_PUSH_DEV_<UUID_HEX>)
 * 2. Legt/aktualisiert automatisch den aktiven GitLab Pipeline-Schedule
 */
export async function syncAndProvisionGitLab() {
  const syncRes = await syncToGitLab();
  if (syncRes.mode !== 'api') return { synced: false, syncRes };

  let scheduleRes = null;
  let scheduleError = null;
  try {
    scheduleRes = await createOrUpdateGitLabSchedule();
  } catch (err) {
    scheduleError = err.message;
    console.warn('Auto-Schedule Fehler:', err.message);
    currentGitLab.lastSyncStatus = `⚠️ Sync OK, aber Schedule-Fehler: ${err.message}`;
    saveNotificationState();
    updateUIElements();
  }
  return { synced: true, syncRes, scheduleRes, scheduleError };
}

/**
 * Startet eine GitLab Pipeline via REST API (optional mit PUSH_TEST_DEVICE_ID für sofortigen E2E-Test)
 */
export async function triggerGitLabPipeline(variables = []) {
  const projectId = getEffectiveProjectId();
  if (!projectId || getGitLabAuthMode() === 'disconnected') {
    throw new Error('Bitte zuerst mit GitLab verbinden, um eine Pipeline zu starten.');
  }

  const encodedId = encodeURIComponent(projectId);
  const defaultBranch = await getEffectiveProjectDefaultBranch(projectId);
  const body = { ref: defaultBranch };
  if (Array.isArray(variables) && variables.length > 0) {
    body.variables = variables;
  }

  const response = await gitlabApiFetch(`/projects/${encodedId}/pipeline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const err = await response.text().catch(() => '');
    throw new Error(`Pipeline-Start fehlgeschlagen (${response.status}): ${err || response.statusText}`);
  }

  return await response.json();
}

/**
 * Echter 15-Sekunden End-to-End Test-Push direkt aus GitLab CI -> Apple APNs -> dieses Gerät!
 */
export async function triggerGitLabTestPush(options = {}) {
  if (!currentSubscription?.endpoint) {
    throw new Error('Bitte aktiviere zuerst oben den Schalter „Push-Mitteilungen erlauben“.');
  }
  const deviceUuid = getOrCreateDeviceUuid();
  await syncToGitLab();
  const vars = [{ key: 'PUSH_TEST_DEVICE_ID', value: deviceUuid }];
  if (options.testBriefing) {
    vars.push({ key: 'PUSH_TEST_BRIEFING', value: '1' });
  }
  const pipeline = await triggerGitLabPipeline(vars);
  return { ok: true, pipelineId: pipeline.id, webUrl: pipeline.web_url, deviceId: deviceUuid };
}

/**
 * Erstellt oder aktualisiert den Pipeline Schedule via GitLab REST API
 */
export async function createOrUpdateGitLabSchedule() {
  const projectId = getEffectiveProjectId();
  const presetKey = currentGitLab.schedulePreset || 'eco';
  const preset = SCHEDULE_PRESETS[presetKey] || SCHEDULE_PRESETS.eco;

  if (!projectId || getGitLabAuthMode() === 'disconnected') {
    throw new Error('Bitte zuerst mit GitLab verbinden, um den Zeitplan einzurichten.');
  }

  const encodedId = encodeURIComponent(projectId);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';

  const listRes = await gitlabApiFetch(`/projects/${encodedId}/pipeline_schedules`);
  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    throw new Error(`Konnte Pipeline-Schedules nicht abrufen (${listRes.status}): ${errText || listRes.statusText}`);
  }

  const existingSchedules = await listRes.json().catch(() => []);
  const existingSchedule = Array.isArray(existingSchedules)
    ? existingSchedules.find(s => (s.description || '').toLowerCase().includes('best weather'))
    : null;

  const boost = currentConfig.stormBoostAlert && state.weatherData?.hourly
    ? recommendStormBoostCron(state.weatherData.hourly, new Date().getHours())
    : { shouldBoost: false };
  const effectiveCron = boost.shouldBoost ? boost.recommendedCron : preset.cron;
  const defaultBranch = await getEffectiveProjectDefaultBranch(projectId);
  const schedulePayload = {
    description: boost.shouldBoost
      ? `Best Weather Push Dispatcher (STORM-BOOST • CAPE ${boost.maxCape})`
      : `Best Weather Push Dispatcher (${presetKey.toUpperCase()})`,
    ref: defaultBranch,
    cron: effectiveCron,
    cron_timezone: timezone,
    active: true
  };

  let res;
  if (existingSchedule && existingSchedule.id) {
    res = await gitlabApiFetch(`/projects/${encodedId}/pipeline_schedules/${existingSchedule.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(schedulePayload)
    });
  } else {
    res = await gitlabApiFetch(`/projects/${encodedId}/pipeline_schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(schedulePayload)
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Fehler beim Speichern des Pipeline-Schedules (${res.status}): ${errText || res.statusText}`);
  }

  const data = await res.json().catch(() => ({}));
  currentGitLab.lastSyncStatus = `GitLab aktiv • Zeitplan ${presetKey.toUpperCase()}`;
  currentGitLab.lastSyncAt = Date.now();
  saveNotificationState();
  updateUIElements();

  return { ok: true, schedule: data, preset, timezone };
}

// =============================================================================
// UI RENDERING, SNAPSHOTS & UNSAVED CHANGES DIALOG
// =============================================================================

export function updateRuleCardDimming() {
  const pairs = [
    ['notif-rule-wind', 'notif-rule-item-wind'],
    ['notif-rule-frost', 'notif-rule-item-frost'],
    ['notif-rule-briefing', 'notif-rule-item-briefing'],
    ['notif-rule-severe', 'notif-rule-item-severe'],
    ['notif-rule-nowcast-rain', 'notif-rule-item-nowcast-rain'],
    ['notif-rule-hail', 'notif-rule-item-hail'],
    ['notif-rule-storm-boost', 'notif-rule-item-storm-boost'],
    ['notif-rule-pollen', 'notif-rule-item-pollen']
  ];
  for (const [inputId, itemId] of pairs) {
    const input = document.getElementById(inputId);
    const item = document.getElementById(itemId);
    if (input && item) {
      item.classList.toggle('is-disabled', !input.checked);
    }
  }
}

export function updateTimelineVisualizer() {
  const clockBadge = document.getElementById('notif-live-clock-badge');
  const tzLabel = document.getElementById('notif-live-tz-label');
  const indicator = document.getElementById('notif-timeline-indicator');

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
  const now = new Date();

  let hour = now.getHours();
  let minute = now.getMinutes();

  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: 'numeric',
      hour12: false
    });
    const parts = formatter.formatToParts(now);
    hour = parseInt(parts.find(p => p.type === 'hour')?.value ?? String(hour), 10);
    if (hour === 24) hour = 0;
    minute = parseInt(parts.find(p => p.type === 'minute')?.value ?? String(minute), 10);
  } catch {}

  const qStart = Number.isFinite(Number(currentConfig.quietHoursStart)) ? Number(currentConfig.quietHoursStart) : 22;
  const qEnd = Number.isFinite(Number(currentConfig.quietHoursEnd)) ? Number(currentConfig.quietHoursEnd) : 6;
  const isQuiet = qStart > qEnd ? (hour >= qStart || hour < qEnd) : (hour >= qStart && hour < qEnd);
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const totalMinutes = hour * 60 + minute;
  const percent = Math.min(100, Math.max(0, (totalMinutes / 1440) * 100));

  if (indicator) indicator.style.left = `${percent.toFixed(2)}%`;

  if (clockBadge) {
    if (isQuiet) {
      clockBadge.innerText = `🌙 Jetzt: ${timeStr} Uhr • Nachtruhe (Pause)`;
      clockBadge.className = 'ntc-current-badge badge-quiet';
    } else {
      clockBadge.innerText = `☀️ Jetzt: ${timeStr} Uhr • Aktiv (Alarme scharf)`;
      clockBadge.className = 'ntc-current-badge';
    }
  }

  if (tzLabel) tzLabel.innerText = `Zeitzone: ${tz}`;
}

export function updatePresetCards(selectedPreset) {
  const select = document.getElementById('notif-gitlab-schedule');
  const currentKey = selectedPreset || (select ? select.value : null) || currentGitLab.schedulePreset || 'eco';
  const cards = document.querySelectorAll('.notif-preset-card');
  cards.forEach(card => {
    const isSel = card.dataset.preset === currentKey;
    card.classList.toggle('is-selected', isSel);
    card.setAttribute('aria-selected', isSel ? 'true' : 'false');
  });

  if (select && select.value !== currentKey) {
    select.value = currentKey;
  }
}

function updateUIElements() {
  const statusBadge = document.getElementById('notif-status-badge');
  const masterToggle = document.getElementById('notif-master-toggle');
  const supportHint = document.getElementById('notif-support-hint');
  const syncStatusMsg = document.getElementById('notif-sync-status-msg');
  const headerBtn = document.getElementById('notif-settings-btn');

  const support = checkPushSupport();
  const authMode = getGitLabAuthMode();
  const isConnected = authMode !== 'disconnected';

  if (masterToggle) {
    masterToggle.checked = Boolean(currentConfig.enabled);
  }

  const notifSettingsPane = document.getElementById('notif-view-settings');
  if (notifSettingsPane) {
    notifSettingsPane.classList.toggle('is-notif-disabled', !currentConfig.enabled);
  }

  const statusBadges = [
    document.getElementById('notif-status-badge'),
    document.getElementById('notif-status-badge-settings')
  ].filter(Boolean);
  const isNative = isNativeIosApp();
  for (const sb of statusBadges) {
    if (currentConfig.enabled && isNative) {
      sb.innerText = 'Aktiv • iOS';
      sb.className = 'notif-status-badge badge-active';
    } else if (currentConfig.enabled && isConnected) {
      sb.innerText = 'Aktiv • Cloud';
      sb.className = 'notif-status-badge badge-active';
    } else if (currentConfig.enabled) {
      sb.innerText = 'Lokal';
      sb.className = 'notif-status-badge badge-active';
    } else {
      sb.innerText = 'Inaktiv';
      sb.className = 'notif-status-badge badge-inactive';
    }
  }

  if (headerBtn) {
    headerBtn.style.display = currentConfig.enabled ? '' : 'none';
    headerBtn.classList.toggle('active-notif', Boolean(currentConfig.enabled));
    headerBtn.title = currentConfig.enabled
      ? 'Benachrichtigungen aktiv'
      : 'Benachrichtigungen konfigurieren';
  }

  const settingsOpenFeedBtn = document.getElementById('settings-open-notif-feed-btn');
  if (settingsOpenFeedBtn) {
    settingsOpenFeedBtn.style.display = currentConfig.enabled ? '' : 'none';
  }

  const gitlabSection = document.getElementById('notif-section-gitlab');
  if (gitlabSection) {
    gitlabSection.style.display = isNative ? 'none' : '';
  }
  const techAccordion = document.getElementById('notif-tech-accordion');
  if (techAccordion) {
    techAccordion.style.display = isNative ? 'none' : '';
  }
  const scheduleSection = document.getElementById('notif-section-schedule');
  if (scheduleSection) {
    scheduleSection.style.display = isNative ? 'none' : '';
  }
  const shortcutAccordion = document.getElementById('notif-shortcut-accordion');
  if (shortcutAccordion) {
    shortcutAccordion.style.display = isNative ? 'none' : '';
  }
  const scheduleNavPill = document.querySelector('.notif-nav-pill[data-scroll-to="notif-section-schedule"]');
  if (scheduleNavPill) {
    scheduleNavPill.style.display = isNative ? 'none' : '';
  }
  const stormBoostItem = document.getElementById('notif-rule-item-storm-boost');
  if (stormBoostItem) {
    stormBoostItem.style.display = isNative ? 'none' : '';
  }
  const masterSubEl = document.querySelector('.notif-master-sub');
  if (masterSubEl && isNative) {
    masterSubEl.innerText = 'Täglicher Morgenbericht zur gewählten Uhrzeit sowie Akut-Warnungen bei App-Aktualisierung';
  }
  const testPushBtn = document.getElementById('notif-test-btn');
  if (testPushBtn) {
    testPushBtn.style.display = isNative ? 'none' : '';
  }
  const testBriefingBtn = document.getElementById('notif-test-briefing-btn');
  if (testBriefingBtn) {
    testBriefingBtn.style.display = isNative ? 'none' : '';
  }

  if (supportHint) {
    if (isNativeIosApp()) {
      if (_nativePushPermState === 'denied') {
        supportHint.style.display = 'block';
        supportHint.innerHTML = '⚠️ <strong>Mitteilungen deaktiviert:</strong> Bitte erlaube Benachrichtigungen in den iOS-Einstellungen (<em>Einstellungen → Best Weather → Mitteilungen</em>).';
      } else {
        supportHint.style.display = 'none';
      }
    } else if (support.isIOS && !support.isStandalone) {
      supportHint.style.display = 'block';
      supportHint.innerHTML = '📱 <strong>iOS Hinweis:</strong> Füge die App über das Teilen-Symbol <span style="font-size:1.1em">⎋</span> zu deinem <strong>Home-Bildschirm</strong> hinzu, um native Push-Mitteilungen auf dem Sperrbildschirm zu empfangen.';
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      supportHint.style.display = 'block';
      supportHint.innerHTML = '⚠️ <strong>Berechtigung verweigert:</strong> Benachrichtigungen wurden im Browser blockiert. Bitte in den Browser-/Systemeinstellungen aktivieren.';
    } else {
      supportHint.style.display = 'none';
    }
  }

  if (syncStatusMsg) {
    if (isNative) {
      syncStatusMsg.innerText = currentConfig.enabled
        ? 'Lokale iOS-Mitteilungen aktiv (Morgenbericht & Live-Warnungen)'
        : 'Mitteilungen deaktiviert';
      syncStatusMsg.classList.remove('status-warning');
      syncStatusMsg.classList.toggle('status-ok', Boolean(currentConfig.enabled));
    } else if (!isConnected) {
      syncStatusMsg.innerText = 'Nur lokal gespeichert — bitte mit GitLab verbinden';
      syncStatusMsg.classList.add('status-warning');
      syncStatusMsg.classList.remove('status-ok');
    } else if (currentGitLab.lastSyncAt > 0) {
      const timeStr = new Date(currentGitLab.lastSyncAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      syncStatusMsg.innerText = `${currentGitLab.lastSyncStatus} (${timeStr})`;
      syncStatusMsg.classList.remove('status-warning');
      syncStatusMsg.classList.add('status-ok');
    } else {
      syncStatusMsg.innerText = 'Mit GitLab verbunden — bitte Einstellungen sichern';
      syncStatusMsg.classList.remove('status-warning');
      syncStatusMsg.classList.add('status-ok');
    }
  }

  // OAuth Connect / Disconnect UI controls
  const oauthConnectBtn = document.getElementById('notif-gitlab-oauth-btn');
  const oauthDisconnectBtn = document.getElementById('notif-gitlab-disconnect-btn');
  const oauthStatusEl = document.getElementById('notif-oauth-status-badge');
  const redirectUriCode = document.getElementById('notif-oauth-redirect-uri');

  if (redirectUriCode) {
    redirectUriCode.innerText = getOAuthRedirectUri();
  }
  if (oauthStatusEl) {
    if (authMode === 'oauth') {
      oauthStatusEl.innerText = '🟢 OAuth 2.0 PKCE verbunden (Auto-Refresh aktiv)';
      oauthStatusEl.className = 'notif-oauth-status is-connected';
    } else if (authMode === 'pat') {
      oauthStatusEl.innerText = '🟢 Mit GitLab Access Token verbunden';
      oauthStatusEl.className = 'notif-oauth-status is-connected';
    } else {
      oauthStatusEl.innerText = '⚪ Noch nicht mit GitLab verbunden';
      oauthStatusEl.className = 'notif-oauth-status';
    }
  }
  if (oauthConnectBtn) {
    oauthConnectBtn.style.display = authMode === 'oauth' ? 'none' : 'inline-flex';
  }
  if (oauthDisconnectBtn) {
    oauthDisconnectBtn.style.display = authMode === 'oauth' ? 'inline-flex' : 'none';
  }

  // Ehrliches Backend-Verbindungs-Banner (nur im Web/PWA-Modus, nie in nativer iOS-App)
  const backendBanner = document.getElementById('notif-backend-status-banner');
  if (backendBanner) {
    if (isNative) {
      backendBanner.style.display = 'none';
    } else if (!isConnected) {
      backendBanner.style.display = 'flex';
      backendBanner.className = 'notif-backend-banner is-warning';
      backendBanner.innerHTML = `
        <span class="nbb-icon" aria-hidden="true">🦊</span>
        <div class="nbb-content">
          <div class="nbb-title">GitLab Cloud-Push noch nicht verbunden</div>
          <div class="nbb-desc">Verbinde dieses Gerät mit 1 Tipp per <strong>GitLab OAuth (Face ID / Touch ID)</strong>, damit Alarme &amp; Täglicher Bericht zuverlässig im Sperrbildschirm ankommen.</div>
          <div class="nbb-actions">
            <button type="button" class="action-btn action-btn-primary nbb-connect-btn" id="nbb-quick-oauth-btn">🦊 Mit GitLab verbinden</button>
          </div>
        </div>
      `;
      const quickBtn = document.getElementById('nbb-quick-oauth-btn');
      if (quickBtn) {
        quickBtn.addEventListener('click', async () => {
          const clientId = (currentGitLab.clientId || DEFAULT_GITLAB_OAUTH.clientId || '').trim();
          const projectId = getEffectiveProjectId();
          if (!clientId || !projectId) {
            const devAcc = document.getElementById('notif-section-gitlab');
            if (devAcc) {
              devAcc.open = true;
              devAcc.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            const projField = document.getElementById('notif-gitlab-project');
            if (projField && !projectId) projField.focus({ preventScroll: true });
            else {
              const cidField = document.getElementById('notif-gitlab-client-id');
              if (cidField) cidField.focus({ preventScroll: true });
            }
            return;
          }
          try {
            await startGitLabOAuthLogin();
          } catch (err) {
            alert(err.message);
          }
        });
      }
    } else {
      const modeText = authMode === 'oauth' ? 'GitLab OAuth 2.0 PKCE' : 'GitLab REST API';
      backendBanner.style.display = 'flex';
      backendBanner.className = 'notif-backend-banner is-connected';
      backendBanner.innerHTML = `
        <span class="nbb-icon" aria-hidden="true">🟢</span>
        <div class="nbb-content">
          <div class="nbb-title">${modeText} verbunden &amp; aktiv</div>
          <div class="nbb-desc">Dieses Gerät synchronisiert automatisch unter seiner eigenen anonymen UUID inkl. aktivem GitLab Zeitplan.</div>
        </div>
      `;
    }
  }

  const uuidLabel = document.getElementById('notif-device-uuid-label');
  if (uuidLabel) {
    const deviceUuid = getOrCreateDeviceUuid();
    uuidLabel.innerText = `${deviceUuid.slice(0, 8)}…`;
    uuidLabel.title = `Anonyme Geräte-UUID: ${deviceUuid}`;
  }

  updatePushLocationUI();
  updateRuleCardDimming();
  updateTimelineVisualizer();
  updatePresetCards();
}

export function updatePushLocationUI() {
  const mode = currentConfig.locationMode === 'fixed' ? 'fixed' : 'gps';
  const btnGps = document.getElementById('notif-loc-mode-gps');
  const btnFixed = document.getElementById('notif-loc-mode-fixed');
  const btnUseFixed = document.getElementById('notif-use-current-as-fixed-btn');
  const btnRefreshGps = document.getElementById('notif-refresh-gps-sync-btn');
  const nameEl = document.getElementById('notif-push-loc-name');
  const metaEl = document.getElementById('notif-push-loc-meta');

  if (btnGps) {
    btnGps.classList.toggle('is-selected', mode === 'gps');
    btnGps.setAttribute('aria-checked', mode === 'gps' ? 'true' : 'false');
  }
  if (btnFixed) {
    btnFixed.classList.toggle('is-selected', mode === 'fixed');
    btnFixed.setAttribute('aria-checked', mode === 'fixed' ? 'true' : 'false');
  }
  if (btnUseFixed) btnUseFixed.style.display = mode === 'fixed' ? '' : 'none';
  if (btnRefreshGps) btnRefreshGps.style.display = mode === 'gps' ? '' : 'none';

  const effLoc = getEffectivePushLocation();
  if (nameEl) {
    const prefix = mode === 'fixed' ? '📌 Fester Ort: ' : (effLoc.source === 'gps' ? '🛰️ ' : '📍 ');
    nameEl.innerText = `${prefix}${effLoc.name} (${Math.round(effLoc.elevation)} m)`;
  }
  if (metaEl) {
    if (mode === 'fixed') {
      metaEl.innerText = 'Morgenbericht & Alarme bleiben fest an diesem Ort, unabhängig von deinen Bewegungen.';
    } else if (effLoc.source === 'gps') {
      const agoMin = effLoc.updatedAt ? Math.max(0, Math.round((Date.now() - effLoc.updatedAt) / 60000)) : null;
      const agoStr = agoMin === null ? '' : (agoMin < 2 ? ' • GPS gerade eben aktualisiert' : ` • GPS vor ${agoMin} Min.`);
      metaEl.innerText = `Aktiver GPS-Standort${agoStr}. Gesuchte Orte überschreiben diesen Standort nicht.`;
    } else {
      metaEl.innerText = 'Noch kein dauerhafter GPS-Fix gespeichert — tippe auf „Jetzt aktualisieren“ oder erlaube Standortzugriff.';
    }
  }

  // Kurzbefehl-URL & JSON-Template aktuell halten
  const locVarEl = document.getElementById('notif-shortcut-var-name');
  const urlEl = document.getElementById('notif-shortcut-url');
  const bodyEl = document.getElementById('notif-shortcut-body');
  if (locVarEl || urlEl || bodyEl) {
    const locVarKey = getDeviceLocationVariableKey();
    const host = (currentGitLab.host || 'https://gitlab.com').replace(/\/+$/, '');
    const pid = encodeURIComponent(getEffectiveProjectId() || '<PROJEKT_ID>');
    if (locVarEl) locVarEl.innerText = locVarKey;
    if (urlEl) urlEl.innerText = `${host}/api/v4/projects/${pid}/variables/${locVarKey}`;
    if (bodyEl) bodyEl.innerText = '{"value":"{\\"lat\\":<Breitengrad>,\\"lon\\":<Längengrad>}"}';
  }
}

function populateNotificationFormFromState() {
  const elWind = document.getElementById('notif-rule-wind');
  const elWindVal = document.getElementById('notif-rule-wind-val');
  const elFrost = document.getElementById('notif-rule-frost');
  const elBriefing = document.getElementById('notif-rule-briefing');
  const elBriefingTime = document.getElementById('notif-rule-briefing-time');
  const elSevere = document.getElementById('notif-rule-severe');

  const elHost = document.getElementById('notif-gitlab-host');
  const elClientId = document.getElementById('notif-gitlab-client-id');
  const elProject = document.getElementById('notif-gitlab-project');
  const elToken = document.getElementById('notif-gitlab-token');
  const elSchedule = document.getElementById('notif-gitlab-schedule');

  if (elWind) elWind.checked = Boolean(currentConfig.windAlert);
  if (elWindVal) elWindVal.value = String(currentConfig.windThreshold || 60);
  if (elFrost) elFrost.checked = Boolean(currentConfig.frostAlert);
  if (elBriefing) elBriefing.checked = Boolean(currentConfig.briefingAlert);
  if (elBriefingTime) elBriefingTime.value = currentConfig.briefingTime || '07:00';
  if (elSevere) elSevere.checked = Boolean(currentConfig.severeAlert);
  const elNowcastRain = document.getElementById('notif-rule-nowcast-rain');
  const elHail = document.getElementById('notif-rule-hail');
  const elHailVal = document.getElementById('notif-rule-hail-val');
  const elStormBoost = document.getElementById('notif-rule-storm-boost');
  const elPollen = document.getElementById('notif-rule-pollen');
  const elPollenVal = document.getElementById('notif-rule-pollen-val');
  if (elNowcastRain) elNowcastRain.checked = Boolean(currentConfig.nowcastRainAlert ?? true);
  if (elHail) elHail.checked = Boolean(currentConfig.hailAlert ?? true);
  if (elHailVal) elHailVal.value = String(currentConfig.hailThreshold || 50);
  if (elStormBoost) elStormBoost.checked = Boolean(currentConfig.stormBoostAlert ?? false);
  if (elPollen) elPollen.checked = Boolean(currentConfig.pollenAlert ?? false);
  if (elPollenVal) elPollenVal.value = String(currentConfig.pollenThreshold || 2);

  const effectiveProject = getEffectiveProjectId();
  if (elHost) elHost.value = currentGitLab.host || 'https://gitlab.com';
  if (elClientId) elClientId.value = currentGitLab.clientId || DEFAULT_GITLAB_OAUTH.clientId || '';
  if (elProject) {
    elProject.value = currentGitLab.projectId || DEFAULT_GITLAB_OAUTH.projectId || '';
    if (!elProject.value && effectiveProject) {
      elProject.placeholder = `${effectiveProject} (automatisch erkannt)`;
    }
  }
  if (elToken) elToken.value = currentGitLab.token || '';
  if (elSchedule) elSchedule.value = currentGitLab.schedulePreset || 'eco';
}

function getFormSnapshot() {
  const elWind = document.getElementById('notif-rule-wind');
  const elWindVal = document.getElementById('notif-rule-wind-val');
  const elFrost = document.getElementById('notif-rule-frost');
  const elBriefing = document.getElementById('notif-rule-briefing');
  const elBriefingTime = document.getElementById('notif-rule-briefing-time');
  const elSevere = document.getElementById('notif-rule-severe');

  const elHost = document.getElementById('notif-gitlab-host');
  const elClientId = document.getElementById('notif-gitlab-client-id');
  const elProject = document.getElementById('notif-gitlab-project');
  const elToken = document.getElementById('notif-gitlab-token');
  const elSchedule = document.getElementById('notif-gitlab-schedule');

  return JSON.stringify({
    windAlert: elWind ? Boolean(elWind.checked) : Boolean(currentConfig.windAlert),
    windThreshold: elWindVal ? (parseInt(elWindVal.value, 10) || 60) : (currentConfig.windThreshold || 60),
    frostAlert: elFrost ? Boolean(elFrost.checked) : Boolean(currentConfig.frostAlert),
    briefingAlert: elBriefing ? Boolean(elBriefing.checked) : Boolean(currentConfig.briefingAlert),
    briefingTime: elBriefingTime ? (elBriefingTime.value || '07:00') : (currentConfig.briefingTime || '07:00'),
    severeAlert: elSevere ? Boolean(elSevere.checked) : Boolean(currentConfig.severeAlert),
    nowcastRainAlert: document.getElementById('notif-rule-nowcast-rain') ? Boolean(document.getElementById('notif-rule-nowcast-rain').checked) : Boolean(currentConfig.nowcastRainAlert ?? true),
    hailAlert: document.getElementById('notif-rule-hail') ? Boolean(document.getElementById('notif-rule-hail').checked) : Boolean(currentConfig.hailAlert ?? true),
    hailThreshold: document.getElementById('notif-rule-hail-val') ? (parseInt(document.getElementById('notif-rule-hail-val').value, 10) || 50) : (currentConfig.hailThreshold || 50),
    stormBoostAlert: document.getElementById('notif-rule-storm-boost') ? Boolean(document.getElementById('notif-rule-storm-boost').checked) : Boolean(currentConfig.stormBoostAlert ?? false),
    pollenAlert: document.getElementById('notif-rule-pollen') ? Boolean(document.getElementById('notif-rule-pollen').checked) : Boolean(currentConfig.pollenAlert ?? false),
    pollenThreshold: document.getElementById('notif-rule-pollen-val') ? (parseInt(document.getElementById('notif-rule-pollen-val').value, 10) || 2) : (currentConfig.pollenThreshold || 2),
    host: elHost ? elHost.value.trim() : (currentGitLab.host || 'https://gitlab.com'),
    clientId: elClientId ? elClientId.value.trim() : (currentGitLab.clientId || ''),
    projectId: elProject ? elProject.value.trim() : (currentGitLab.projectId || ''),
    token: elToken ? elToken.value.trim() : (currentGitLab.token || ''),
    schedulePreset: elSchedule ? elSchedule.value : (currentGitLab.schedulePreset || 'eco')
  });
}

export function hasUnsavedChanges() {
  if (savedFormSnapshot === null) return false;
  return getFormSnapshot() !== savedFormSnapshot;
}

function updateUnsavedIndicator() {
  const saveBtn = document.getElementById('notif-save-sync-btn');
  if (!saveBtn) return;
  saveBtn.classList.toggle('has-unsaved', hasUnsavedChanges());
}

function openUnsavedChangesDialog() {
  const dialog = document.getElementById('notif-unsaved-dialog');
  if (!dialog) {
    forceCloseNotificationModal();
    return;
  }
  dialog.style.display = 'flex';
  const saveBtn = document.getElementById('notif-unsaved-save-btn');
  if (saveBtn) saveBtn.focus({ preventScroll: true });
}

function closeUnsavedChangesDialog() {
  const dialog = document.getElementById('notif-unsaved-dialog');
  if (dialog) dialog.style.display = 'none';
}

function forceCloseNotificationModal() {
  closeUnsavedChangesDialog();
  const modal = document.getElementById('notif-modal-overlay');
  if (modal) {
    modal.style.display = 'none';
    ModalManager.close(modal);
  }
}

/**
 * Speichert alle Formularänderungen persistent + auto-provisioniert GitLab Device-Variable & Schedule
 */
async function persistNotificationForm() {
  readFormValues();
  saveNotificationState();
  savedFormSnapshot = getFormSnapshot();
  updateUnsavedIndicator();

  if (isNativeIosApp()) {
    await syncNativeLocalNotifications().catch(() => {});
    if (state.weatherData) {
      await evaluateNativeLocalAlerts(state.weatherData).catch(() => {});
    }
    updateUIElements();
    return { synced: true, mode: 'native-ios' };
  }

  if (getGitLabAuthMode() !== 'disconnected') {
    const res = await syncAndProvisionGitLab();
    return { synced: res.synced, mode: getGitLabAuthMode() };
  }

  currentGitLab.lastSyncStatus = 'Nur lokal gespeichert — bitte mit GitLab verbinden';
  currentGitLab.lastSyncAt = 0;
  saveNotificationState();
  updateUIElements();
  return { synced: false, mode: 'local-only' };
}

function discardNotificationChanges() {
  loadNotificationState();
  populateNotificationFormFromState();
  updateUIElements();
  savedFormSnapshot = getFormSnapshot();
  updateUnsavedIndicator();
}

/**
 * Aktualisiert den blauen Ungelesen-Punkt an der Glocke im App-Header
 */
export async function updateHeaderUnreadBadge() {
  const dot = document.getElementById('notif-unread-dot');
  try {
    const count = await getUnreadNotificationCount();
    if (dot) {
      dot.style.display = count > 0 ? 'block' : 'none';
    }
    if (typeof navigator !== 'undefined') {
      if (count > 0 && 'setAppBadge' in navigator) {
        navigator.setAppBadge(count).catch(() => {});
      } else if (count === 0 && 'clearAppBadge' in navigator) {
        navigator.clearAppBadge().catch(() => {});
      }
    }
    return count;
  } catch (_) {
    if (dot) dot.style.display = 'none';
    return 0;
  }
}

/**
 * Rendert die 24h-Mitteilungs-Historie in #notif-feed-list
 */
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

  listEl.innerHTML = notifications.map(notif => {
    const meta = getNotifTypeMeta(notif.type, notif.tag);
    const timeStr = formatNotifRelativeTime(notif.timestamp);
    const unreadClass = notif.read ? '' : 'is-unread';
    const highlightClass = notif.id === highlightId ? 'is-highlighted' : '';

    return `
      <article class="notif-feed-card ${unreadClass} ${highlightClass}" data-notif-id="${escapeHtml(notif.id)}">
        <div class="notif-feed-card-header">
          <span class="notif-feed-badge ${escapeHtml(meta.className)}">
            <span aria-hidden="true">${escapeHtml(meta.icon)}</span> ${escapeHtml(meta.label)}
          </span>
          <time class="notif-feed-time">${escapeHtml(timeStr)}</time>
        </div>
        <div class="notif-feed-title">${escapeHtml(notif.title)}</div>
        <div class="notif-feed-body">${escapeHtml(notif.body)}</div>
      </article>
    `;
  }).join('');

  listEl.querySelectorAll('.notif-feed-card').forEach(card => {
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

let currentActiveView = 'feed';
let _activeHighlightNotifId = null;

/**
 * Wechselt zwischen 'feed' (24h Mitteilungszentrale) und 'settings' (Alarm- & Taktungsregeln)
 */
export function switchNotificationView(targetView = 'feed') {
  if (targetView === 'settings') {
    forceCloseNotificationModal();
    if (window.openSettingsSection) {
      window.openSettingsSection('settings-sec-notifications');
    } else if (window.switchTab) {
      window.switchTab('tab-settings');
    }
    return;
  }
  currentActiveView = 'feed';
  const viewFeed = document.getElementById('notif-view-feed');
  if (viewFeed) viewFeed.classList.remove('is-hidden');
  renderNotificationFeed();
}

export function openNotificationModal(targetView = null) {
  loadNotificationState();
  const modal = document.getElementById('notif-modal-overlay');
  if (!modal) return;

  closeUnsavedChangesDialog();
  populateNotificationFormFromState();
  updateUIElements();
  savedFormSnapshot = getFormSnapshot();
  updateUnsavedIndicator();

  const viewToOpen = targetView || currentActiveView || 'feed';
  if (viewToOpen === 'settings') {
    switchNotificationView('settings');
    return;
  }
  switchNotificationView(viewToOpen);

  modal.style.display = 'flex';
  ModalManager.open(modal, { onClose: () => closeNotificationModal(false) });
}

export function closeNotificationModal(force = false) {
  if (force === true || !hasUnsavedChanges()) {
    forceCloseNotificationModal();
    return;
  }
  openUnsavedChangesDialog();
}

function readFormValues() {
  const elWind = document.getElementById('notif-rule-wind');
  const elWindVal = document.getElementById('notif-rule-wind-val');
  const elFrost = document.getElementById('notif-rule-frost');
  const elBriefing = document.getElementById('notif-rule-briefing');
  const elBriefingTime = document.getElementById('notif-rule-briefing-time');
  const elSevere = document.getElementById('notif-rule-severe');

  const elHost = document.getElementById('notif-gitlab-host');
  const elClientId = document.getElementById('notif-gitlab-client-id');
  const elProject = document.getElementById('notif-gitlab-project');
  const elToken = document.getElementById('notif-gitlab-token');
  const elSchedule = document.getElementById('notif-gitlab-schedule');

  if (elWind) currentConfig.windAlert = elWind.checked;
  if (elWindVal) currentConfig.windThreshold = parseInt(elWindVal.value, 10) || 60;
  if (elFrost) currentConfig.frostAlert = elFrost.checked;
  if (elBriefing) currentConfig.briefingAlert = elBriefing.checked;
  if (elBriefingTime) currentConfig.briefingTime = elBriefingTime.value || '07:00';
  if (elSevere) currentConfig.severeAlert = elSevere.checked;
  const elNowcastRain = document.getElementById('notif-rule-nowcast-rain');
  const elHail = document.getElementById('notif-rule-hail');
  const elHailVal = document.getElementById('notif-rule-hail-val');
  const elStormBoost = document.getElementById('notif-rule-storm-boost');
  const elPollen = document.getElementById('notif-rule-pollen');
  const elPollenVal = document.getElementById('notif-rule-pollen-val');
  if (elNowcastRain) currentConfig.nowcastRainAlert = elNowcastRain.checked;
  if (elHail) currentConfig.hailAlert = elHail.checked;
  if (elHailVal) currentConfig.hailThreshold = parseInt(elHailVal.value, 10) || 50;
  if (elStormBoost) currentConfig.stormBoostAlert = elStormBoost.checked;
  if (elPollen) currentConfig.pollenAlert = elPollen.checked;
  if (elPollenVal) currentConfig.pollenThreshold = parseInt(elPollenVal.value, 10) || 2;

  if (elHost) currentGitLab.host = elHost.value.trim();
  if (elClientId) currentGitLab.clientId = elClientId.value.trim();
  if (elProject) currentGitLab.projectId = elProject.value.trim();
  if (elToken) currentGitLab.token = elToken.value.trim();
  if (elSchedule) currentGitLab.schedulePreset = elSchedule.value;
}

// =============================================================================
// INITIALIZATION & EVENT LISTENERS
// =============================================================================

export function initNotifications() {
  initNativeLegalLinks();
  loadNotificationState();
  populateNotificationFormFromState();
  updateUIElements();
  savedFormSnapshot = getFormSnapshot();
  updateUnsavedIndicator();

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
      if (window.switchTab && document.getElementById(pendingTab)) {
        window.switchTab(pendingTab);
      }
      openNotificationModal('feed');
    }
    dispatcher.on(ACTIONS.WEATHER_UPDATED, (payload) => {
      if (payload?.weatherData) {
        evaluateNativeLocalAlerts(payload.weatherData).catch(() => {});
        syncNativeLocalNotifications().catch(() => {});
      }
    });
  } else {
    // Automatische Subscription-Selbstheilung bei App-Start & Reconnect in den Vordergrund
    selfHealPushSubscription().catch(err => console.debug('Self-Heal Notice:', err.message));
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          selfHealPushSubscription().catch(err => console.debug('Self-Heal Notice:', err.message));
        }
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        selfHealPushSubscription().catch(err => console.debug('Online-Sync Notice:', err.message));
      });
    }

    // Prüfe automatisch, ob gerade ein GitLab OAuth 2.0 PKCE Callback (?code=...&state=...) eingetroffen ist
    handleGitLabOAuthCallback()
      .then(res => {
        if (res && res.handled && res.ok) {
          openNotificationModal();
        } else if (res && res.handled && res.error) {
          alert('GitLab-Anmeldung: ' + res.error);
        }
      })
      .catch(err => {
        console.error('OAuth Callback Fehler:', err);
        alert('GitLab OAuth-Fehler: ' + err.message);
      });
  }

  // Header Icon Button
  const headerBtn = document.getElementById('notif-settings-btn');
  if (headerBtn) {
    headerBtn.addEventListener('click', () => openNotificationModal());
  }

  // Modal Close Buttons & Unsaved Changes Guard
  const closeBtn = document.getElementById('notif-modal-close');
  const closeBtnAction = document.getElementById('notif-modal-close-action');
  const overlay = document.getElementById('notif-modal-overlay');
  const unsavedDialog = document.getElementById('notif-unsaved-dialog');
  const unsavedSaveBtn = document.getElementById('notif-unsaved-save-btn');
  const unsavedDiscardBtn = document.getElementById('notif-unsaved-discard-btn');
  const unsavedCancelBtn = document.getElementById('notif-unsaved-cancel-btn');

  if (closeBtn) closeBtn.addEventListener('click', () => closeNotificationModal(false));
  if (closeBtnAction) closeBtnAction.addEventListener('click', () => closeNotificationModal(false));

  if (overlay) {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeNotificationModal(false);
    });
  }

  if (unsavedDialog) {
    unsavedDialog.addEventListener('click', (e) => {
      if (e.target === unsavedDialog) closeUnsavedChangesDialog();
    });
  }

  if (unsavedSaveBtn) {
    unsavedSaveBtn.addEventListener('click', async () => {
      unsavedSaveBtn.disabled = true;
      unsavedSaveBtn.innerText = '⏳ Speichere...';
      try {
        await persistNotificationForm();
      } catch (err) {
        console.warn('Sync notice:', err.message);
      } finally {
        unsavedSaveBtn.disabled = false;
        unsavedSaveBtn.innerText = '✓ Änderungen speichern';
        forceCloseNotificationModal();
      }
    });
  }

  if (unsavedDiscardBtn) {
    unsavedDiscardBtn.addEventListener('click', () => {
      discardNotificationChanges();
      forceCloseNotificationModal();
    });
  }

  if (unsavedCancelBtn) {
    unsavedCancelBtn.addEventListener('click', () => closeUnsavedChangesDialog());
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (unsavedDialog && unsavedDialog.style.display !== 'none') {
      closeUnsavedChangesDialog();
      return;
    }
    if (overlay && overlay.style.display !== 'none') {
      closeNotificationModal(false);
    }
  });

  // Master Switch
  const masterToggle = document.getElementById('notif-master-toggle');
  if (masterToggle) {
    masterToggle.addEventListener('change', async () => {
      try {
        if (masterToggle.checked) {
          await enablePushNotifications();
        } else {
          await disablePushNotifications();
        }
      } catch (err) {
        alert(err.message || 'Fehler beim Ändern der Benachrichtigungseinstellungen.');
        masterToggle.checked = Boolean(currentConfig.enabled);
        updateUIElements();
      }
    });
  }

  // OAuth Connect / Disconnect / Copy Redirect URI Buttons
  const oauthConnectBtn = document.getElementById('notif-gitlab-oauth-btn');
  if (oauthConnectBtn) {
    oauthConnectBtn.addEventListener('click', async () => {
      try {
        await startGitLabOAuthLogin();
      } catch (err) {
        alert(err.message);
      }
    });
  }

  const oauthDisconnectBtn = document.getElementById('notif-gitlab-disconnect-btn');
  if (oauthDisconnectBtn) {
    oauthDisconnectBtn.addEventListener('click', () => {
      disconnectGitLabOAuth();
    });
  }

  const copyTextWithFeedback = async (btn, text, promptLabel) => {
    try {
      await navigator.clipboard.writeText(text);
      const orig = btn.innerText;
      btn.innerText = '✓ Kopiert';
      setTimeout(() => { btn.innerText = orig; }, 1800);
    } catch {
      prompt(promptLabel, text);
    }
  };

  const copyRedirectBtn = document.getElementById('notif-copy-redirect-btn');
  if (copyRedirectBtn) {
    copyRedirectBtn.addEventListener('click', () => copyTextWithFeedback(copyRedirectBtn, getOAuthRedirectUri(), 'Redirect URI kopieren:'));
  }

  const copyShortcutUrlBtn = document.getElementById('notif-copy-shortcut-url-btn');
  if (copyShortcutUrlBtn) {
    copyShortcutUrlBtn.addEventListener('click', () => {
      const urlText = document.getElementById('notif-shortcut-url')?.innerText || '';
      copyTextWithFeedback(copyShortcutUrlBtn, urlText, 'Kurzbefehl-URL kopieren:');
    });
  }

  const copyShortcutBodyBtn = document.getElementById('notif-copy-shortcut-body-btn');
  if (copyShortcutBodyBtn) {
    copyShortcutBodyBtn.addEventListener('click', () => {
      const bodyText = document.getElementById('notif-shortcut-body')?.innerText || '';
      copyTextWithFeedback(copyShortcutBodyBtn, bodyText, 'JSON-Body kopieren:');
    });
  }

  // Push-Standort Modus ('gps' vs 'fixed') & Sofort-Sync
  const setLocationMode = async (mode, { useCurrentLocation = false } = {}) => {
    currentConfig.locationMode = mode === 'fixed' ? 'fixed' : 'gps';
    if (currentConfig.locationMode === 'fixed' && state.currentLocation && (useCurrentLocation || !currentConfig.fixedLocation)) {
      currentConfig.fixedLocation = { ...state.currentLocation, updatedAt: Date.now() };
    }
    if (currentConfig.locationMode === 'gps' && !AlpineStorage.safeGetItem('best_weather_last_gps', null)) {
      await refreshGpsForPushSilently().catch(() => null);
    }
    saveNotificationState();
    updatePushLocationUI();
    if (currentConfig.enabled && getGitLabAuthMode() !== 'disconnected') {
      syncToGitLab().catch(err => console.debug('Location-Mode Sync Info:', err.message));
    }
  };

  document.getElementById('notif-loc-mode-gps')?.addEventListener('click', () => setLocationMode('gps'));
  document.getElementById('notif-loc-mode-fixed')?.addEventListener('click', () => setLocationMode('fixed'));
  document.getElementById('notif-use-current-as-fixed-btn')?.addEventListener('click', () => setLocationMode('fixed', { useCurrentLocation: true }));

  const refreshGpsBtn = document.getElementById('notif-refresh-gps-sync-btn');
  if (refreshGpsBtn) {
    refreshGpsBtn.addEventListener('click', async () => {
      refreshGpsBtn.disabled = true;
      refreshGpsBtn.innerText = '⏳ Ermittle GPS...';
      try {
        const gpsLoc = await refreshGpsForPushSilently({ force: true });
        if (!gpsLoc) {
          refreshGpsBtn.innerText = '⚠️ GPS nicht verfügbar';
          return;
        }
        currentConfig.locationMode = 'gps';
        saveNotificationState();
        updatePushLocationUI();
        if (getGitLabAuthMode() !== 'disconnected') {
          await syncToGitLab();
          refreshGpsBtn.innerText = '✓ GPS synchronisiert!';
        } else {
          refreshGpsBtn.innerText = '✓ GPS aktualisiert!';
        }
      } catch (err) {
        alert('GPS-Aktualisierung fehlgeschlagen: ' + err.message);
        refreshGpsBtn.innerText = '🛰️ Jetzt aktualisieren';
      } finally {
        setTimeout(() => {
          refreshGpsBtn.disabled = false;
          refreshGpsBtn.innerText = '🛰️ Jetzt aktualisieren';
        }, 2200);
      }
    });
  }

  let _gpsSyncDebounceTimer = null;
  if (typeof window !== 'undefined') {
    window.addEventListener('bestweather:gps-updated', (e) => {
      const loc = e?.detail;
      if (!loc || (currentConfig.locationMode || 'gps') !== 'gps') return;
      updatePushLocationUI();
      if (!currentConfig.enabled || getGitLabAuthMode() === 'disconnected') return;

      const prev = currentConfig.lastSyncedGps;
      const movedKm = (prev && Number.isFinite(prev.lat) && Number.isFinite(prev.lon))
        ? haversineDistanceKm(prev.lat, prev.lon, loc.lat, loc.lon)
        : Infinity;
      if (movedKm < PUSH_LOCATION_MOVE_KM) return;

      if (_gpsSyncDebounceTimer) clearTimeout(_gpsSyncDebounceTimer);
      _gpsSyncDebounceTimer = setTimeout(() => {
        syncToGitLab().catch(err => console.debug('Auto GPS Sync Info:', err.message));
      }, 2500);
    });
  }

  // Local Banner Test Button (Sofortige lokale iOS-Banner-Überprüfung)
  const localTestBtn = document.getElementById('notif-local-test-btn');
  if (localTestBtn) {
    localTestBtn.addEventListener('click', async () => {
      localTestBtn.disabled = true;
      localTestBtn.innerText = '⏳ Prüfe...';
      try {
        await sendLocalTestPush();
        localTestBtn.innerText = '✓ Banner ausgelöst!';
      } catch (err) {
        alert('Lokaler Banner-Test fehlgeschlagen: ' + err.message);
        localTestBtn.innerText = '📱 Banner-Test';
      }
      setTimeout(() => {
        localTestBtn.disabled = false;
        localTestBtn.innerText = '📱 Banner-Test';
      }, 3000);
    });
  }

  // Test Push Button (Echter 15s GitLab -> Apple APNs E2E Test wenn verbunden, sonst lokaler Test)
  const testBtn = document.getElementById('notif-test-btn');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      testBtn.innerText = '⏳ Sende Test...';
      try {
        readFormValues();
        if (getGitLabAuthMode() !== 'disconnected' && currentSubscription?.endpoint) {
          const res = await triggerGitLabTestPush();
          testBtn.innerText = `✓ GitLab Push #${res.pipelineId || ''} (~15s)`;
        } else {
          await sendLocalTestPush();
          testBtn.innerText = '✓ Lokaler Test gesendet!';
        }
        setTimeout(() => {
          testBtn.disabled = false;
          testBtn.innerText = '🧪 Test-Push senden';
        }, 3000);
      } catch (err) {
        alert('Test-Push fehlgeschlagen: ' + err.message);
        testBtn.disabled = false;
        testBtn.innerText = '🧪 Test-Push senden';
      }
    });
  }

  // Morgenbericht Server-Test Button (testet den echten buildDailyReport-Flow über GitLab CI -> APNs)
  const testBriefingBtn = document.getElementById('notif-test-briefing-btn');
  if (testBriefingBtn) {
    testBriefingBtn.addEventListener('click', async () => {
      testBriefingBtn.disabled = true;
      testBriefingBtn.innerText = '⏳ Sende Morgenbericht...';
      try {
        readFormValues();
        const res = await triggerGitLabTestPush({ testBriefing: true });
        testBriefingBtn.innerText = `✓ Morgenbericht #${res.pipelineId || ''} (~15s)`;
        setTimeout(() => {
          testBriefingBtn.disabled = false;
          testBriefingBtn.innerText = '📊 Morgenbericht testen';
        }, 3500);
      } catch (err) {
        alert('Morgenbericht-Test fehlgeschlagen: ' + err.message);
        testBriefingBtn.disabled = false;
        testBriefingBtn.innerText = '📊 Morgenbericht testen';
      }
    });
  }

  // Save & Auto-Provision Button
  const saveSyncBtn = document.getElementById('notif-save-sync-btn');
  if (saveSyncBtn) {
    saveSyncBtn.addEventListener('click', async () => {
      saveSyncBtn.disabled = true;
      saveSyncBtn.innerText = '⏳ Speichere...';

      try {
        const res = await persistNotificationForm();
        saveSyncBtn.innerText = res.mode === 'native-ios'
          ? '✓ iOS-Mitteilungen gesichert!'
          : (res.synced ? '✓ Gesichert & mit GitLab synchronisiert!' : '✓ Lokal gesichert (GitLab nicht verbunden)');
        setTimeout(() => {
          saveSyncBtn.disabled = false;
          saveSyncBtn.innerText = '✓ Einstellungen sichern';
        }, 2500);
      } catch (err) {
        console.warn('GitLab Sync Fehler:', err.message);
        alert('GitLab Sync-Fehler: ' + err.message);
        saveSyncBtn.disabled = false;
        saveSyncBtn.innerText = '✓ Einstellungen sichern';
      }
    });
  }

  // Schedule Provisioning Button
  const scheduleBtn = document.getElementById('notif-create-schedule-btn');
  if (scheduleBtn) {
    scheduleBtn.addEventListener('click', async () => {
      readFormValues();
      saveNotificationState();
      savedFormSnapshot = getFormSnapshot();
      updateUnsavedIndicator();

      scheduleBtn.disabled = true;
      scheduleBtn.innerText = '⏳ Richte Schedule ein...';

      try {
        const result = await createOrUpdateGitLabSchedule();
        scheduleBtn.innerText = '✓ Schedule aktiv!';
        alert(`GitLab Pipeline-Schedule aktiv!\n\nIntervall: ${result.preset.name}\nCron: ${result.preset.cron}\nZeitzone: ${result.timezone}`);
        setTimeout(() => {
          scheduleBtn.disabled = false;
          scheduleBtn.innerText = '📅 Pipeline-Schedule einrichten';
        }, 3000);
      } catch (err) {
        alert('Schedule-Einrichtung fehlgeschlagen: ' + err.message);
        scheduleBtn.disabled = false;
        scheduleBtn.innerText = '📅 Pipeline-Schedule einrichten';
      }
    });
  }

  // Pipeline Trigger Button
  const triggerBtn = document.getElementById('notif-trigger-pipeline-btn');
  if (triggerBtn) {
    triggerBtn.addEventListener('click', async () => {
      readFormValues();
      triggerBtn.disabled = true;
      triggerBtn.innerText = '⏳ Starte Pipeline...';

      try {
        const pipelineData = await triggerGitLabPipeline();
        triggerBtn.innerText = `✓ Pipeline #${pipelineData.id || ''} gestartet!`;
        setTimeout(() => {
          triggerBtn.disabled = false;
          triggerBtn.innerText = '⚡ Pipeline jetzt starten';
        }, 3000);
      } catch (err) {
        alert('Fehler beim Starten der Pipeline: ' + err.message);
        triggerBtn.disabled = false;
        triggerBtn.innerText = '⚡ Pipeline jetzt starten';
      }
    });
  }

  // Quick-Nav Pills Smooth Scroll
  document.querySelectorAll('.notif-nav-pill[data-scroll-to]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = btn.dataset.scrollTo;
      const targetEl = document.getElementById(targetId);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  // Preset Cards Live Preview (ohne Auto-Save, sodass Verwerfen / Speichern sauber greift)
  document.querySelectorAll('.notif-preset-card[data-preset]').forEach(card => {
    const handleSelect = () => {
      updatePresetCards(card.dataset.preset);
      updateUnsavedIndicator();
    };
    card.addEventListener('click', handleSelect);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleSelect();
      }
    });
  });

  const elScheduleSelect = document.getElementById('notif-gitlab-schedule');
  if (elScheduleSelect) {
    elScheduleSelect.addEventListener('change', () => {
      updatePresetCards(elScheduleSelect.value);
      updateUnsavedIndicator();
    });
  }

  // Token Visibility Eye Toggle
  const tokenEyeBtn = document.getElementById('notif-token-toggle-eye');
  const tokenField = document.getElementById('notif-gitlab-token');
  if (tokenEyeBtn && tokenField) {
    tokenEyeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const isPass = tokenField.type === 'password';
      tokenField.type = isPass ? 'text' : 'password';
      tokenEyeBtn.innerText = isPass ? '🙈' : '👁️';
      tokenEyeBtn.title = isPass ? 'Token verbergen' : 'Token anzeigen';
      tokenEyeBtn.setAttribute('aria-label', isPass ? 'Token verbergen' : 'Token anzeigen');
    });
  }

  // Live UI Preview & Unsaved-Changes Tracking (kein vorzeitiges Auto-Save)
  const formFieldIds = [
    'notif-rule-wind', 'notif-rule-wind-val',
    'notif-rule-frost', 'notif-rule-briefing', 'notif-rule-briefing-time',
    'notif-rule-severe', 'notif-rule-nowcast-rain', 'notif-rule-hail', 'notif-rule-hail-val', 'notif-rule-storm-boost',
    'notif-rule-pollen', 'notif-rule-pollen-val',
    'notif-gitlab-host', 'notif-gitlab-client-id', 'notif-gitlab-project', 'notif-gitlab-token'
  ];
  formFieldIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      const handleDirty = () => {
        updateRuleCardDimming();
        updateUnsavedIndicator();
      };
      el.addEventListener('change', handleDirty);
      if (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'password' || el.type === 'url' || el.type === 'time')) {
        el.addEventListener('input', handleDirty);
      }
    }
  });

  // View Switcher & Toolbar Actions
  const tabSettingsBtn = document.getElementById('notif-tab-settings-btn');
  const gotoSettingsBtn = document.getElementById('notif-goto-settings-btn');
  const emptySettingsLink = document.getElementById('nfe-settings-link');
  const markReadBtn = document.getElementById('notif-feed-mark-read-btn');
  const clearFeedBtn = document.getElementById('notif-feed-clear-btn');

  if (tabSettingsBtn) tabSettingsBtn.addEventListener('click', () => switchNotificationView('settings'));
  if (gotoSettingsBtn) gotoSettingsBtn.addEventListener('click', () => switchNotificationView('settings'));
  if (emptySettingsLink) emptySettingsLink.addEventListener('click', () => switchNotificationView('settings'));

  if (markReadBtn) {
    markReadBtn.addEventListener('click', async () => {
      await markAllNotificationsAsRead();
      await renderNotificationFeed();
    });
  }

  if (clearFeedBtn) {
    clearFeedBtn.addEventListener('click', async () => {
      if (confirm('Möchtest du alle Mitteilungen der letzten 24 Stunden wirklich löschen?')) {
        await clearAllNotifications();
        await renderNotificationFeed();
      }
    });
  }

  const ALLOWED_OVERLAYS = new Set(['precip', 'rainviewer-radar', 'wind', 'lightning', 'clouds', 'temp', 'pressure', 'pollen']);
  const applyNotificationDeepLink = (tab, overlay, notifId) => {
    if (tab === 'tab-map' && typeof window.switchTab === 'function') {
      window.switchTab('tab-map');
      const safeOverlay = overlay && ALLOWED_OVERLAYS.has(String(overlay)) ? String(overlay) : '';
      if (safeOverlay && (safeOverlay !== 'pollen' || state.pollenEnabled !== false)) {
        setTimeout(() => {
          const ovBtn = Array.from(document.querySelectorAll('.map-overlay-btn'))
            .find((b) => b.dataset.overlay === safeOverlay);
          if (ovBtn && ovBtn.style.display !== 'none') ovBtn.click();
        }, 250);
      }
    } else {
      openNotificationModal('feed');
    }
    if (notifId) {
      _activeHighlightNotifId = notifId;
      markNotificationAsRead(notifId).then(() => renderNotificationFeed(notifId)).catch(() => {});
    }
  };

  // Deep-Link Prüfung auf ?openNotif=1 (z. B. nach Klick auf ein iOS Push-Banner)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('openNotif')) {
      const targetNotifId = urlParams.get('notifId');
      const targetTab = urlParams.get('tab') || '';
      const targetOverlay = urlParams.get('overlay') || '';
      urlParams.delete('openNotif');
      urlParams.delete('notifId');
      urlParams.delete('tab');
      urlParams.delete('overlay');
      const newQuery = urlParams.toString();
      const newUrl = window.location.pathname + (newQuery ? '?' + newQuery : '') + window.location.hash;
      window.history.replaceState({}, '', newUrl);
      setTimeout(() => {
        applyNotificationDeepLink(targetTab, targetOverlay, targetNotifId);
      }, 350);
    }
  } catch (_) {}

  // Service Worker Messages (App bereits im Hintergrund oder Vordergrund geöffnet)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async (event) => {
      if (event.data?.type === 'NOTIFICATION_OPENED') {
        const targetTab = event.data.tab || event.data.data?.tab || '';
        const targetOverlay = event.data.data?.overlay || '';
        applyNotificationDeepLink(targetTab, targetOverlay, event.data.notifId);
      }
    });
  }

  // Globales Event bei neuer Nachricht
  if (typeof window !== 'undefined') {
    window.addEventListener('best-weather:notif-updated', () => {
      renderNotificationFeed(_activeHighlightNotifId);
      updateHeaderUnreadBadge();
    });
  }

  updateHeaderUnreadBadge();
}

// Global Bindings für Tests & Integration
window.openNotificationModal = openNotificationModal;
window.closeNotificationModal = closeNotificationModal;
window.switchNotificationView = switchNotificationView;
window.renderNotificationFeed = renderNotificationFeed;
window.hasUnsavedNotificationChanges = hasUnsavedChanges;
window.getEffectiveProjectId = getEffectiveProjectId;
window.getGitLabAuthMode = getGitLabAuthMode;
window.getActiveBackendMode = getActiveBackendMode;
window.getPushDeviceUuid = getOrCreateDeviceUuid;
window.getPushDeviceVariableKey = () => getDeviceVariableKey(getOrCreateDeviceUuid());
window.getPushDeviceLocationVariableKey = () => getDeviceLocationVariableKey(getOrCreateDeviceUuid());
window.getEffectivePushLocation = getEffectivePushLocation;
window.buildDeviceSyncPayload = buildDeviceSyncPayload;
window.startGitLabOAuthLogin = startGitLabOAuthLogin;
window.disconnectGitLabOAuth = disconnectGitLabOAuth;
window.computePkceChallenge = computePkceChallenge;
window.generatePkceVerifier = generatePkceVerifier;
window.getOAuthRedirectUri = getOAuthRedirectUri;
window.deleteDeviceFromGitLab = deleteDeviceFromGitLab;
window.triggerGitLabTestPush = triggerGitLabTestPush;
window.enablePushNotifications = enablePushNotifications;
window.disablePushNotifications = disablePushNotifications;
window.sendLocalTestPush = sendLocalTestPush;
window.syncToGitLab = syncToGitLab;
window.syncAndProvisionGitLab = syncAndProvisionGitLab;
window.createOrUpdateGitLabSchedule = createOrUpdateGitLabSchedule;
window.selfHealPushSubscription = selfHealPushSubscription;
window.SCHEDULE_PRESETS = SCHEDULE_PRESETS;
