/**
 * BEST WEATHER — Mitteilungen der iOS-App
 *
 * Alles entsteht auf dem Gerät: Warnungen beim Laden des Wetters, die tägliche Erinnerung und der Pollen-Alarm werden
 * im Voraus geplant und kommen deshalb auch bei geschlossener App.
 */

import { fetchAirQuality } from '../../core/airQuality.js';
import { calculateHaversineDistanceKm } from '../../core/domUtils.js';
import {
  cancelNativeLocalNotifications, getNativePushPermissionState, isNativeIosApp, scheduleNativeDailyBriefing, sendNativeLocalNotification, syncNativePollenAlarm
} from '../../core/nativeBridge.js';
import { WARNING_LEVELS, warningsForSpan } from '../../core/officialWarnings.js';
import { resolveNotificationTarget, roundNotificationPlace } from '../../core/notificationTarget.js';
import { POLLEN_SPECIES, buildPollenOutlook, describePollenOutlook, normalizePollenProfile } from '../../core/pollenEngine.js';
import { evaluateAlertRules, getLocalTimeInfo } from '../../core/push/alertEngine.js';
import { state } from '../../core/state.js';
import { AlpineStorage } from '../../storage.js';
import { saveNotification } from '../notification-store.js';
import { getOfficialWarnings } from '../warnings.js';
import { isPollenAlarmActive, push, pushLocation, savePushState } from './pushState.js';

const HOUR = 60 * 60 * 1000;
const ALERT_STATE_KEY = 'bw_native_alert_state';
/** Weiter entferntes Wetter gehört zu einem anderen Ort. */
const SAME_PLACE_KM = 5;

/** Letzte Antwort der App: `{ ok, upcoming, delivered, checkedUntil }` */
let pollenPlan = null;

/** Plant die tägliche Erinnerung und den Pollen-Alarm nach den aktuellen Einstellungen. */
export async function planLocalNotifications() {
  if (!isNativeIosApp()) return;
  const { config } = push;
  if (!config.enabled) {
    await cancelNativeLocalNotifications();
    return;
  }
  planPollenAlarm().catch((err) => console.warn('Pollen-Alarm nicht geplant:', err?.message || err));
  const [hour, minute] = config.briefingTime.split(':').map(Number);
  await scheduleNativeDailyBriefing({
    enabled: config.briefingAlert,
    hour,
    minute,
    // Wiederholt sich täglich mit festem Text, deshalb ohne Wetterwerte
    title: `📊 Tageswetter für ${pushLocation().name}`,
    body: 'Tippe hier, um die aktuelle Vorhersage zu laden.'
  });
}

async function planPollenAlarm() {
  const place = pushLocation();
  const plan = await syncNativePollenAlarm(isPollenAlarmActive() ? {
    lat: place.lat, lon: place.lon, elevation: place.elevation, locName: place.name,
    threshold: push.config.pollenThreshold, profile: normalizePollenProfile(state.pollenProfile)
  } : null);
  if (plan?.superseded) return;
  pollenPlan = plan;

  // Bei geschlossener App zugestellte Meldungen gehören auch in die Liste, jede nur einmal
  const seenUntil = push.relay.pollenFeedUntil;
  const delivered = (plan?.delivered || []).filter((e) => e.fireAtMs > seenUntil);
  const pollenPlace = roundNotificationPlace(place);
  if (delivered.length) {
    for (const e of delivered) {
      await saveNotification({
        id: e.id,
        title: e.title,
        body: e.body,
        tag: e.id,
        type: 'pollen',
        timestamp: e.fireAtMs,
        data: { ...resolveNotificationTarget('pollen'), place: pollenPlace, timestamp: e.fireAtMs }
      });
    }
    push.relay.pollenFeedUntil = Math.max(...delivered.map((e) => e.fireAtMs));
    savePushState();
  }
  window.dispatchEvent(new CustomEvent('bestweather:pollen-planned'));
}

export function describePollenPlan() {
  const { allergens } = normalizePollenProfile(state.pollenProfile);
  const names = POLLEN_SPECIES.filter((s) => allergens.includes(s.key)).map((s) => s.name).join(', ');
  const day = (key) => new Date(`${key}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
  if (!isNativeIosApp()) return `Aktiv für ${names}. Höchstens eine Meldung am Tag, eine weitere nur bei höherer Stufe.`;
  if (!pollenPlan) return `Aktiv für ${names}.`;
  if (!pollenPlan.ok) return 'Gespeichert. Die Pollenvorhersage wird geladen, sobald du wieder online bist.';
  if (!pollenPlan.checkedUntil) return 'Für diesen Ort gibt es derzeit keine Pollendaten.';
  const next = (pollenPlan.upcoming || []).find((e) => e.fireAtMs > Date.now());
  if (next) return `Aktiv für ${names}. Nächste Meldung: ${day(next.dateKey)}, 6 Uhr.`;
  return `Aktiv für ${names}. Bis ${day(pollenPlan.checkedUntil)} wird deine Stufe voraussichtlich nicht erreicht.`;
}

/** Zeigt den heutigen Pollen-Ausblick sofort als Mitteilung. */
export async function sendPollenTest() {
  const place = pushLocation();
  const air = await fetchAirQuality(place);
  if (!air) throw new Error('Pollendaten sind gerade nicht erreichbar.');
  // Ortszeit der Vorhersage, nicht die Zeitzone des Geräts
  const hour = Number(String(air.timestamp).slice(11, 13));
  const outlook = buildPollenOutlook(air.hourly, { dateKey: String(air.timestamp).slice(0, 10), fromHour: hour >= 22 ? 0 : hour, profile: state.pollenProfile });
  await sendNativeLocalNotification({
    id: `bw-pollen-test-${Date.now()}`,
    ...describePollenOutlook(outlook, place.name),
    type: 'pollen',
    tab: 'tab-mountain'
  });
}

/**
 * Prüft die Warnregeln mit den gerade geladenen Daten. Liefert nichts, wenn die Daten zu einem
 * anderen Ort gehören: Sonst stünde das Wetter eines Suchorts unter dem Namen des Mitteilungsorts.
 */
export function buildNativeLocalAlerts(weatherData, loadedLoc, targetLoc, config, alertState, nowMs = Date.now()) {
  if (!weatherData?.hourly || !loadedLoc || !targetLoc) return [];
  if (!(calculateHaversineDistanceKm(loadedLoc.lat, loadedLoc.lon, targetLoc.lat, targetLoc.lon) <= SAME_PLACE_KM)) return [];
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
  for (const w of warningsForSpan(result.warnings, nowMs, nowMs + 24 * HOUR)) {
    const key = `${w.agency}|${w.event}|${w.level}`;
    if (w.level < 2 || sent[key] || (isQuietHours && w.level < 3)) continue;
    sent[key] = w.expiresMs ?? nowMs + 24 * HOUR;
    alerts.push({
      type: 'official',
      title: `⚠️ Amtliche Warnung: ${w.event}`,
      body: `${locName}: Stufe ${WARNING_LEVELS[w.level].name}, herausgegeben von ${w.agency}. Tippe für Details.`,
      tag: `official-${key}`,
      data: { ...resolveNotificationTarget('official') }
    });
  }
  alertState.official = sent;
  return alerts;
}

/** Prüft nach dem Laden des Wetters alle Regeln und meldet, was neu ist. */
export async function sendLocalAlerts(weatherData, loadedLoc) {
  const { config } = push;
  if (!isNativeIosApp() || !config.enabled || !weatherData?.hourly) return;
  if (await getNativePushPermissionState() !== 'granted') return;

  const alertState = { ...AlpineStorage.safeGetItem(ALERT_STATE_KEY, {}) };
  const target = pushLocation();
  const alerts = buildNativeLocalAlerts(weatherData, loadedLoc, target, config, alertState);
  if (config.severeAlert) {
    const official = await getOfficialWarnings(target.lat, target.lon).catch(() => null);
    const { isQuietHours } = getLocalTimeInfo(weatherData.timezone, config.quietStart, config.quietEnd, new Date());
    alerts.unshift(...buildOfficialWarningAlerts(official, target.name, alertState, isQuietHours));
  }
  AlpineStorage.safeSetItem(ALERT_STATE_KEY, alertState);

  const targetPlace = roundNotificationPlace(target);
  for (const { type, title, body, tag, data } of alerts) {
    const id = `bw-native-${type}-${Date.now()}`;
    const resolved = resolveNotificationTarget(type, data);
    await saveNotification({ id, title, body, tag, type, data: { ...data, ...resolved, place: targetPlace, timestamp: Date.now() } });
    await sendNativeLocalNotification({ id, title, body, type, tab: resolved.tab }).catch((err) => console.warn('Mitteilung nicht gezeigt:', err?.message || err));
  }
}

/** Löscht alle geplanten Meldungen samt Pollenprofil aus der App. */
export async function cancelLocalNotifications() {
  if (!isNativeIosApp()) return;
  await cancelNativeLocalNotifications();
  await syncNativePollenAlarm(null);
}
