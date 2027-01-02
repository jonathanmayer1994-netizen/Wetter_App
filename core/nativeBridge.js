/**
 * BEST WEATHER — Brücke zur iOS-App
 *
 * In der iOS-App stellt Swift `window.BestWeatherNative` bereit (BestWeather-iOS, NativeBridge.swift). Im Browser
 * antworten alle Abfragen mit null.
 */

/** @returns {any} */
const native = () => (typeof window === 'undefined' ? null : window.BestWeatherNative);

export const isNativeIosApp = () => Boolean(native()?.isNativeIosApp);

/** True, wenn die iOS-App auf einem Apple-Silicon-Mac läuft („Designed for iPad“). */
export const isNativeMacApp = () => Boolean(native()?.isMac);

let isDeleted = false;

/** Antwort der App; null im Browser oder wenn sie nicht antwortet. */
async function ask(action, content) {
  if (!isNativeIosApp()) return null;
  try {
    return await native()[action](content);
  } catch (err) {
    console.warn(`iOS-App antwortet nicht (${action}):`, err?.message || err);
    return null;
  }
}

/** Zuletzt gemeldete Netzverbindung. Änderungen meldet das Ereignis `bw:networkStatus`. */
export const isNativeNetworkOnline = () => (isNativeIosApp() ? native().isOnline : null);
export const getNativeNetworkOnline = () => ask('getNetworkStatus');

/** 'granted', 'denied' oder 'prompt' */
export const getNativeGeolocationPermission = () => ask('getLocationPermission');

/** Ortet über iOS. Schlägt das fehl, nennt `err.code` den Grund wie im Browser. */
export async function getNativeCurrentPosition({ timeout = 10000, maximumAge = 0, enableHighAccuracy = false }) {
  const { timestamp, ...coords } = await native().getCurrentPosition({ timeout, maximumAge, highAccuracy: enableHighAccuracy });
  return { coords, timestamp };
}

/** 'granted', 'denied' oder 'default' (noch nicht gefragt) */
export const getNativePushPermissionState = () => ask('getPushPermission');
export const requestNativePushPermission = () => ask('requestPushPermission');

/** @param {{ id: string, title: string, body: string, type?: string, tab?: string }} message */
export const sendNativeLocalNotification = (message) => ask('sendLocalNotification', message);
/** @param {{ enabled: boolean, hour: number, minute: number, title: string, body: string }} plan */
export const scheduleNativeDailyBriefing = (plan) => ask('scheduleDailyBriefing', plan);
export const cancelNativeLocalNotifications = () => ask('cancelLocalNotifications');

/**
 * Übergibt den Pollen-Alarm an die App. Sie plant die Meldungen der nächsten Tage auf dem Gerät voraus
 * und frischt sie im Hintergrund auf. `null` schaltet ab und löscht alles.
 */
export const syncNativePollenAlarm = (config) => ask('syncPollenAlarm', config);

/** MeteoAlarm erlaubt Browsern keinen Zugriff, deshalb lädt nur die App diese Warnungen. */
export async function fetchNativeWarningFeed(country) {
  const answer = await ask('fetchWarningFeed', country);
  if (typeof answer?.body !== 'string') throw new Error(answer?.error?.message || 'Warnungen konnten nicht geladen werden');
  return answer.body;
}

/** Teilen-Menü von iOS. @param {{ title: string, text: string }} content */
export const shareNativeText = (content) => ask('shareText', content);

/** Gibt Ort, Favoriten und Einheit an Widgets und Siri weiter und sichert die Einstellungen außerhalb des WebViews. */
export const syncNativeAppState = (appState) => (isDeleted ? null : ask('syncAppState', appState));

/** Löscht, was die iOS-App außerhalb des WebViews gespeichert hat. Bis zum Neustart der Seite kommt nichts Neues dazu. */
export async function deleteNativeAppData() {
  if (!isNativeIosApp()) return;
  isDeleted = true;
  const answer = await ask('deleteAppData');
  if (!answer?.ok) throw new Error('Die iOS-App hat ihre Daten nicht gelöscht');
}

// --- Live Activities & Dynamic Island (iOS 16.1+, Push-to-Start ab iOS 17.2) ---

/** Fragt Status und Unterstützung der Live Activities ab. */
export const getNativeLiveActivityStatus = () => ask('getLiveActivityStatus');

/** @param {{ attributes: any, contentState: any, relevanceScore?: number, staleDateMs?: number | null }} activity */
export const startNativeLiveActivity = (activity) => ask('startLiveActivity', activity);

/** @param {{ mode: string, contentState: any, relevanceScore?: number, staleDateMs?: number | null }} update */
export const updateNativeLiveActivity = (update) => ask('updateLiveActivity', update);

/** @param {string | null} mode  `null` beendet alle laufenden Aktivitäten */
export const endNativeLiveActivity = (mode = null) => ask('endLiveActivity', { mode });

/** Gibt die Live-Activity-Einstellungen an die iOS-App weiter. */
export const syncNativeLiveActivityPrefs = (prefs) => (isDeleted ? null : ask('syncLiveActivityPrefs', { prefs }));
