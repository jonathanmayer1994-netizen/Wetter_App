/**
 * BEST WEATHER — Einstellungen: Mitteilungen
 */

import { isNativeIosApp } from '../../core/nativeBridge.js';
import { showNotice } from '../../core/notice.js';
import { PUSH_RELAY_URL, getOrCreateDeviceSecret } from '../../core/pushRelayClient.js';
import { showMyLocation } from '../location.js';
import { state } from '../../core/state.js';
import { isDeliveryReady, push, pushLocation } from './pushState.js';

/** Schalter und Auswahlfelder der Regeln mit ihrem Eintrag in den Einstellungen */
const SWITCHES = {
  'notif-rule-wind': 'windAlert', 'notif-rule-frost': 'frostAlert', 'notif-rule-briefing': 'briefingAlert',
  'notif-rule-severe': 'severeAlert', 'notif-rule-hail': 'hailAlert', 'notif-rule-nowcast-rain': 'nowcastRainAlert'
};

const byId = (id) => document.getElementById(id);
/** @returns {HTMLInputElement} */
const input = (id) => /** @type {HTMLInputElement} */ (byId(id));
const pad = (n) => String(n).padStart(2, '0');

/** Zeile unter dem Hauptschalter: Stand der Speicherung und der Verbindung */
export function setSyncStatus(text) {
  byId('notif-sync-status-msg').textContent = text;
}

/** Antwort auf einen Knopf. Die Zeile oben kann dann außerhalb des Bildes liegen. */
export function reportResult(text, { isError = false } = {}) {
  setSyncStatus(text);
  showNotice(text, { isError });
}

// --- Anzeige --------------------------------------------------------------------------------------------------------------

function describeDelivery() {
  if (isNativeIosApp()) {
    return push.nativePermission === 'denied'
      ? { tone: 'is-warning', text: 'Mitteilungen sind in den iOS-Einstellungen für Best Weather ausgeschaltet.' }
      : { tone: 'is-info', text: 'Warnungen prüft die App, wenn sie offen ist und das Wetter lädt. Bei geschlossener App kommen nur die tägliche Erinnerung und der Pollen-Alarm. Nutze für amtliche Warnungen bitte zusätzlich eine amtliche Warn-App.' };
  }
  if (!push.config.enabled) return null;
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
    return { tone: 'is-warning', text: 'Mitteilungen sind in den Einstellungen des Browsers für Best Weather gesperrt.' };
  }
  if (isDeliveryReady()) {
    return { tone: 'is-connected', text: 'Verbunden. Der Push-Dienst prüft deine Regeln alle 10 Minuten, auch bei geschlossener App. Die Vorhersage dafür ist höchstens eine Stunde alt.' };
  }
  return { tone: 'is-warning', text: `${push.relay.lastError || 'Der Push-Dienst ist noch nicht verbunden.'} Bis dahin kommen keine Mitteilungen.`, canConnect: true };
}

function renderDelivery() {
  const delivery = describeDelivery();
  const banner = byId('notif-backend-status-banner');
  banner.hidden = !delivery;
  if (!delivery) return;
  banner.className = `notif-backend-banner ${delivery.tone}`;
  byId('notif-delivery-text').textContent = delivery.text;
  byId('notif-banner-connect-btn').hidden = !delivery.canConnect;
}

function renderPlace() {
  const isFixed = push.config.locationMode === 'fixed';
  for (const [id, isOn] of /** @type {const} */ ([['notif-loc-mode-gps', !isFixed], ['notif-loc-mode-fixed', isFixed]])) {
    byId(id).classList.toggle('is-selected', isOn);
    byId(id).setAttribute('aria-pressed', String(isOn));
  }
  const { name, source } = pushLocation();
  byId('notif-push-loc-name').textContent = name;
  byId('notif-push-loc-meta').textContent = {
    gps: 'Dein eigener Standort. Gesuchte Orte ändern daran nichts.',
    fixed: 'Mitteilungen gelten immer für diesen Ort.',
    fallback: 'Dein Standort ist noch nicht bekannt. Bis dahin gilt der geöffnete Ort.'
  }[source];
  byId('notif-refresh-gps-sync-btn').hidden = isFixed;
  byId('notif-use-current-as-fixed-btn').hidden = !isFixed;
}

/** Wo auf dem Tagesbalken es gerade ist */
function renderQuietHours() {
  const now = new Date();
  const hour = now.getHours();
  const { quietStart, quietEnd } = push.config;
  const isQuiet = hour >= quietStart || hour < quietEnd;
  byId('notif-timeline-indicator').style.left = `${(((hour + now.getMinutes() / 60) / 24) * 100).toFixed(1)}%`;
  byId('notif-live-clock-badge').textContent = `${pad(hour)}:${pad(now.getMinutes())} Uhr: ${isQuiet ? 'Nachtruhe' : 'aktiv'}`;
}

function renderSupportHint() {
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isInstalled = window.matchMedia('(display-mode: standalone)').matches || /** @type {any} */ (navigator).standalone === true;
  byId('notif-support-hint').hidden = isNativeIosApp() || !isIos || isInstalled;
}

export function renderPushForm() {
  const { config, relay } = push;
  input('notif-master-toggle').checked = config.enabled;
  for (const [id, key] of Object.entries(SWITCHES)) {
    input(id).checked = config[key];
    byId(id.replace('notif-rule-', 'notif-rule-item-')).classList.toggle('is-disabled', !config[key]);
  }
  input('notif-rule-wind-val').value = String(config.windThreshold);
  input('notif-rule-briefing-time').value = config.briefingTime;
  byId('notif-view-settings').classList.toggle('is-notif-disabled', !config.enabled);
  byId('notif-settings-btn').hidden = !config.enabled;
  byId('settings-open-notif-feed-btn').hidden = !config.enabled;
  byId('notif-shortcut-url').textContent = `${PUSH_RELAY_URL}/v1/devices/me/location`;
  byId('notif-device-uuid-label').textContent = relay.fingerprint || 'nicht angemeldet';
  renderDelivery();
  renderPlace();
  renderQuietHours();
  renderSupportHint();
}

/** In der iOS-App läuft alles auf dem Gerät, deshalb entfallen die Angaben zum Push-Dienst. */
function adaptToNativeApp() {
  if (!isNativeIosApp()) return;
  document.querySelectorAll('[data-web-push-only]').forEach((/** @type {HTMLElement} */ el) => { el.hidden = true; });
  document.querySelectorAll('[data-native-text]').forEach((/** @type {HTMLElement} */ el) => { el.textContent = el.dataset.nativeText; });
}

// --- Eingaben --------------------------------------------------------------------------------------------------------------

async function copyToClipboard(button, text) {
  const label = button.textContent;
  const isCopied = await navigator.clipboard.writeText(text).then(() => true, () => false);
  button.textContent = isCopied ? 'Kopiert' : 'Nicht kopiert';
  setTimeout(() => { button.textContent = label; }, 1800);
}

/**
 * @param {{ onChange: () => void }} handlers  `onChange` speichert und gibt die Änderung weiter
 */
export function setupPushForm({ onChange }) {
  adaptToNativeApp();
  const change = (changes) => {
    Object.assign(push.config, changes);
    renderPushForm();
    onChange();
  };
  for (const [id, key] of Object.entries(SWITCHES)) input(id).addEventListener('change', () => change({ [key]: input(id).checked }));
  input('notif-rule-wind-val').addEventListener('change', (e) => change({ windThreshold: Number(/** @type {HTMLSelectElement} */ (e.target).value) }));
  // Ein geleertes Zeitfeld behält die bisherige Uhrzeit
  input('notif-rule-briefing-time').addEventListener('change', (e) => change({ briefingTime: /** @type {HTMLInputElement} */ (e.target).value || push.config.briefingTime }));

  const openPlace = () => ({ ...state.currentLocation, updatedAt: Date.now() });
  byId('notif-loc-mode-gps').addEventListener('click', () => change({ locationMode: 'gps' }));
  byId('notif-loc-mode-fixed').addEventListener('click', () => change({ locationMode: 'fixed', fixedLocation: push.config.fixedLocation || openPlace() }));
  byId('notif-use-current-as-fixed-btn').addEventListener('click', () => change({ fixedLocation: openPlace() }));
  byId('notif-refresh-gps-sync-btn').addEventListener('click', async () => {
    setSyncStatus('Standort wird bestimmt …');
    const { ok } = await showMyLocation();
    reportResult(ok ? `Standort aktualisiert: ${pushLocation().name}` : 'Der Standort ließ sich nicht bestimmen.', { isError: !ok });
  });

  const onCopy = (id, text) => byId(id).addEventListener('click', (e) => copyToClipboard(e.currentTarget, text()));
  onCopy('notif-copy-shortcut-url-btn', () => byId('notif-shortcut-url').textContent);
  onCopy('notif-copy-shortcut-auth-btn', () => `Bearer ${getOrCreateDeviceSecret()}`);
}
