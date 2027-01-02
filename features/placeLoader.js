/**
 * BEST WEATHER — Laden eines Ortes
 *
 * Ein Wechsel des Ortes leert zuerst alle Werte: Die App zeigt nie Zahlen eines Ortes unter dem Namen
 * eines anderen. Danach kommen gespeicherte Daten dieses Ortes, dann die Vorhersage, dann alles Weitere.
 * Als Stand gilt immer der wirkliche Abruf beim Wetterdienst.
 */

import { ModalManager } from '../core/modalManager.js';
import { state } from '../core/state.js';
import { currentValues } from '../core/conditions.js';
import { isSamePlace, validateLocation } from '../core/contracts.js';
import { airQualityAt, fetchAirQuality } from '../core/airQuality.js';
import { holdPage } from '../core/holdPage.js';
import { applyLocalTemperature, loadLocalTemperature } from '../core/localTemperature.js';
import { fetchNearbyMeasurement } from '../core/measurements.js';
import { describePlaceWeather, loadAlpineSources, loadPlaceForecast } from '../core/placeWeather.js';
import { fetchRainRadar } from '../core/rainRadar.js';
import { rememberForecast, rememberMeasurement } from '../core/verification.js';
import { getNativeNetworkOnline, isNativeIosApp, isNativeNetworkOnline } from '../core/nativeBridge.js';
import { IS_IOS_TARGET, LEARNS_LOCAL_TEMPERATURE } from '../core/platformFeatures.js';
import { toLocationDateKey } from '../core/timeUtils.js';
import { announceWeatherUpdate } from '../core/weatherUpdates.js';
import { AlpineStorage } from '../storage.js';
import { renderAirQualityCard } from './airQualityCard.js';
import { hideLoading, renderConnectionStatus, showLoading } from './connectionStatus.js';
import { renderHero, updateHeaderOfflineIndicator, updateLocationHeaderUI } from './hero.js';
import { renderHourlySlider } from './hourlyStrip.js';
import { renderExpertSection, renderOverviewTab } from './overview.js';
import { renderDetailsTab } from './details.js';
import { renderFavoritesTab } from './favorites.js';
import { updateGeoRoutingNetworks } from './networks.js';
import { hideOfflineUse, renderOfflineUse } from './offlineUse.js';
import { renderVerificationDashboard } from './verificationUI.js';
import { updateNavigationWarningBadges } from './warnings.js';
import { ensureFreshMapRadar, updateMapLocation } from './lazyTabs.js';

const MINUTE = 60 * 1000;
/** Ab diesem Alter wird im Hintergrund neu geladen; so lange gilt auch der Zwischenspeicher. */
const REFRESH_AFTER_MS = 60 * MINUTE;
const RETRY_AFTER_FAILURE_MS = 5 * MINUTE;
const RERENDER_EVERY_MS = 15 * MINUTE;
const RADAR_EVERY_MS = 5 * MINUTE;
/** Gespeicherte Daten eines Nachbarorts helfen offline nur, wenn er nah und ähnlich hoch liegt. */
const NEARBY_KM = 10;
const NEARBY_HEIGHT_M = 200;

/** So lange wartet die erste Anzeige auf die an Messungen angepasste Temperatur, damit die Zahl nicht gleich wieder springt. */
const WAIT_FOR_LEARNING_MS = 1500;
const LEARNING_TIMEOUT_MS = 10000;

let activeRequest = null;
let nextAttemptAt = 0;
let lastRenderAt = 0;
let lastRadarAt = 0;
let onPlaceChanged = () => {};

/** Angaben der Dienste neben der Vorhersage; alles Abgeleitete entsteht daraus erst beim Anzeigen. */
const NO_SOURCES = { isComplete: false, terrain: null, foehn: null, bulletin: null, stations: null };

const isOffline = () => (typeof navigator !== 'undefined' && navigator.onLine === false) || isNativeNetworkOnline() === false;

/** Ergebnis eines Abrufs oder null, wenn er länger dauert; er läuft dann weiter. */
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, ms, null); })]);

/** @param {{ onNewPlace?: () => void }} [options] */
export function initPlaceLoader({ onNewPlace } = {}) {
  if (onNewPlace) onPlaceChanged = onNewPlace;
  setupConnectionOverlay();
  setupConnectivity();
  setupFreshnessChecks();
}

// --- Anzeige -------------------------------------------------------------------------------

/** Rechnet alles, was sich aus den Angaben der Dienste ergibt, auf die aktuelle Uhrzeit; false, wenn sie nicht bis heute reichen. */
function syncToNow() {
  const weather = state.weatherData;
  const current = currentValues(weather);
  if (!current) return false;
  weather.current = current;
  state.microData = describePlaceWeather(state.currentLocation, { ...state.sources, weatherData: weather });
  state.airQuality = airQualityAt(state.airQuality, { profile: state.pollenProfile, weatherHourly: weather.hourly });
  return true;
}

function renderPlace() {
  if (!syncToNow()) {
    // Die gespeicherte Vorhersage reicht nicht bis heute
    showNoData(state.currentLocation, state.isOfflineMode ? 'offline' : 'error');
    return;
  }
  lastRenderAt = Date.now();
  document.body.classList.remove('has-no-weather');
  holdPage(() => {
    renderOverviewTab();
    renderExpertSection();
    renderAirQualityCard();
    renderVerificationDashboard();
    renderDetailsTab();
    renderFavoritesTab();
  });
  updateNavigationWarningBadges();
  updateGeoRoutingNetworks();
}

/** Zeichnet den geöffneten Ort neu, etwa nach einer geänderten Einstellung. */
export function refreshPlaceView() {
  if (state.weatherData) renderPlace();
}

/** Leert alle Werte des bisherigen Ortes und blendet ab, was ohne Wetterdaten nichts zeigen kann. */
function clearPlaceData(message) {
  Object.assign(state, {
    weatherData: null, sources: NO_SOURCES, microData: null, multiModel: null, airQuality: null, measurement: null, rainRadar: null, offlineMeta: null,
    lastWeatherLoadedAt: 0
  });
  document.body.classList.add('has-no-weather');
  for (const id of ['hero-current-temp', 'hero-weather-icon', 'hero-measurement']) document.getElementById(id)?.replaceChildren();
  for (const id of ['hero-temp-max', 'hero-temp-min', 'hero-temp-apparent']) setText(id, '–');
  document.getElementById('hero-hazard-alert')?.style.setProperty('display', 'none');
  setText('hero-condition-text', message);
  hideOfflineUse();
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

// --- Laden ---------------------------------------------------------------------------------

async function findStoredWeather(place, allowNearby) {
  const own = await AlpineStorage.getPlaceWeather(place);
  if (own) return { entry: own, nearby: null };
  const near = allowNearby && Number.isFinite(place.elevation) ? await AlpineStorage.findPlaceWeatherNear(place, NEARBY_KM) : null;
  if (!near || !(Math.abs((near.entry.loc.elevation ?? NaN) - place.elevation) <= NEARBY_HEIGHT_M)) return null;
  return { entry: near.entry, nearby: { name: near.entry.loc.name, distanceKm: Math.round(near.distanceKm) } };
}

function applyStored({ entry, nearby }) {
  const { weatherData, terrain, foehn, bulletin, stations, airQuality, timestamp } = entry;
  // Lawinenbericht, Schneestationen und Gelände gelten nur für genau den Ort, zu dem sie geladen wurden
  const sources = { ...NO_SOURCES, isComplete: true, foehn, ...(nearby ? {} : { terrain, bulletin, stations }) };
  Object.assign(state, { weatherData, sources, airQuality, lastWeatherLoadedAt: timestamp, offlineMeta: { fetchedAt: timestamp, nearby } });
  renderOfflineUse();
}

/**
 * Lädt einen Ort und zeigt ihn an.
 * @returns {Promise<{ ok: boolean, aborted?: boolean, offline?: boolean, stale?: boolean, usedCache?: boolean, isRateLimit?: boolean }>}
 */
export async function loadLocation(loc, { forceRefresh = false } = {}) {
  const place = validateLocation(loc);
  const isNewPlace = !isSamePlace(state.currentLocation, place);
  activeRequest?.abort();
  const request = new AbortController();
  activeRequest = request;
  const isCurrent = () => activeRequest === request;

  const offline = isOffline();
  const isOtherView = Boolean(state.currentLocation?.isMountain) !== place.isMountain;
  state.currentLocation = place;
  state.isOfflineMode = offline;
  if (isNewPlace) {
    onPlaceChanged();
    clearPlaceData('Wird geladen …');
  }
  updateLocationHeaderUI();
  updateGeoRoutingNetworks();
  updateMapLocation();
  if (state.activeTab === 'tab-map') ensureFreshMapRadar(forceRefresh);

  if (state.weatherData) {
    if (isOtherView) renderPlace();
  } else {
    const stored = await findStoredWeather(place, offline);
    if (!isCurrent()) return { ok: false, aborted: true };
    if (stored) {
      applyStored(stored);
      renderPlace();
      updateLocationHeaderUI();
    }
  }

  if (offline) {
    hideLoading();
    if (!state.weatherData) showNoData(place, 'offline');
    return { ok: Boolean(state.weatherData), offline: true, usedCache: Boolean(state.weatherData) };
  }

  showLoading(20);
  const options = { signal: request.signal, forceRefresh };
  // Unabhängig von der Vorhersage und deshalb gleich mit angefordert
  const measuring = fetchNearbyMeasurement(place, options).catch(() => null);
  const learning = LEARNS_LOCAL_TEMPERATURE ? measuring.then((measured) => loadLocalTemperature(place, measured, options)).catch((err) => {
    if (err?.name !== 'AbortError') console.warn('Temperatur nicht an Messungen angepasst:', err?.message || err);
    return null;
  }) : Promise.resolve(null);
  const forecast = loadPlaceForecast(place, options);
  const extras = Promise.all([
    fetchAirQuality(place, { ...options, profile: state.pollenProfile, forecast }).catch(() => null),
    measuring,
    loadAlpineSources(place, options).catch(() => null)
  ]);
  // Das Radar trifft meist vor der Vorhersage ein, darf sie aber nie aufhalten
  const radar = refreshRainRadar({ signal: request.signal });

  try {
    const { terrain, weatherData: fromService } = await forecast;
    // Ein gespeicherter Stand bleibt, wie er ist: Die Anpassung gehört zum heutigen Lauf der Modelle
    const canLearn = !fromService._stale && !fromService._provider;
    let weatherData = applyLocalTemperature(fromService, canLearn ? await within(learning, WAIT_FOR_LEARNING_MS) : null);
    if (!isCurrent()) return { ok: false, aborted: true };
    // Fehlt die Höhe des Ortes, gilt die Geländehöhe, mit der der Wetterdienst gerechnet hat
    if (place.elevation === null && Number.isFinite(weatherData.elevation)) place.elevation = Math.round(weatherData.elevation);
    Object.assign(state, {
      weatherData, sources: { ...state.sources, terrain: terrain || state.sources.terrain }, lastWeatherLoadedAt: weatherData._fetchedAt, isOfflineMode: false, offlineMeta: null
    });
    nextAttemptAt = weatherData._stale ? Date.now() + RETRY_AFTER_FAILURE_MS : 0;
    hideConnectionErrorOverlay();
    updateLocationHeaderUI();
    renderPlace();
    showLoading(75);

    const [[airQuality, measurement, alpine], adjustment] = await Promise.all([extras, canLearn && !weatherData._local ? within(learning, LEARNING_TIMEOUT_MS) : null, radar]);
    if (!isCurrent()) return { ok: false, aborted: true };
    if (adjustment) weatherData = applyLocalTemperature(fromService, adjustment);
    Object.assign(state, { weatherData, airQuality, measurement, sources: { ...NO_SOURCES, ...alpine, terrain: state.sources.terrain, isComplete: true } });
    if (!weatherData._stale) {
      rememberForecast(place, weatherData);
      AlpineStorage.savePlaceWeather({ loc: place, timestamp: weatherData._fetchedAt, weatherData, ...state.sources, airQuality }).then(renderOfflineUse);
    }
    rememberMeasurement(place, measurement);
    renderPlace();
    announceWeatherUpdate({ weatherData: state.weatherData, location: place });
    hideLoading();
    return { ok: true, stale: Boolean(weatherData._stale) };
  } catch (err) {
    if (err?.name === 'AbortError' || !isCurrent()) return { ok: false, aborted: true };
    console.error('Wetter nicht geladen:', err);
    hideLoading();
    nextAttemptAt = Date.now() + Math.max(RETRY_AFTER_FAILURE_MS, Number(err?.retryAfterMs) || 0);
    const isRateLimit = err?.status === 429;
    if (state.weatherData) {
      // Die gespeicherten Werte dieses Ortes bleiben stehen, ihr Stand wird ausdrücklich genannt
      state.weatherData._stale = true;
      updateLocationHeaderUI();
      return { ok: false, usedCache: true, isRateLimit };
    }
    const stored = await findStoredWeather(place, true);
    if (!isCurrent()) return { ok: false, aborted: true };
    if (stored) {
      applyStored(stored);
      state.weatherData._stale = true;
      renderPlace();
      updateLocationHeaderUI();
      return { ok: false, usedCache: true, isRateLimit };
    }
    showNoData(place, isRateLimit ? 'limit' : 'error', err);
    return { ok: false, usedCache: false, isRateLimit };
  }
}

/**
 * Regenradar für genau diesen Ort; fällt es aus, gilt die Vorhersage des Modells.
 * @param {{ signal?: AbortSignal, render?: boolean }} [options]
 */
async function refreshRainRadar({ signal, render = false } = {}) {
  const place = state.currentLocation;
  lastRadarAt = Date.now();
  const radar = await fetchRainRadar(place, { signal }).catch(() => null);
  if (signal?.aborted || !isSamePlace(place, state.currentLocation)) return;
  state.rainRadar = radar;
  if (!render || !state.weatherData) return;
  holdPage(() => {
    renderHero(state.weatherData);
    renderHourlySlider();
  });
}

// --- Keine Daten ---------------------------------------------------------------------------

function showNoData(place, reason, err) {
  clearPlaceData('Keine Wetterdaten');
  updateLocationHeaderUI();
  const minutes = Math.ceil((Number(err?.retryAfterMs) || 0) / MINUTE);
  const texts = {
    offline: { badge: 'Keine Verbindung', desc: `Für „${place.name}“ sind keine Daten gespeichert. Sobald wieder Empfang besteht, lädt die App sie von selbst.` },
    limit: { badge: 'Wetterdienst macht Pause', desc: `Der Wetterdienst nimmt gerade keine weiteren Anfragen an.${minutes ? ` In etwa ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} geht es weiter.` : ''}` },
    error: { badge: 'Dienst nicht erreichbar', desc: `Für „${place.name}“ konnten keine Wetterdaten geladen werden. Bitte prüfe den Empfang und versuche es erneut.` }
  };
  showConnectionErrorOverlay({ ...texts[reason], title: 'Keine Wetterdaten' });
}

function hideConnectionErrorOverlay() {
  const overlay = document.getElementById('connection-error-overlay');
  if (!overlay) return;
  overlay.style.display = 'none';
  ModalManager.close(overlay);
}

function showConnectionErrorOverlay({ badge, title, desc }) {
  setText('ceo-badge', badge);
  setText('ceo-title', title);
  setText('ceo-desc', desc);
  const overlay = document.getElementById('connection-error-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  ModalManager.open(overlay, { onClose: hideConnectionErrorOverlay, initialFocus: document.getElementById('ceo-retry-btn') });
}

function setupConnectionOverlay() {
  const retry = /** @type {HTMLButtonElement | null} */ (document.getElementById('ceo-retry-btn'));
  retry?.addEventListener('click', async () => {
    retry.disabled = true;
    try {
      await loadLocation(state.currentLocation, { forceRefresh: true });
    } finally {
      retry.disabled = false;
    }
  });
  document.getElementById('ceo-dismiss-btn')?.addEventListener('click', hideConnectionErrorOverlay);
  document.getElementById('connection-error-overlay')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) hideConnectionErrorOverlay();
  });
}

// --- Verbindung und Aktualität ----------------------------------------------------------------

function setOfflineMode(offline) {
  const wasOffline = state.isOfflineMode;
  state.isOfflineMode = offline;
  updateHeaderOfflineIndicator();
  renderConnectionStatus();
  renderOfflineUse();
  if (wasOffline && !offline) loadLocation(state.currentLocation);
}

/** Fragt nur nach, wenn es einen Anlass gibt (Rückkehr zur App, Netzwechsel), nicht im Dauertakt. */
async function checkConnectivity() {
  if (isOffline()) return setOfflineMode(true);
  if (isNativeIosApp()) return setOfflineMode((await getNativeNetworkOnline()) === false);
  if (IS_IOS_TARGET || !state.isOfflineMode) return undefined;
  try {
    const res = await fetch(`./version.json?netcheck=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    return setOfflineMode(!res.ok);
  } catch (_) {
    return setOfflineMode(true);
  }
}

function setupConnectivity() {
  for (const event of ['online', 'bw:networkStatus']) window.addEventListener(event, checkConnectivity);
  window.addEventListener('offline', () => setOfflineMode(true));
  window.addEventListener('focus', checkConnectivity);
  if (isOffline()) setOfflineMode(true);
}

/** Lädt nach einer Stunde oder nach Mitternacht am Ort neu und rückt die Anzeige alle 15 Minuten auf jetzt. */
function checkFreshness({ force = false } = {}) {
  const weather = state.weatherData;
  if (!weather || state.isOfflineMode) return undefined;
  const now = Date.now();
  const firstDay = String(weather.daily?.time?.[0] || '').slice(0, 10);
  const isNewDay = Boolean(firstDay) && firstDay < toLocationDateKey(now, weather.utc_offset_seconds);
  const isOld = now - state.lastWeatherLoadedAt >= REFRESH_AFTER_MS;
  if ((isNewDay || isOld || weather._stale) && (force || now >= nextAttemptAt)) {
    nextAttemptAt = now + RETRY_AFTER_FAILURE_MS;
    return loadLocation(state.currentLocation, { forceRefresh: isNewDay });
  }
  if (now - lastRadarAt >= RADAR_EVERY_MS) refreshRainRadar({ render: true });
  if (now - lastRenderAt >= RERENDER_EVERY_MS) renderPlace();
  return undefined;
}

function setupFreshnessChecks() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    checkConnectivity();
    checkFreshness();
  });
  window.addEventListener('pageshow', () => checkFreshness());
  window.addEventListener('online', () => checkFreshness({ force: true }));
  setInterval(() => { if (!document.hidden) checkFreshness(); }, MINUTE);
}
