/**
 * BEST WEATHER — Mitteilungen
 *
 * Web-App: Der Push-Dienst prüft die Regeln und sendet auch bei geschlossener App (features/notifications/relaySync.js).
 * iOS-App: Alles entsteht auf dem Gerät (features/notifications/localAlerts.js), ohne eigenen Server.
 */

import { formatTemp } from '../core/domUtils.js';
import {
  getNativePushPermissionState, isNativeIosApp, requestNativePushPermission, sendNativeLocalNotification
} from '../core/nativeBridge.js';
import { state } from '../core/state.js';
import { onWeatherUpdated } from '../core/weatherUpdates.js';
import { saveNotification } from './notification-store.js';
import { openFeed, setupFeed } from './notifications/feed.js';
import { renderPushForm, reportResult, setSyncStatus, setupPushForm } from './notifications/form.js';
import { cancelLocalNotifications, planLocalNotifications, sendLocalAlerts, sendPollenTest } from './notifications/localAlerts.js';
import { renderPollenAlarm, setupPollenAlarm } from './notifications/pollenAlarm.js';
import { loadPushState, push, pushLocation, savePushState } from './notifications/pushState.js';
import { onRelayChanged, removeFromRelay, renewRegistration, sendTestPush, syncToPushRelay, waitForSync } from './notifications/relaySync.js';

export { buildNativeLocalAlerts, buildOfficialWarningAlerts } from './notifications/localAlerts.js';

const SAVED = 'Automatisch gespeichert';
/** Mehrere Änderungen kurz hintereinander gehen zusammen hinaus. */
const COLLECT_MS = 1200;
const RETRY_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];

let transferTimer = 0;
let retries = 0;

function render() {
  renderPushForm();
  renderPollenAlarm();
}

// --- Änderungen weitergeben ------------------------------------------------------------------------------------------------

function cancelTransfer() {
  clearTimeout(transferTimer);
  transferTimer = 0;
}

const transferIn = (ms) => { transferTimer = window.setTimeout(transferChanges, ms); };

/**
 * Speichert jede Änderung sofort auf dem Gerät und gibt sie gebündelt weiter. `pendingSync` bleibt gespeichert, bis die
 * Übertragung geklappt hat, damit eine Änderung auch nach Funkloch oder Neustart noch ankommt.
 */
function commitChange() {
  push.revision++;
  retries = 0;
  push.relay.pendingSync = push.config.enabled && !isNativeIosApp();
  savePushState();
  cancelTransfer();
  setSyncStatus(push.config.enabled ? 'Wird gespeichert …' : SAVED);
  if (push.config.enabled) transferIn(COLLECT_MS);
}

async function transferChanges() {
  cancelTransfer();
  if (!push.config.enabled) return;
  if (isNativeIosApp()) {
    const isPlanned = await planLocalNotifications().then(() => true, () => false);
    setSyncStatus(isPlanned ? SAVED : 'Gespeichert. Die tägliche Erinnerung ließ sich nicht planen.');
    return;
  }
  // Eine laufende Übertragung kann noch den alten Stand enthalten
  await waitForSync();
  if (!push.relay.pendingSync || !push.config.enabled) return;
  const { ok } = await syncToPushRelay();
  if (ok) {
    retries = 0;
    if (push.relay.pendingSync && !transferTimer) transferIn(COLLECT_MS);
    else setSyncStatus(SAVED);
    return;
  }
  setSyncStatus('Auf dem Gerät gespeichert. Der Push-Dienst wird automatisch erneut versucht.');
  if (retries < RETRY_MS.length && !transferTimer) transferIn(RETRY_MS[retries++]);
}

/** Nach Änderungen am Allergieprofil: Der Alarm muss immer die aktuellen Allergene kennen. */
export function onPollenProfileChanged() {
  if (push.config.pollenAlert) commitChange();
  renderPollenAlarm();
}

// --- Ein- und ausschalten ----------------------------------------------------------------------------------------------------

async function enablePushNotifications() {
  if (isNativeIosApp()) {
    const isGranted = Boolean(await requestNativePushPermission());
    push.nativePermission = isGranted ? 'granted' : 'denied';
    push.config.enabled = isGranted;
    savePushState();
    render();
    if (!isGranted) throw new Error('Du kannst Mitteilungen in den iOS-Einstellungen für Best Weather erlauben.');
    await planLocalNotifications();
    return { ok: true };
  }
  if (typeof Notification === 'undefined') {
    throw new Error('Dieser Browser kann keine Mitteilungen zeigen. Füge die App auf dem iPhone zuerst zum Home-Bildschirm hinzu.');
  }
  push.config.enabled = (await Notification.requestPermission()) === 'granted';
  savePushState();
  render();
  if (!push.config.enabled) throw new Error('Der Browser hat Mitteilungen nicht erlaubt.');
  const result = await syncToPushRelay({ forceSubscribe: true });
  setSyncStatus(result.ok ? SAVED : result.error);
  return result;
}

async function disablePushNotifications({ forgetDevice = false } = {}) {
  cancelTransfer();
  push.config.enabled = false;
  push.relay.pendingSync = false;
  savePushState();
  render();
  if (isNativeIosApp()) {
    await cancelLocalNotifications();
    setSyncStatus('Mitteilungen sind aus.');
    return true;
  }
  const isDeleted = await removeFromRelay({ forgetDevice });
  setSyncStatus(isDeleted ? 'Mitteilungen sind aus. Dieses Gerät ist beim Push-Dienst gelöscht.'
    : 'Mitteilungen sind aus. Der Push-Dienst ist nicht erreichbar, die Löschung dort holt die App automatisch nach.');
  return isDeleted;
}

/**
 * Vor „Alle App-Daten löschen“: Meldet das Gerät überall ab.
 * @returns {Promise<boolean>} false, wenn der Push-Dienst die Löschung nicht bestätigt hat
 */
export const removePushRegistration = () => disablePushNotifications({ forgetDevice: true });

// --- Testmitteilungen --------------------------------------------------------------------------------------------------------

/** Zeigt sofort eine Mitteilung auf diesem Gerät, ohne Push-Dienst. */
async function sendLocalTest() {
  const { name } = pushLocation();
  const current = state.weatherData?.current;
  const message = {
    title: '🔔 Best Weather: Test',
    body: `Mitteilungen kommen auf diesem Gerät an.${current ? ` ${state.currentLocation.name}: ${formatTemp(current.temperature_2m, { unit: state.unit })}.` : ` Ort: ${name}.`}`
  };
  const data = { tab: 'tab-overview', timestamp: Date.now() };
  if (isNativeIosApp()) {
    if (await getNativePushPermissionState() !== 'granted' && !(await requestNativePushPermission())) throw new Error('Mitteilungen sind in den iOS-Einstellungen nicht erlaubt.');
    const answer = await sendNativeLocalNotification({ id: `bw-test-${Date.now()}`, ...message, tab: data.tab });
    if (!answer?.ok) throw new Error('iOS hat die Mitteilung nicht angenommen.');
  } else {
    if (typeof Notification === 'undefined' || (await Notification.requestPermission()) !== 'granted') throw new Error('Der Browser hat Mitteilungen nicht erlaubt.');
    const registration = await navigator.serviceWorker?.getRegistration();
    const options = { body: message.body, tag: 'best-weather-test', data };
    if (registration) await registration.showNotification(message.title, options);
    else new Notification(message.title, options);
  }
  await saveNotification({ ...message, type: 'test', data });
}

function setupTests() {
  const onTap = (id, action, success) => document.getElementById(id).addEventListener('click', async () => {
    setSyncStatus('Der Test wird gesendet …');
    try {
      await action();
      reportResult(success);
    } catch (err) {
      reportResult(`Der Test hat nicht geklappt: ${err.message}`, { isError: true });
    }
  });
  onTap('notif-local-test-btn', sendLocalTest, 'Test auf diesem Gerät gezeigt.');
  onTap('notif-test-btn', () => sendTestPush('test'), 'Test über den Push-Dienst gesendet.');
  onTap('notif-test-briefing-btn', () => sendTestPush('briefing'), 'Der tägliche Bericht wurde als Test gesendet.');
}

async function sendPollenAlarmTest() {
  if (isNativeIosApp()) return sendPollenTest();
  // Erst die letzte Änderung übertragen, sonst prüft der Dienst noch das alte Profil
  await transferChanges();
  if (push.relay.pendingSync) throw new Error('Der Push-Dienst ist gerade nicht erreichbar.');
  return sendTestPush('pollen');
}

// --- Start -------------------------------------------------------------------------------------------------------------------

/** iOS-App: Erlaubnis prüfen und nach jedem Laden des Wetters neu planen. */
async function startNative() {
  push.nativePermission = (await getNativePushPermissionState()) || 'default';
  // In den iOS-Einstellungen entzogene Erlaubnis
  if (push.nativePermission === 'denied') push.config.enabled = false;
  savePushState();
  render();
  await planLocalNotifications();
}

export function initNotifications() {
  loadPushState();
  onRelayChanged(render);
  setupPushForm({ onChange: commitChange });
  setupPollenAlarm({ onChange: commitChange, enablePush: enablePushNotifications, sendTest: sendPollenAlarmTest });
  setupTests();
  setupFeed();
  render();
  setSyncStatus('Jede Änderung speichert die App sofort.');

  const master = /** @type {HTMLInputElement} */ (document.getElementById('notif-master-toggle'));
  master.addEventListener('change', () => {
    (master.checked ? enablePushNotifications() : disablePushNotifications()).catch((err) => setSyncStatus(err.message));
  });
  document.getElementById('notif-banner-connect-btn').addEventListener('click', () => syncToPushRelay({ forceSubscribe: true }));
  document.getElementById('notif-relay-delete-btn').addEventListener('click', () => disablePushNotifications({ forgetDevice: true }));

  const warn = (err) => console.warn('Mitteilungen nicht aktualisiert:', err?.message || err);
  const renew = () => (isNativeIosApp() ? planLocalNotifications() : renewRegistration()).catch(warn);
  if (isNativeIosApp()) {
    startNative().catch(warn);
    onWeatherUpdated(({ weatherData, location }) => {
      sendLocalAlerts(weatherData, location).catch(warn);
      renew();
    });
  } else {
    renew();
    window.addEventListener('online', renew);
  }
  document.addEventListener('visibilitychange', () => {
    // Eine Änderung kurz vor dem Schließen der App noch weitergeben
    if (document.hidden && transferTimer) transferChanges();
    else if (!document.hidden && !isNativeIosApp()) renew();
  });
  window.addEventListener('bestweather:gps-updated', () => {
    renderPushForm();
    if (push.config.enabled && push.config.locationMode === 'gps') renew();
  });
}

export const openNotificationModal = () => openFeed();
