/**
 * BEST WEATHER — Live Activities & Dynamic Island (iOS 16.1+)
 *
 * Steuert die vier Modi (Regen-Countdown, Unwetter-Wächter, Aktive Tour im Zeitplan-Modus, Bestes Zeitfenster),
 * syncs Einstellungen an die iOS-App und verarbeitet Deep-Links beim Antippen (`bw:openDeepLink`).
 * Im Browser außerhalb der iOS-App bleiben alle Bedienelemente verborgen.
 */

import {
  LIVE_ACTIVITY_MODES,
  buildRainActivity,
  buildTourActivity,
  buildWarningActivity,
  buildWindowActivity,
  shouldSendActivityUpdate
} from '../core/liveActivity.js';
import {
  endNativeLiveActivity,
  getNativeLiveActivityStatus,
  isNativeIosApp,
  startNativeLiveActivity,
  syncNativeLiveActivityPrefs,
  updateNativeLiveActivity
} from '../core/nativeBridge.js';
import { showNotice } from '../core/notice.js';
import { state } from '../core/state.js';
import { locationTimeMs } from '../core/timeUtils.js';
import { onWeatherUpdated } from '../core/weatherUpdates.js';
import { AlpineStorage } from '../storage.js';
import { openEmergency } from './emergency.js';
import { switchTab } from './navigation.js';
import { getCurrentWarnings, openWarningsModal } from './warnings.js';

const PREFS_KEY = 'bw_live_activity_prefs';
const DISMISS_KEY = 'bw_live_activity_dismissed';
const DISMISS_COOLDOWN_MS = 60 * 60 * 1000;

const DEFAULT_PREFS = Object.freeze({
  rainMode: 'manual',     // 'off' | 'manual' | 'auto'
  warningMode: 'orange',  // 'off' | 'red' | 'orange'
  tourEnabled: true
});

/** @type {{ rainMode: string, warningMode: string, tourEnabled: boolean }} */
let prefs = { ...DEFAULT_PREFS };
/** @type {Record<string, any>} */
const lastStates = {};
let statusInfo = { supported: false, pushToStartSupported: false, enabled: false };
let lastWindowSpec = null;

function loadPrefs() {
  const stored = AlpineStorage.safeGetItem(PREFS_KEY, null);
  prefs = { ...DEFAULT_PREFS, ...(stored && typeof stored === 'object' ? stored : {}) };
  if (!['off', 'manual', 'auto'].includes(prefs.rainMode)) prefs.rainMode = DEFAULT_PREFS.rainMode;
  if (!['off', 'red', 'orange'].includes(prefs.warningMode)) prefs.warningMode = DEFAULT_PREFS.warningMode;
  prefs.tourEnabled = Boolean(prefs.tourEnabled);
}

function savePrefs() {
  AlpineStorage.safeSetItem(PREFS_KEY, prefs);
  syncNativeLiveActivityPrefs(prefs);
}

function isCoolingDown(mode) {
  const map = AlpineStorage.safeGetItem(DISMISS_KEY, {}) || {};
  const at = Number(map[mode] || 0);
  return at > 0 && Date.now() - at < DISMISS_COOLDOWN_MS;
}

export function rememberWindowCandidate(spec) {
  lastWindowSpec = spec || null;
}

export const isLiveActivitiesAvailable = () => Boolean(isNativeIosApp() && statusInfo.supported);

async function applyActivity(activity, { manual = false } = {}) {
  if (!activity) return false;
  const mode = activity.attributes.mode;
  const prev = lastStates[mode] || null;
  if (prev) {
    if (!manual && !shouldSendActivityUpdate(prev, activity.contentState)) return true;
    const res = await updateNativeLiveActivity({
      mode,
      contentState: activity.contentState,
      relevanceScore: activity.relevanceScore,
      staleDateMs: activity.staleDateMs
    });
    if (res?.ok) {
      lastStates[mode] = activity.contentState;
      return true;
    }
    return false;
  }
  if (!manual && (activity.suppressAtNight || isCoolingDown(mode))) return false;
  const res = await startNativeLiveActivity({
    attributes: activity.attributes,
    contentState: activity.contentState,
    relevanceScore: activity.relevanceScore,
    staleDateMs: activity.staleDateMs
  });
  if (res?.ok) {
    lastStates[mode] = activity.contentState;
    return true;
  }
  if (manual) showNotice(res?.error || 'Live Activities sind auf diesem Gerät derzeit ausgeschaltet.', { isError: true });
  return false;
}

async function stopMode(mode) {
  if (!lastStates[mode]) return;
  delete lastStates[mode];
  await endNativeLiveActivity(mode);
}

export async function pinRainActivity() {
  if (!isNativeIosApp()) return;
  const activity = buildRainActivity({
    place: state.currentLocation,
    weather: state.weatherData,
    radar: state.rainRadar,
    nowMs: Date.now(),
    loadedMs: state.rainRadar?.runMs || Date.now()
  });
  if (!activity) {
    showNotice('Gerade ist kein Regen in Sicht, den man verfolgen könnte.');
    return;
  }
  const ok = await applyActivity(activity, { manual: true });
  if (ok) showNotice('Regen-Countdown läuft auf dem Sperrbildschirm und in der Dynamic Island.');
}

export async function pinWindowActivity() {
  if (!isNativeIosApp() || !lastWindowSpec) return;
  const activity = buildWindowActivity({ ...lastWindowSpec, nowMs: Date.now(), unit: state.unit });
  if (!activity) {
    showNotice('Dieses Zeitfenster ist schon vorbei.');
    return;
  }
  const ok = await applyActivity(activity, { manual: true });
  if (ok) showNotice('Zeitfenster ist auf dem Sperrbildschirm angepinnt.');
}

export async function pinTourActivity() {
  if (!isNativeIosApp() || !state.sports?.track || !state.sports?.tour) return;
  if (!prefs.tourEnabled) {
    showNotice('Aktiviere „Aktive Tour“ unter Einstellungen › Mitteilungen.');
    return;
  }
  const offset = state.weatherData?.utc_offset_seconds || 0;
  const trafficEl = document.getElementById('outdoor-light-card');
  const trafficColor = trafficEl?.dataset.color || 'green';
  const activity = buildTourActivity({
    track: state.sports.track,
    tour: state.sports.tour,
    avalanche: state.sports.avalanche,
    nowMs: Date.now(),
    offsetSec: offset,
    unit: state.unit,
    trafficColor
  });
  if (!activity) {
    showNotice('Diese Tour liegt schon in der Vergangenheit.');
    return;
  }
  const ok = await applyActivity(activity, { manual: true });
  if (ok) showNotice('Tour-Begleitung läuft im akkuschonenden Zeitplan-Modus.');
}

/** Aktualisiert laufende Live Activities und startet bei Automatik-Optionen passende Warn-/Regen-Karten. */
async function syncFromWeather() {
  if (!isNativeIosApp() || !statusInfo.supported) return;
  const nowMs = Date.now();
  const offset = state.weatherData?.utc_offset_seconds || 0;

  // 1. Unwetter & amtliche Warnungen
  if (prefs.warningMode !== 'off') {
    const warningsResult = getCurrentWarnings();
    const minLevel = prefs.warningMode === 'red' ? 3 : 2;
    const warnActivity = buildWarningActivity({ place: state.currentLocation, result: warningsResult, nowMs, offsetSec: offset });
    if (warnActivity && warnActivity.contentState.level >= minLevel) {
      await applyActivity(warnActivity);
    } else if (lastStates[LIVE_ACTIVITY_MODES.warning]) {
      await stopMode(LIVE_ACTIVITY_MODES.warning);
    }
  } else if (lastStates[LIVE_ACTIVITY_MODES.warning]) {
    await stopMode(LIVE_ACTIVITY_MODES.warning);
  }

  // 2. Regen-Countdown (nur aktualisieren, wenn schon läuft — Auto-Start nur bei rainMode === 'auto')
  if (prefs.rainMode === 'auto' || lastStates[LIVE_ACTIVITY_MODES.rain]) {
    const rainActivity = buildRainActivity({
      place: state.currentLocation,
      weather: state.weatherData,
      radar: state.rainRadar,
      nowMs,
      loadedMs: state.rainRadar?.runMs || nowMs,
      allowEnded: Boolean(lastStates[LIVE_ACTIVITY_MODES.rain])
    });
    if (rainActivity) {
      await applyActivity(rainActivity);
      if (rainActivity.contentState.phase === 'ended') delete lastStates[LIVE_ACTIVITY_MODES.rain];
    } else if (lastStates[LIVE_ACTIVITY_MODES.rain]) {
      await stopMode(LIVE_ACTIVITY_MODES.rain);
    }
  }

  // 3. Laufendes Zeitfenster-Pin
  if (lastStates[LIVE_ACTIVITY_MODES.window] && lastWindowSpec) {
    const winActivity = buildWindowActivity({ ...lastWindowSpec, nowMs, unit: state.unit });
    if (winActivity) await applyActivity(winActivity);
    else await stopMode(LIVE_ACTIVITY_MODES.window);
  }
}

function handleDeepLink(target) {
  const path = String(target || '').replace(/^bestweather:\/\//, '').replace(/^\/+/, '');
  if (!path) return;
  if (path === 'warnungen') {
    const res = getCurrentWarnings();
    if (res) openWarningsModal(res);
    else switchTab('tab-overview');
  } else if (path === 'karte/precip' || path === 'karte') {
    switchTab('tab-map');
    const btn = document.querySelector('.map-overlay-btn[data-overlay="precip"]');
    if (btn instanceof HTMLElement) btn.click();
  } else if (path === 'sport') {
    switchTab('tab-sports');
  } else if (path === 'notruf') {
    openEmergency();
  } else {
    switchTab('tab-overview');
  }
}

function revealControls() {
  const card = document.getElementById('notif-section-live-activities');
  if (card) card.hidden = false;
  const tourBtn = document.getElementById('sports-live-btn');
  if (tourBtn) tourBtn.hidden = !prefs.tourEnabled;
  const autoOpt = /** @type {HTMLOptionElement | null} */ (document.querySelector('#la-rain-mode option[value="auto"]'));
  if (autoOpt) autoOpt.disabled = !statusInfo.pushToStartSupported;
}

function renderSettingsCard() {
  const rainSel = /** @type {HTMLSelectElement | null} */ (document.getElementById('la-rain-mode'));
  const warnSel = /** @type {HTMLSelectElement | null} */ (document.getElementById('la-warning-mode'));
  const tourChk = /** @type {HTMLInputElement | null} */ (document.getElementById('la-tour-toggle'));
  const note = document.getElementById('la-status-note');
  if (rainSel) rainSel.value = prefs.rainMode;
  if (warnSel) warnSel.value = prefs.warningMode;
  if (tourChk) tourChk.checked = prefs.tourEnabled;
  if (note) {
    if (!statusInfo.supported) {
      note.textContent = 'Live Activities benötigen iOS 16.1 oder neuer.';
    } else if (!statusInfo.enabled) {
      note.textContent = 'In den iOS-Einstellungen unter Best Weather › Live Activities deaktiviert.';
    } else {
      note.textContent = statusInfo.pushToStartSupported
        ? 'Bereit. Kein Dauer-GPS — für automatische Starts wird dein Ort auf ca. 1 km gerundet.'
        : 'Bereit für manuelle Starts (ab iOS 17.2 zusätzlich automatischer Start im Hintergrund).';
    }
  }
  const tourBtn = document.getElementById('sports-live-btn');
  if (tourBtn) tourBtn.hidden = !isNativeIosApp() || !prefs.tourEnabled;
}

function bindSettingsCard() {
  document.getElementById('la-rain-mode')?.addEventListener('change', (e) => {
    const val = /** @type {HTMLSelectElement} */ (e.target).value;
    prefs.rainMode = val === 'auto' && !statusInfo.pushToStartSupported ? 'manual' : val;
    if (prefs.rainMode === 'off') stopMode(LIVE_ACTIVITY_MODES.rain);
    savePrefs();
    renderSettingsCard();
  });
  document.getElementById('la-warning-mode')?.addEventListener('change', (e) => {
    prefs.warningMode = /** @type {HTMLSelectElement} */ (e.target).value;
    if (prefs.warningMode === 'off') stopMode(LIVE_ACTIVITY_MODES.warning);
    savePrefs();
    renderSettingsCard();
  });
  document.getElementById('la-tour-toggle')?.addEventListener('change', (e) => {
    prefs.tourEnabled = /** @type {HTMLInputElement} */ (e.target).checked;
    if (!prefs.tourEnabled) stopMode(LIVE_ACTIVITY_MODES.tour);
    savePrefs();
    renderSettingsCard();
  });
  document.getElementById('la-end-all-btn')?.addEventListener('click', async () => {
    Object.keys(lastStates).forEach((k) => { delete lastStates[k]; });
    await endNativeLiveActivity(null);
    showNotice('Alle aktiven Live Activities wurden beendet.');
  });
}

export function buildWindowSpecFromHours(hourly, best) {
  if (!hourly || !best) return null;
  const offset = state.weatherData?.utc_offset_seconds || 0;
  const startMs = locationTimeMs(hourly.time[best.start], offset);
  const endMs = locationTimeMs(hourly.time[best.end], offset);
  const pollen = state.pollenProfile.enabled && state.airQuality?.pollen?.personalMaxLevel >= 2 ? state.airQuality.pollen.selectedItems?.[0] : null;
  return {
    place: state.currentLocation,
    startMs,
    endMs,
    tempC: hourly.temperature_2m?.[best.start] ?? null,
    windKmh: hourly.wind_speed_10m?.[best.start] ?? null,
    pollenText: pollen ? `${pollen.name}: ${pollen.label}` : '',
    offsetSec: offset
  };
}

export async function setupLiveActivities() {
  if (!isNativeIosApp()) return;
  loadPrefs();
  bindSettingsCard();
  window.addEventListener('bw:openDeepLink', (/** @type {CustomEvent} */ e) => handleDeepLink(e.detail?.target));
  window.addEventListener('bw:liveActivityDismissed', (e) => {
    const mode = /** @type {CustomEvent} */ (e).detail?.mode;
    if (!mode) return;
    delete lastStates[mode];
    const map = AlpineStorage.safeGetItem(DISMISS_KEY, {}) || {};
    map[mode] = Date.now();
    AlpineStorage.safeSetItem(DISMISS_KEY, map);
  });
  document.getElementById('sports-live-btn')?.addEventListener('click', pinTourActivity);
  onWeatherUpdated(() => { syncFromWeather().catch((err) => console.warn('Live Activity Update:', err?.message || err)); });

  const info = await getNativeLiveActivityStatus();
  if (info && typeof info === 'object') statusInfo = { ...statusInfo, ...info };
  revealControls();
  renderSettingsCard();
  syncNativeLiveActivityPrefs(prefs);
}
