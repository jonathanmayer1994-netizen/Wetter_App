/**
 * BEST WEATHER — Einstellungen: Pollen-Alarm
 */

import { isNativeIosApp } from '../../core/nativeBridge.js';
import { state } from '../../core/state.js';
import { describePollenPlan } from './localAlerts.js';
import { isDeliveryReady, isPollenAlarmActive, push } from './pushState.js';

const byId = (id) => document.getElementById(id);
const isSupported = () => isNativeIosApp() || push.relay.features.includes('pollen');

function setStatus(text) {
  byId('pollen-alarm-status').textContent = text;
  byId('pollen-alarm-status').hidden = !text;
}

function describeStatus() {
  if (!isPollenAlarmActive()) return '';
  if (!push.config.enabled) return 'Mitteilungen sind noch aus. Ohne sie kann kein Alarm kommen.';
  if (!isDeliveryReady()) return 'Gespeichert. Der Push-Dienst ist gerade nicht verbunden, die App versucht es weiter.';
  if (!isSupported()) return 'Gespeichert. Der Push-Dienst kann den Pollen-Alarm noch nicht senden.';
  return describePollenPlan();
}

/** @param {{ askConsent?: boolean }} [options]  ohne Angabe bleibt eine offene Frage nach der Einwilligung stehen */
export function renderPollenAlarm({ askConsent } = {}) {
  const isActive = isPollenAlarmActive();
  const { enabled, pollenThreshold } = push.config;
  byId('notif-rule-item-pollen').hidden = !state.pollenProfile.enabled;
  /** @type {HTMLInputElement} */ (byId('notif-rule-pollen')).checked = isActive;
  /** @type {HTMLSelectElement} */ (byId('notif-rule-pollen-val')).value = String(pollenThreshold);
  const consent = byId('pollen-alarm-consent');
  consent.hidden = isActive || !(askConsent ?? !consent.hidden);
  setStatus(describeStatus());
  byId('pollen-alarm-enable-push-btn').hidden = !isActive || enabled;
  byId('pollen-alarm-test-btn').hidden = !isActive || !enabled || !isDeliveryReady() || !isSupported();
}

/**
 * @param {{ onChange: () => void, enablePush: () => Promise<any>, sendTest: () => Promise<any> }} handlers
 */
export function setupPollenAlarm({ onChange, enablePush, sendTest }) {
  const toggle = /** @type {HTMLInputElement} */ (byId('notif-rule-pollen'));
  const change = (changes) => {
    Object.assign(push.config, changes);
    onChange();
    renderPollenAlarm();
  };
  toggle.addEventListener('change', () => {
    if (!toggle.checked) {
      // Ausschalten ist zugleich der Widerruf: Die nächste Übertragung löscht die Allergene vom Push-Dienst
      change({ pollenAlert: false, pollenConsentAt: null });
    } else if (isNativeIosApp()) {
      change({ pollenAlert: true });
    } else {
      renderPollenAlarm({ askConsent: true });
      byId('pollen-consent-accept-btn').focus({ preventScroll: true });
    }
  });
  byId('pollen-consent-accept-btn').addEventListener('click', () => {
    change({ pollenAlert: true, pollenConsentAt: Date.now() });
    toggle.focus({ preventScroll: true });
  });
  byId('pollen-consent-cancel-btn').addEventListener('click', () => {
    renderPollenAlarm({ askConsent: false });
    toggle.focus({ preventScroll: true });
  });
  byId('notif-rule-pollen-val').addEventListener('change', (e) => change({ pollenThreshold: Number(/** @type {HTMLSelectElement} */ (e.target).value) }));
  byId('pollen-alarm-enable-push-btn').addEventListener('click', () => enablePush().catch((err) => setStatus(err.message)));
  byId('pollen-alarm-test-btn').addEventListener('click', async () => {
    setStatus('Der Test wird gesendet …');
    try {
      await sendTest();
      setStatus('Test gesendet.');
    } catch (err) {
      setStatus(`Der Test hat nicht geklappt: ${err.message}`);
    }
  });
  window.addEventListener('bestweather:pollen-planned', () => renderPollenAlarm());
}
