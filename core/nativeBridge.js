/**
 * BEST WEATHER — Native iOS App Store Bridge Adapter
 * Erkennt ob die App im nativen WKWebView-App-Store-Container läuft (`window.BestWeatherNative`)
 * und verbindet Konnektivität, CoreLocation, UNUserNotificationCenter & externe Links nativ mit Swift.
 */

import { validateHttpsUrl } from './domUtils.js';

export const DEFAULT_APP_STORE_LINKS = {
  privacyPolicyUrl: './privacy.html',
  supportUrl: 'mailto:support@hardcore-coiner.com?subject=Best%20Weather%20Support'
};

function sanitizeExternalUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  if (/^\.\/privacy\.html(?:#[a-z0-9_-]+)?$/i.test(s)) return s;
  if (/^mailto:[^\s<>"]+$/i.test(s)) return s;
  const parsed = validateHttpsUrl(s);
  return parsed ? parsed.href : null;
}

export function isNativeIosApp() {
  return Boolean(typeof window !== 'undefined' && window.BestWeatherNative && window.BestWeatherNative.isNativeIosApp);
}

export function getNativeConfig() {
  const native = (typeof window !== 'undefined' && window.BestWeatherNative) ? window.BestWeatherNative : {};
  return {
    isNativeIosApp: Boolean(native.isNativeIosApp),
    privacyPolicyUrl: typeof native.privacyPolicyUrl === 'string' && native.privacyPolicyUrl
      ? native.privacyPolicyUrl
      : DEFAULT_APP_STORE_LINKS.privacyPolicyUrl,
    supportUrl: typeof native.supportUrl === 'string' && native.supportUrl
      ? native.supportUrl
      : DEFAULT_APP_STORE_LINKS.supportUrl
  };
}

export function openExternalUrl(url) {
  const safeUrl = sanitizeExternalUrl(url);
  if (!safeUrl) return;
  try {
    if (isNativeIosApp() && typeof window.BestWeatherNative.openExternalUrl === 'function') {
      window.BestWeatherNative.openExternalUrl(safeUrl);
      return;
    }
  } catch (_) {}
  window.open(safeUrl, '_blank', 'noopener,noreferrer');
}

export function isNativeNetworkOnline() {
  if (!isNativeIosApp()) return null;
  const native = window.BestWeatherNative;
  if (typeof native.isOnline === 'boolean') return native.isOnline;
  return true;
}

export async function getNativeNetworkOnline() {
  if (!isNativeIosApp()) return null;
  try {
    if (typeof window.BestWeatherNative.getNetworkStatus === 'function') {
      return await window.BestWeatherNative.getNetworkStatus();
    }
  } catch (_) {}
  return isNativeNetworkOnline();
}

export function onNativeNetworkChange(callback) {
  if (typeof window === 'undefined' || typeof callback !== 'function') return () => {};
  const handler = (ev) => {
    if (ev && ev.detail && typeof ev.detail.online === 'boolean') {
      callback(ev.detail.online);
    }
  };
  window.addEventListener('bw:networkStatus', handler);
  return () => window.removeEventListener('bw:networkStatus', handler);
}

export async function getNativeGeolocationPermission() {
  if (!isNativeIosApp()) return null;
  try {
    if (typeof window.BestWeatherNative.getLocationPermission === 'function') {
      return await window.BestWeatherNative.getLocationPermission();
    }
  } catch (_) {}
  return 'prompt';
}

export async function getNativeCurrentPosition(options = {}) {
  if (!isNativeIosApp() || typeof window.BestWeatherNative.getCurrentPosition !== 'function') {
    throw new Error('Native CoreLocation nicht verfügbar');
  }
  const coords = await window.BestWeatherNative.getCurrentPosition({
    timeout: options.timeout || 10000,
    maximumAge: options.maximumAge || 0
  });
  return {
    coords: {
      latitude: Number(coords.latitude),
      longitude: Number(coords.longitude),
      accuracy: Number(coords.accuracy ?? 50),
      altitude: coords.altitude !== null && coords.altitude !== undefined ? Number(coords.altitude) : null
    },
    timestamp: Number(coords.timestamp || Date.now())
  };
}

export async function getNativePushPermissionState() {
  if (!isNativeIosApp()) return null;
  try {
    if (typeof window.BestWeatherNative.getPushPermission === 'function') {
      return await window.BestWeatherNative.getPushPermission();
    }
  } catch (_) {}
  return 'default';
}

export async function requestNativePushPermission() {
  if (!isNativeIosApp()) return null;
  try {
    if (typeof window.BestWeatherNative.requestPushPermission === 'function') {
      return await window.BestWeatherNative.requestPushPermission();
    }
  } catch (_) {}
  return null;
}

export async function sendNativeLocalNotification({ id = '', title = 'Best Weather', body = '', tab = 'tab-overview' } = {}) {
  if (!isNativeIosApp() || typeof window.BestWeatherNative.sendLocalNotification !== 'function') {
    return { ok: false, error: 'Native Mitteilungen nicht verfügbar' };
  }
  return await window.BestWeatherNative.sendLocalNotification({ id, title, body, tab });
}

export async function scheduleNativeDailyBriefing({ enabled = false, hour = 7, minute = 0, title = '', body = '' } = {}) {
  if (!isNativeIosApp() || typeof window.BestWeatherNative.scheduleDailyBriefing !== 'function') {
    return { ok: false };
  }
  return await window.BestWeatherNative.scheduleDailyBriefing({ enabled, hour, minute, title, body });
}

export async function cancelNativeLocalNotifications() {
  if (!isNativeIosApp() || typeof window.BestWeatherNative.cancelLocalNotifications !== 'function') {
    return { ok: false };
  }
  return await window.BestWeatherNative.cancelLocalNotifications();
}

/**
 * Übergibt den Pollen-Alarm an die App. Sie plant die Meldungen der nächsten Tage auf dem Gerät voraus
 * und frischt sie im Hintergrund auf. `null` schaltet ab und löscht alles.
 */
export async function syncNativePollenAlarm(config) {
  if (!isNativeIosApp() || typeof window.BestWeatherNative.syncPollenAlarm !== 'function') {
    return { ok: false, error: 'unsupported' };
  }
  return await window.BestWeatherNative.syncPollenAlarm(config);
}

/** MeteoAlarm feeds send no CORS header, so only the iOS app can load them. */
export function hasNativeWarningFeed() {
  return isNativeIosApp() && typeof window.BestWeatherNative.fetchWarningFeed === 'function';
}

export async function fetchNativeWarningFeed(country) {
  if (!hasNativeWarningFeed()) throw new Error('Native Warnungen nicht verfügbar');
  const res = await window.BestWeatherNative.fetchWarningFeed(country);
  if (!res || typeof res.body !== 'string') throw new Error(res?.error?.message || 'Warnungen konnten nicht geladen werden');
  return res.body;
}

export function consumePendingNotificationTab() {
  if (!isNativeIosApp() || typeof window.BestWeatherNative.consumePendingNotificationTab !== 'function') {
    return null;
  }
  try {
    return window.BestWeatherNative.consumePendingNotificationTab() || null;
  } catch (_) {
    return null;
  }
}

export function initNativeLegalLinks() {
  if (typeof document === 'undefined') return;
  const cfg = getNativeConfig();
  const privLink = document.getElementById('legal-privacy-link');
  const supLink = document.getElementById('legal-support-link');
  if (privLink) {
    // In der App immer lokal gebündelte privacy.html nutzen (konsistent mit Nutzungshinweisen/Impressum & offline lesbar)
    privLink.href = './privacy.html';
  }
  if (supLink) {
    supLink.href = cfg.supportUrl;
    supLink.addEventListener('click', (e) => {
      if (isNativeIosApp()) {
        e.preventDefault();
        openExternalUrl(cfg.supportUrl);
      }
    });
  }
}
