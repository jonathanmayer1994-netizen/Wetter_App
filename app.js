/**
 * BEST WEATHER — Ultra-High Precision Alpine Weather Platform
 * Modular Enterprise Orchestrator (< 200 lines, Domain-Driven Architecture)
 */

import { state } from './core/state.js';
import { dispatcher, ACTIONS } from './core/dispatcher.js';
import { MicroEngine } from './microEngine.js';
import { BackgroundCanvasEngine } from './core/backgroundCanvas.js';
import { WeatherTourCache } from './core/weatherTourCache.js';
import { downloadOfflineTourPack, getOfflinePackSummary, clearAllOfflinePacks } from './core/offlinePackManager.js';

import { validateLocation } from './core/contracts.js';
import { getLocalDateKey } from './httpClient.js';

// Domain Feature Modules (Task 1a)
import { setupLocationTypeToggle, updateLocationHeaderUI, updateHeaderOfflineIndicator, updateAlpineSkyIllumination, renderOverviewTab, setupExpertModeToggle, renderMultiModelComparison, renderAirQualityAndUV, setupMeteogramControls, openDayDetailModal, convertTemp, setupHourlyGranularityToggle, getTodayDailyIndex } from './features/overview.js';
import { setupWallSelector, setupAltitudeSlider, setupMountainControls, setupWebcamModal, renderAdaptiveTab2 } from './features/mountain.js';
import { initLeafletMap, stopRadarAnimation, stopWindCanvas, resumeWindCanvasIfActive, updateMapLocation, updatePointWeatherCard, updateWeatherOverlay, enterMobileMapFullscreen, exitMobileMapFullscreen, ensureFreshMapRadar } from './features/map.js';
import { setupGPXInspector, setupSportsTab, initSportsTour } from './features/sports.js';
import { setupSearch, setupSpotlightAndQuickGps, updateNavigationWarningBadges, selectExactLocation, initSearchHandlers, triggerExactGps } from './features/search.js';
import { setupFavorites, updateFavStarUI, renderFavoritesTab, initFavoritesHandlers, toggleFavoriteLocation, persistFavorites } from './features/favorites.js';
import { setupSourcesQuickNav, updateGeoRoutingNetworks } from './features/networks.js';
import { ActualEngine } from './core/actualEngine.js';
import { renderVerificationDashboard, setupVerificationUI, initVerificationHandlers } from './features/verificationUI.js';
import { initBentoSheets } from './features/bentoSheets.js';
import { initPullToRefresh } from './features/pullToRefresh.js';
import { AlpineStorage } from './storage.js';
import { isNativeIosApp, getNativeNetworkOnline, isNativeNetworkOnline, onNativeNetworkChange } from './core/nativeBridge.js';
import { IS_IOS_TARGET } from './core/platformFeatures.js';
import { initScrollOptimizer } from './core/scrollOptimizer.js';
import { initPostureBridge } from './core/layout/postureBridge.js';
import { initNativeNavSync, pushNativeNavState } from './core/layout/nativeNavSync.js';
import { initCockpitPreview } from './core/layout/cockpitPreview.js';
import { initNotifications, openNotificationModal } from './features/notifications.js';
import { TelemetryEngine } from './core/telemetryEngine.js';
import { analyzePollenSeries, normalizePollenProfile, ALL_POLLEN_KEYS } from './core/pollenEngine.js';

// Global Error Boundaries (prevents silent unhandled crashes in production)
if (typeof window !== 'undefined' && !window.__bwErrorBoundaryBound) {
  window.__bwErrorBoundaryBound = true;
  window.addEventListener('error', (ev) => {
    console.error('[BestWeather ErrorBoundary]', ev?.message || ev?.error || ev);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const msg = ev?.reason?.message || String(ev?.reason || '');
    if (msg && !/AbortError/i.test(msg)) {
      console.error('[BestWeather UnhandledRejection]', ev?.reason || ev);
    }
  });
}

// Central Dispatcher Event Bus Subscriptions
export function setupDispatcherSubscriptions() {
  dispatcher.on(ACTIONS.LOCATION_SELECT, (targetLoc) => {
    if (targetLoc) loadLocation(targetLoc);
  });
  dispatcher.on(ACTIONS.TAB_SWITCH, (targetTab) => {
    if (targetTab) switchTab(targetTab);
  });
}

// =============================================================================
// TEMPLATE-BASED ON-DEMAND MOUNTING / VIRTUAL HYDRATION (Task 2a)
// =============================================================================
export function hydrateTab(tabId) {
  const pane = document.getElementById(tabId);
  if (!pane || pane.dataset.hydrated === 'true') return;
  const tpl = pane.querySelector('template');
  if (tpl) {
    pane.replaceChildren(tpl.content.cloneNode(true));
    pane.dataset.hydrated = 'true';
    if (tabId === 'tab-networks') {
      setupSourcesQuickNav();
      updateGeoRoutingNetworks();
    }
  }
}

// =============================================================================
// TAB CONTROLLER & PAGE VISIBILITY
// =============================================================================
const tabScrollPositions = {};
const tabHorizontalScrolls = {};
const HORIZONTAL_SCROLL_SELECTOR = '.hourly-scroll-container, .favorites-tabs-strip, .settings-quick-nav, .modal-hourly-scroller';

export function switchTab(tabId, options = {}) {
  const prevTab = state.activeTab;
  const isTabChanged = prevTab !== tabId;
  const appLayoutEl = document.querySelector('.app-layout');

  // 1. Scroll- & Horizontal-Position des verlassenen Tabs sichern (vor display:none)
  if (isTabChanged && prevTab && prevTab !== 'tab-map') {
    tabScrollPositions[prevTab] = Math.max(0, window.scrollY || 0, appLayoutEl ? appLayoutEl.scrollTop : 0);
    const prevPane = document.getElementById(prevTab);
    if (prevPane) {
      const hPositions = [];
      prevPane.querySelectorAll(HORIZONTAL_SCROLL_SELECTOR).forEach((el, idx) => {
        if (el.scrollLeft > 0) {
          hPositions.push({ id: el.id || null, idx, left: el.scrollLeft });
        }
      });
      tabHorizontalScrolls[prevTab] = hPositions;
    }
  }

  if (prevTab && prevTab !== 'tab-map') {
    state.previousTab = prevTab;
  }
  state.activeTab = tabId;
  pushNativeNavState();
  document.querySelectorAll('.tab-btn, .mbn-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === tabId));

  // On-Demand Virtual Hydration (Task 2a)
  hydrateTab(tabId);

  if (tabId !== 'tab-map') {
    if (state.map?.radarPlaying) stopRadarAnimation();
    stopWindCanvas();
    exitMobileMapFullscreen();
  }

  // 2. Scrollposition des Ziel-Tabs erst NACH exitMobileMapFullscreen() wiederherstellen
  if (isTabChanged && tabId !== 'tab-map' && !options?.skipScrollRestore) {
    const targetY = tabScrollPositions[tabId] || 0;
    const restoreScroll = () => {
      if (state.activeTab !== tabId) return;
      if (appLayoutEl) appLayoutEl.scrollTop = targetY;
      window.scrollTo({ top: targetY, left: 0, behavior: 'instant' });
      const targetPane = document.getElementById(tabId);
      const hPositions = tabHorizontalScrolls[tabId];
      if (targetPane && Array.isArray(hPositions) && hPositions.length > 0) {
        const scrollers = targetPane.querySelectorAll(HORIZONTAL_SCROLL_SELECTOR);
        hPositions.forEach((item) => {
          const el = item.id ? document.getElementById(item.id) : scrollers[item.idx];
          if (el) el.scrollLeft = item.left;
        });
      }
    };
    restoreScroll();
    requestAnimationFrame(restoreScroll);
  } else if (!isTabChanged && tabId !== 'tab-map' && !options?.skipScrollRestore && options?.fromTabTap) {
    // Apple-natives Verhalten: Zweiter Tap auf den aktiven Tab scrollt sanft nach oben
    tabScrollPositions[tabId] = 0;
    if (appLayoutEl && appLayoutEl.scrollTop > 0) {
      appLayoutEl.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if ((window.scrollY || 0) > 0) {
      window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }
  }

  if (tabId === 'tab-sports') {
    if (!state.sports.initialized) {
      initSportsTour();
    }
    setTimeout(() => {
      if (state.sports.map) {
        state.sports.map.invalidateSize();
        if (state.sports.routeLine) {
          try {
            state.sports.map.fitBounds(state.sports.routeLine.getBounds(), { padding: [35, 35] });
          } catch (_) {}
        }
      }
    }, 150);
  }

  if (tabId === 'tab-map') {
    const isMobile = shouldUseMobileMapFullscreen();
    if (isMobile) {
      enterMobileMapFullscreen();
    }
    resumeWindCanvasIfActive();

    // Saubere Single-Pass Tab-Aktivierung (verhindert Mehrfach-Renders pro Tab-Wechsel)
    const token = (state._mapTabActivationToken = (state._mapTabActivationToken || 0) + 1);
    const runSingleMapSync = () => {
      if (state._mapTabActivationToken !== token || state.activeTab !== 'tab-map') return;
      if (state.map && state.map.instance) {
        state.map._suppressNextMoveEndRender = true;
        state.map.instance.invalidateSize({ animate: false });
        if (state.currentLocation && !state.map.inspectedPoint) {
          const c = state.map.instance.getCenter();
          if (!c || Math.hypot(c.lat - state.currentLocation.lat, c.lng - state.currentLocation.lon) > 0.002) {
            state.map.instance.panTo([state.currentLocation.lat, state.currentLocation.lon], { animate: false });
          }
        }
        state.map._suppressNextMoveEndRender = false;
        updateWeatherOverlay();
      }
    };

    requestAnimationFrame(() => {
      const mapEl = document.getElementById('interactive-map');
      const rect = mapEl ? mapEl.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        runSingleMapSync();
      } else {
        setTimeout(runSingleMapSync, 90);
      }
    });
  }
}

function shouldUseMobileMapFullscreen() {
  return (
    window.innerWidth <= 768 ||
    window.matchMedia('(max-width: 768px)').matches ||
    document.documentElement.dataset.deviceProfile === 'phone-landscape'
  );
}

export function setupTabs() {
  document.querySelectorAll('.tab-btn, .mbn-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.dataset.tab;
      switchTab(tabId, { fromTabTap: true });
    });
  });

  window.addEventListener('resize', () => {
    if (state.activeTab === 'tab-map') {
      const isMobile = shouldUseMobileMapFullscreen();
      if (isMobile && !document.body.classList.contains('mobile-map-fullscreen-active')) {
        enterMobileMapFullscreen();
      } else if (!isMobile && document.body.classList.contains('mobile-map-fullscreen-active')) {
        exitMobileMapFullscreen();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (state.canvasEngine) state.canvasEngine.pause();
      if (state.map?.radarPlaying) stopRadarAnimation();
      stopWindCanvas();
    } else {
      if (state.canvasEngine) state.canvasEngine.resume();
      checkFreshnessAndRollover('visibility');
      if (state.activeTab === 'tab-map' || document.body.classList.contains('mobile-map-fullscreen-active')) {
        ensureFreshMapRadar();
        resumeWindCanvasIfActive();
      }
    }
  });

  window.addEventListener('pageshow', () => {
    checkFreshnessAndRollover('pageshow');
    if (state.activeTab === 'tab-map' || document.body.classList.contains('mobile-map-fullscreen-active')) {
      ensureFreshMapRadar();
    }
  });

  window.addEventListener('focus', () => {
    checkFreshnessAndRollover('focus');
    if (state.activeTab === 'tab-map' || document.body.classList.contains('mobile-map-fullscreen-active')) {
      ensureFreshMapRadar();
    }
  });

  window.addEventListener('online', () => {
    checkFreshnessAndRollover('online');
  });

  setInterval(() => {
    if (!document.hidden) {
      checkFreshnessAndRollover('interval');
    }
  }, 60000);
}

// =============================================================================
// AUTOMATISCHER TAGESWECHSEL- & STALE-CACHE-CHECK (PWA RESUME / MITTERNACHT)
// =============================================================================
let _apiCooldownUntil = 0;
let lastAutoFreshnessCheckAt = 0;
let lastAutoRolloverAttemptAt = 0;

export function checkFreshnessAndRollover(reason = 'resume') {
  if (!state.currentLocation) return;

  const now = Date.now();
  if (now < _apiCooldownUntil) return;
  const targetOffsetSec = Number(state.weatherData?.utc_offset_seconds);
  const targetDateKey = (ts) => {
    if (Number.isFinite(targetOffsetSec)) {
      const shifted = new Date(ts + targetOffsetSec * 1000);
      return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
    }
    return getLocalDateKey(ts);
  };
  const todayKey = targetDateKey(now);
  const dailyFirstKey = state.weatherData?.daily?.time?.[0]
    ? String(state.weatherData.daily.time[0]).slice(0, 10)
    : '';
  const loadedDayKey = state.lastWeatherLoadedAt ? targetDateKey(state.lastWeatherLoadedAt) : (state.lastWeatherDayKey || '');

  const isDateRolledOver = Boolean(
    (dailyFirstKey && dailyFirstKey < todayKey) ||
    (loadedDayKey && loadedDayKey !== todayKey)
  );

  // Im Stale-/Tageswechsel-Fall Ansicht sofort auf das reale heutige Datum neu rendern
  if (isDateRolledOver && state.weatherData) {
    try {
      renderOverviewTab();
      renderAdaptiveTab2();
      renderFavoritesTab();
      updateNavigationWarningBadges();
    } catch (_) {}
  }

  // Bei Tageswechsel sofort ein Live-Refresh anstoßen (ohne 30-Min-Cache; bei Open-Meteo 429 greift BrightSky/MET Fallback)
  // solange das geladene Modell noch von gestern/früher stammt (4s Entprellung gegen Event-Stürme)
  if (isDateRolledOver) {
    ensureFreshMapRadar(true);
    if ((now - lastAutoRolloverAttemptAt) >= 4000) {
      lastAutoRolloverAttemptAt = now;
      lastAutoFreshnessCheckAt = now;
      return loadLocation(state.currentLocation, { forceRefresh: true });
    }
    return;
  }

  // Schutz vor Doppelauslösung bei gleichzeitigen Focus-/Visibility-Events
  if ((now - lastAutoFreshnessCheckAt) < 10000 && reason !== 'online') return;

  const ageMs = state.lastWeatherLoadedAt ? (now - state.lastWeatherLoadedAt) : Infinity;
  const staleThresholdMs = reason === 'interval' ? (30 * 60 * 1000) : (reason === 'online' ? (2 * 60 * 1000) : (20 * 60 * 1000));

  if (state.lastWeatherLoadedAt && ageMs >= staleThresholdMs) {
    lastAutoFreshnessCheckAt = now;
    return loadLocation(state.currentLocation, { forceRefresh: reason === 'online' });
  }
}

// =============================================================================
// CENTRAL LOCATION LOADER & WEATHER REFRESH (STATE-02: AbortController-Kaskade)
// =============================================================================
let activeLocationAbortController = null;
let activeLocationSequence = 0;
// Cooldown tracker moved above checkFreshnessAndRollover (prevents TDZ)
let lastRenderedFingerprint = '';

function buildWeatherRenderFingerprint(loc, weatherData, microData) {
  if (!loc || !weatherData) return '';
  const cur = weatherData.current || {};
  const d0 = weatherData.daily || {};
  const avLvl = microData?.avalancheReport?.dangerLevel ?? '';
  return [
    Number(loc.lat || 0).toFixed(3),
    Number(loc.lon || 0).toFixed(3),
    loc.isMountain ? '1' : '0',
    Math.round(Number(loc.elevation) || 0),
    cur.temperature_2m ?? '',
    cur.weather_code ?? '',
    d0.precipitation_sum?.[0] ?? '',
    d0.temperature_2m_max?.[0] ?? '',
    avLvl
  ].join('|');
}

function runSilentRerender(fn) {
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.add('is-silent-rerender');
  }
  try {
    fn();
  } finally {
    setTimeout(() => {
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.remove('is-silent-rerender');
      }
    }, 90);
  }
}

export async function loadLocation(loc, options = {}) {
  const validLoc = validateLocation(loc);
  const forceRefresh = Boolean(options?.forceRefresh);
  const prevLocation = state.currentLocation;
  const isNewPlace = Boolean(
    prevLocation &&
    (Math.abs((prevLocation.lat || 0) - validLoc.lat) > 0.005 ||
     Math.abs((prevLocation.lon || 0) - validLoc.lon) > 0.005)
  );
  if (isNewPlace) {
    Object.keys(tabScrollPositions).forEach(k => { delete tabScrollPositions[k]; });
    Object.keys(tabHorizontalScrolls).forEach(k => { delete tabHorizontalScrolls[k]; });
  }
  // Bricht laufende Vorhersage-Anfragen des vorherigen Standorts sofort ab & sichert Sequenz-Token
  if (activeLocationAbortController) {
    try { activeLocationAbortController.abort(); } catch (_) {}
  }
  activeLocationAbortController = new AbortController();
  const currentSeq = ++activeLocationSequence;

  state.currentLocation = validLoc;
  state.isOfflineMode = typeof navigator !== 'undefined' && navigator.onLine === false;
  state.offlineMeta = null;
  updateLocationHeaderUI();
  updateGeoRoutingNetworks();
  renderAdaptiveTab2();
  updateMapLocation();
  if (state.activeTab === 'tab-map' || forceRefresh) {
    ensureFreshMapRadar(forceRefresh);
  }

  // SÄULE 3: 0ms Warm Start & Instant Cache-Hydration (Stale-While-Revalidate)
  // Zeige SOFORT die zuletzt gespeicherten Daten dieses Standorts an, noch bevor das Netz anfragt!
  const locKey = `${validLoc.lat.toFixed(3)}_${validLoc.lon.toFixed(3)}`;
  const hasLiveWeatherAlready = Boolean(
    state.weatherData &&
    prevLocation &&
    Math.abs(prevLocation.lat - validLoc.lat) < 0.005 &&
    Math.abs(prevLocation.lon - validLoc.lon) < 0.005
  );

  if (!hasLiveWeatherAlready) {
    try {
      let cached = await WeatherTourCache.getCachedWeather(locKey, { strictMatch: true });
      let nearestInfo = null;
      if (!cached?.weatherData && state.isOfflineMode) {
        nearestInfo = await WeatherTourCache.findNearestCachedWeather(validLoc.lat, validLoc.lon, 25);
        if (nearestInfo?.entry?.weatherData) {
          cached = nearestInfo.entry;
        }
      }
      if (currentSeq !== activeLocationSequence) return { ok: false, aborted: true };
      if (cached?.weatherData) {
        state.weatherData = cached.weatherData;
        if (cached.microData) state.microData = { ...cached.microData, weatherRaw: cached.weatherData };
        if (cached.multiModel) state.multiModel = cached.multiModel;
        if (cached.airQuality) state.airQuality = cached.airQuality;
        if (cached.actualVerification) state.actualVerification = cached.actualVerification;
        state.lastWeatherLoadedAt = cached.timestamp || Date.now();
        state.lastWeatherDayKey = getLocalDateKey(state.lastWeatherLoadedAt);

        if (nearestInfo) {
          const baseElev = Number(cached.loc?.elevation) || 500;
          const targetElev = Number(validLoc.elevation) || baseElev;
          state.offlineMeta = {
            fetchedAt: state.lastWeatherLoadedAt,
            isSpatialFallback: true,
            sourceName: cached.locName || cached.loc?.name || 'Nachbarort',
            distanceKm: nearestInfo.distanceKm,
            deltaElevM: Math.round(targetElev - baseElev)
          };
        } else if (state.isOfflineMode) {
          state.offlineMeta = {
            fetchedAt: state.lastWeatherLoadedAt,
            isSpatialFallback: false,
            sourceName: validLoc.name,
            distanceKm: 0,
            deltaElevM: 0
          };
        }
        updateLocationHeaderUI();

        // 0ms First Paint: Dashboard steht sofort komplett mit echten Daten!
        renderOverviewTab();
        if (state.multiModel) renderMultiModelComparison();
        if (state.airQuality) renderAirQualityAndUV();
        if (state.actualVerification) renderVerificationDashboard();
        renderAdaptiveTab2();
        renderFavoritesTab();
        updateNavigationWarningBadges();
        lastRenderedFingerprint = buildWeatherRenderFingerprint(validLoc, state.weatherData, state.microData);

        const heroTime = document.getElementById('hero-update-time');
        const cachedDate = new Date(cached.timestamp).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
        const tsStr = new Date(cached.timestamp).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        if (heroTime) {
          if (state.isOfflineMode) {
            heroTime.style.display = 'none';
            heroTime.innerText = '';
          } else {
            heroTime.style.display = '';
            heroTime.innerText = `🔄 Aktualisiere live... • Stand: ${cachedDate} ${tsStr}`;
          }
        }
      }
    } catch (_) {}
  }

  // Offline-Short-Circuit: bei fehlendem Netz sofort ohne 6,5s-Timeout beenden
  if (typeof navigator !== 'undefined' && navigator.onLine === false && state.weatherData) {
    state.isOfflineMode = true;
    if (!state.offlineMeta) {
      state.offlineMeta = {
        fetchedAt: state.lastWeatherLoadedAt || Date.now(),
        isSpatialFallback: false,
        sourceName: validLoc.name,
        distanceKm: 0,
        deltaElevM: 0
      };
      updateLocationHeaderUI();
      renderOverviewTab();
    }
    TelemetryEngine.updatePillState('offline', 'Offline · Cache aktiv');
    TelemetryEngine.finishProgress(true);
    hideConnectionErrorOverlay();
    return { ok: true, usedCache: true, offline: true, refreshedAt: state.lastWeatherLoadedAt };
  }

  TelemetryEngine.startProgress('Wetterdaten');
  const t0 = performance.now();

  try {
    const customTilt = state.activeAspect.isAuto ? null : state.activeAspect.tilt;
    const customAzimuth = state.activeAspect.isAuto ? null : state.activeAspect.azimuth;
    const reqOpts = { signal: activeLocationAbortController.signal, forceRefresh };

    TelemetryEngine.setProgress(35, 'ICON-D2 & ECMWF...');
    const airQualityPromise = MicroEngine.fetchAirQualityAndUV(
      validLoc.lat,
      validLoc.lon,
      validLoc.elevation,
      { ...reqOpts, pollenProfile: state.pollenProfile }
    ).catch(() => null);

    const microResult = await TelemetryEngine.raceWithTimeout(
      MicroEngine.getMicroScaleWeather(
        validLoc.lat,
        validLoc.lon,
        validLoc.elevation,
        validLoc.isMountain,
        customTilt,
        customAzimuth,
        validLoc.country,
        reqOpts
      ),
      6500
    );

    if (currentSeq !== activeLocationSequence) return { ok: false, aborted: true };

    TelemetryEngine.setProgress(70, 'Satellit & Luftgüte...');
    const [multiModel, airQuality] = await Promise.all([
      TelemetryEngine.raceWithTimeout(
        MicroEngine.fetchMultiModelComparison(validLoc.lat, validLoc.lon, validLoc.elevation, validLoc.isMountain, reqOpts),
        4500
      ).catch(() => null),
      TelemetryEngine.raceWithTimeout(airQualityPromise, 4500).catch(() => null)
    ]);

    // Ignoriere veraltete Antwort falls Nutzer zwischenzeitlich einen anderen Ort gewählt hat
    if (currentSeq !== activeLocationSequence) return { ok: false, aborted: true };

    const returnedDaily = microResult?.weatherRaw?.daily;
    const todayCheck = getTodayDailyIndex(returnedDaily);
    const firstDailyKey = returnedDaily?.time?.[0] ? String(returnedDaily.time[0]).slice(0, 10) : '';
    const isStaleDayPayload = Boolean(
      todayCheck.isAllPast ||
      (firstDailyKey && firstDailyKey < todayCheck.todayKey && !todayCheck.isExactToday)
    );

    if (
      isStaleDayPayload &&
      !forceRefresh &&
      !options?._retriedFresh &&
      typeof navigator !== 'undefined' &&
      navigator.onLine !== false
    ) {
      return loadLocation(validLoc, { ...options, forceRefresh: true, _retriedFresh: true });
    }

    state.microData = microResult;
    state.weatherData = microResult.weatherRaw;
    state.multiModel = multiModel || microResult.multiModel;
    state.airQuality = airQuality;
    if (state.airQuality && state.airQuality.pollenHourly) {
      state.airQuality.pollen = analyzePollenSeries(state.airQuality.pollenHourly, {
        currentIdx: state.airQuality.pollenCurrentIdx || 0,
        profile: state.pollenProfile,
        elevation: validLoc.elevation,
        weatherHourly: state.weatherData?.hourly || null
      });
    }
    state.lastWeatherLoadedAt = Date.now();
    state.lastWeatherDayKey = getLocalDateKey(state.lastWeatherLoadedAt);

    // A.C.T.U.A.L. Engine: Verifikation (Soll vs. Ist) & Adaptive Vorhersage-Kalibrierung
    try {
      const verificationResult = ActualEngine.processVerificationAndCalibration({
        lat: validLoc.lat,
        lon: validLoc.lon,
        elevation: validLoc.elevation,
        isMountain: validLoc.isMountain,
        weatherRaw: state.weatherData,
        stationData: microResult.stationData,
        multiModel: state.multiModel,
        modelHistory: microResult.modelHistory,
        radarData: microResult.radarData,
        webcams: MicroEngine.getMountainWebcams(validLoc.name, validLoc.lat, validLoc.lon, { strictAlpineOnly: true }),
        biasCorrection: microResult.biasCorrection
      });
      state.actualVerification = verificationResult;

      // Wenn Bayesianische Modellgewichte berechnet wurden, in multiModel & weightedConsensus übernehmen
      if (verificationResult?.modelEvaluation?.models && state.multiModel?.weights) {
        const evModels = verificationResult.modelEvaluation.models;
        if (evModels.icon_d2?.weight) state.multiModel.weights.regional = evModels.icon_d2.weight;
        if (evModels.ecmwf?.weight) state.multiModel.weights.ecmwf = evModels.ecmwf.weight;
        if (evModels.gfs?.weight) state.multiModel.weights.gfs = evModels.gfs.weight;
        const mm = state.multiModel;
        const wReg = mm.weights.regional || 0;
        const wEc = mm.weights.ecmwf || 0;
        const wGfs = mm.weights.gfs || 0;
        const wSum = wReg + wEc + wGfs;
        if (wSum > 0 && mm.weightedConsensus && mm.ecmwf && mm.gfs) {
          const calcWeighted = (vR, vE, vG) => {
            let num = 0, den = 0;
            if (typeof vR === 'number') { num += wReg * vR; den += wReg; }
            if (typeof vE === 'number') { num += wEc * vE; den += wEc; }
            if (typeof vG === 'number') { num += wGfs * vG; den += wGfs; }
            return den > 0 ? Math.round((num / den) * 10) / 10 : null;
          };
          const newCurT = calcWeighted(mm.regional?.currentTemp, mm.ecmwf.currentTemp, mm.gfs.currentTemp);
          if (newCurT !== null) mm.weightedConsensus.currentTemp = newCurT;
        }
      }
    } catch (e) {
      console.warn('ActualEngine verification failed:', e);
    }

    if (state.multiModel && state.multiModel.weightedConsensus) {
      MicroEngine.applyMultiModelWeightsToWeather(state.weatherData, state.microData, state.multiModel);
    }

    await WeatherTourCache.saveLocationAndWeather(validLoc, state.weatherData, state.microData, {
      multiModel: state.multiModel,
      airQuality: state.airQuality,
      actualVerification: state.actualVerification
    });
    state.isOfflineMode = false;
    state.offlineMeta = null;
    _apiCooldownUntil = 0;
    updateHeaderOfflineIndicator();

    const heroTime = document.getElementById('hero-update-time');
    if (heroTime) {
      if (todayCheck.isAllPast && firstDailyKey) {
        const lastKey = String(returnedDaily.time[returnedDaily.time.length - 1] || firstDailyKey).slice(0, 10);
        heroTime.innerText = `⚠️ Cache-Stand (${lastKey}) · Zum Aktualisieren ziehen`;
      } else {
        heroTime.innerText = `Aktualisiert: ${new Date(state.lastWeatherLoadedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
      }
    }

    dispatcher.dispatch(ACTIONS.LOCATION_LOADED, validLoc);
    dispatcher.dispatch(ACTIONS.WEATHER_UPDATED, { weatherData: state.weatherData, microData: state.microData, multiModel: state.multiModel, airQuality: state.airQuality });

    const newFingerprint = buildWeatherRenderFingerprint(validLoc, state.weatherData, state.microData);
    const shouldSkipDomRebuild = Boolean(
      newFingerprint &&
      newFingerprint === lastRenderedFingerprint &&
      !forceRefresh &&
      hasLiveWeatherAlready === false
    );

    if (!shouldSkipDomRebuild) {
      runSilentRerender(() => {
        renderOverviewTab();
        renderVerificationDashboard();
        renderMultiModelComparison();
        renderAirQualityAndUV();
        renderAdaptiveTab2();
        renderFavoritesTab();
        updateMapLocation();
        updateNavigationWarningBadges();
      });
      lastRenderedFingerprint = newFingerprint;
    } else {
      updateNavigationWarningBadges();
    }

    TelemetryEngine.recordApiLatency(performance.now() - t0);
    TelemetryEngine.finishProgress(true);
    hideConnectionErrorOverlay();

    return { ok: true, refreshedAt: state.lastWeatherLoadedAt };
  } catch (err) {
    TelemetryEngine.finishProgress(false);
    if (err?.isTimeout) {
      TelemetryEngine.updatePillState('slow', 'Timeout • Offline-Cache');
    }

    if (err?.name === 'AbortError' || currentSeq !== activeLocationSequence) {
      return { ok: false, aborted: true };
    }
    console.error('Fehler beim Laden des Wetters:', err);
    const isRateLimit = Boolean(err && (err.status === 429 || err.isCircuitOpen));
    const retryWaitLabel = (isRateLimit && err.retryAfterMs > 0)
      ? (err.retryAfterMs >= 60000 ? `${Math.ceil(err.retryAfterMs / 60000)} Min.` : `${Math.ceil(err.retryAfterMs / 1000)} Sek.`)
      : '';
    const locKey = `${validLoc.lat.toFixed(3)}_${validLoc.lon.toFixed(3)}`;
    let cached = await WeatherTourCache.getCachedWeather(locKey, { strictMatch: true });
    let nearestInfo = null;
    if (!cached?.weatherData) {
      nearestInfo = await WeatherTourCache.findNearestCachedWeather(validLoc.lat, validLoc.lon, 25);
      if (nearestInfo?.entry?.weatherData) cached = nearestInfo.entry;
    }
    if (!cached?.weatherData) {
      const anyLatest = await WeatherTourCache.getCachedWeather(null, { strictMatch: false });
      if (anyLatest?.weatherData && anyLatest?.loc) {
        cached = anyLatest;
        nearestInfo = { entry: anyLatest, distanceKm: null };
      }
    }
    if (currentSeq !== activeLocationSequence) return { ok: false, aborted: true };
    if (cached?.weatherData) {
      hideConnectionErrorOverlay();
      const networkDown = (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        (isNativeIosApp() && isNativeNetworkOnline() === false);
      state.isOfflineMode = networkDown;
      if (!networkDown) {
        const waitMs = Math.max(30_000, Number(err?.retryAfterMs) || 60_000);
        _apiCooldownUntil = Date.now() + waitMs;
      }
      state.lastWeatherLoadedAt = cached.timestamp || Date.now();
      state.lastWeatherDayKey = getLocalDateKey(state.lastWeatherLoadedAt);
      const baseElev = Number(cached.loc?.elevation) || 500;
      const targetElev = Number(validLoc.elevation) || baseElev;
      state.offlineMeta = nearestInfo ? {
        fetchedAt: state.lastWeatherLoadedAt,
        isSpatialFallback: true,
        sourceName: cached.locName || cached.loc?.name || 'Nachbarort',
        distanceKm: nearestInfo.distanceKm,
        deltaElevM: nearestInfo.distanceKm !== null ? Math.round(targetElev - baseElev) : 0
      } : {
        fetchedAt: state.lastWeatherLoadedAt,
        isSpatialFallback: false,
        sourceName: validLoc.name,
        distanceKm: 0,
        deltaElevM: 0
      };
      state.weatherData = cached.weatherData;
      if (cached.microData) state.microData = { ...cached.microData, weatherRaw: cached.weatherData };
      if (cached.multiModel) state.multiModel = cached.multiModel;
      if (cached.airQuality) state.airQuality = cached.airQuality;
      if (cached.actualVerification) state.actualVerification = cached.actualVerification;
      renderOverviewTab();
      if (state.multiModel) renderMultiModelComparison();
      if (state.airQuality) renderAirQualityAndUV();
      if (state.actualVerification) renderVerificationDashboard();
      renderAdaptiveTab2();
      renderFavoritesTab();
      updateNavigationWarningBadges();
      updateHeaderOfflineIndicator();
      const heroTime = document.getElementById('hero-update-time');
      const cachedDate = new Date(cached.timestamp).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
      const tsStr = new Date(cached.timestamp).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      if (heroTime) {
        if (isRateLimit) {
          heroTime.style.display = '';
          heroTime.innerText = `API-Cooldown · Cache (${cachedDate} ${tsStr})`;
        } else {
          heroTime.style.display = 'none';
          heroTime.innerText = '';
        }
      }
      return { ok: false, isRateLimit, retryAfterMs: err?.retryAfterMs || 0, usedCache: true };
    } else {
      const cond = document.getElementById('hero-condition-text');
      const shortMsg = isRateLimit
        ? `Open-Meteo Rate-Limit / Cooldown aktiv${retryWaitLabel ? ` (~${retryWaitLabel})` : ''}`
        : (err?.isTimeout ? 'Zeitüberschreitung: Keine Verbindung zum Wetterdienst' : 'Verbindungsfehler beim Laden der Daten');
      if (cond) {
        cond.innerText = shortMsg;
      }
      showConnectionErrorOverlay({
        badge: isRateLimit ? 'Dienst-Pause (Limit)' : (navigator.onLine === false ? 'Offline / Kein Empfang' : 'Verbindung unterbrochen'),
        title: 'Aktuell können die Daten nicht geladen werden',
        desc: isRateLimit
          ? `Der Wetterdienst begrenzt aktuell die Anfragen${retryWaitLabel ? ` (noch ca. ${retryWaitLabel})` : ''}. Bitte versuche es gleich erneut.`
          : `Für „${validLoc.name}“ konnten aktuell wegen schwachem Empfang oder fehlender Verbindung keine Wetterdaten geladen werden.`,
        meta: navigator.onLine === false ? 'Netzwerkstatus: Offline – warte auf Empfang' : shortMsg
      });
      return { ok: false, isRateLimit, retryAfterMs: err?.retryAfterMs || 0, usedCache: false };
    }
  }
}

// Preset Mountain Loader Helper
window.loadNamedMountain = (name) => {
  const presets = {
    'zugspitze': { name: 'Zugspitze', lat: 47.4212, lon: 10.9864, elevation: 2962, country: 'Deutschland', isMountain: true },
    'matterhorn': { name: 'Matterhorn', lat: 45.9764, lon: 7.6586, elevation: 4478, country: 'Schweiz', isMountain: true },
    'mont blanc': { name: 'Mont Blanc', lat: 45.8326, lon: 6.8652, elevation: 4808, country: 'Frankreich', isMountain: true },
    'großglockner': { name: 'Großglockner', lat: 47.0742, lon: 12.6947, elevation: 3798, country: 'Österreich', isMountain: true },
    'grossglockner': { name: 'Großglockner', lat: 47.0742, lon: 12.6947, elevation: 3798, country: 'Österreich', isMountain: true },
    'nebelhorn': { name: 'Nebelhorn', lat: 47.4219, lon: 10.3444, elevation: 2224, country: 'Deutschland', isMountain: true },
    'gruenten': { name: 'Grünten', lat: 47.5458, lon: 10.3168, elevation: 1738, country: 'Deutschland', isMountain: true }
  };
  const key = (name || '').toLowerCase().trim();
  const target = presets[key] || (state.favorites && state.favorites.find(f => f.name.toLowerCase().includes(key)));
  if (target) {
    selectExactLocation(target);
    if (state.activeTab === 'tab-mountain') switchTab('tab-mountain');
  }
};

let _connOverlayBound = false;

export function hideConnectionErrorOverlay() {
  const ov = document.getElementById('connection-error-overlay');
  if (ov) ov.style.display = 'none';
}

export function showConnectionErrorOverlay({ badge, title, desc, meta } = {}) {
  const ov = document.getElementById('connection-error-overlay');
  if (!ov) return;
  const badgeEl = document.getElementById('ceo-badge');
  const titleEl = document.getElementById('ceo-title');
  const descEl = document.getElementById('ceo-desc');
  const metaEl = document.getElementById('ceo-meta');
  if (badgeEl && badge) badgeEl.innerText = badge;
  if (titleEl && title) titleEl.innerText = title;
  if (descEl && desc) descEl.innerText = desc;
  if (metaEl) {
    if (meta) {
      metaEl.style.display = 'block';
      metaEl.innerText = meta;
    } else {
      metaEl.style.display = 'none';
    }
  }
  ov.style.display = 'flex';
}

function setupConnectionErrorOverlay() {
  if (_connOverlayBound) return;
  _connOverlayBound = true;
  const retryBtn = document.getElementById('ceo-retry-btn');
  const dismissBtn = document.getElementById('ceo-dismiss-btn');
  const ov = document.getElementById('connection-error-overlay');
  if (retryBtn) {
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      const origTxt = retryBtn.innerText;
      retryBtn.innerText = '⏳ Versuche erneut...';
      try {
        await loadLocation(state.currentLocation, { forceRefresh: true });
      } finally {
        retryBtn.disabled = false;
        retryBtn.innerText = origTxt;
      }
    });
  }
  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => hideConnectionErrorOverlay());
  }
  if (ov) {
    ov.addEventListener('click', (e) => {
      if (e.target === ov) hideConnectionErrorOverlay();
    });
  }
  let _netProbeInFlight = null;
  let _lastAutoForceRefreshAt = 0;
  const checkRealConnectivity = async () => {
    const applyOffline = () => {
      if (!state.isOfflineMode) {
        state.isOfflineMode = true;
        TelemetryEngine.updatePillState('offline', 'Offline · Cache aktiv');
      }
      updateHeaderOfflineIndicator();
      return false;
    };
    const applyOnline = () => {
      const wasOffline = state.isOfflineMode;
      state.isOfflineMode = false;
      updateHeaderOfflineIndicator();
      const nowTs = Date.now();
      const canRetryApi = nowTs >= _apiCooldownUntil && (nowTs - _lastAutoForceRefreshAt) >= 30_000;
      if (wasOffline && state.currentLocation && canRetryApi) {
        _lastAutoForceRefreshAt = nowTs;
        loadLocation(state.currentLocation, { forceRefresh: true });
      }
      return true;
    };

    if ((typeof navigator !== 'undefined' && navigator.onLine === false) ||
        (isNativeIosApp() && isNativeNetworkOnline() === false)) {
      return applyOffline();
    }

    if (isNativeIosApp()) {
      const nativeOnline = await getNativeNetworkOnline();
      return nativeOnline === false ? applyOffline() : applyOnline();
    }

    if (IS_IOS_TARGET) {
      return applyOnline();
    }

    if (_netProbeInFlight) return _netProbeInFlight;
    _netProbeInFlight = (async () => {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
      try {
        const res = await fetch(`./version.json?netcheck=${Date.now()}`, {
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined
        });
        if (timer) clearTimeout(timer);
        if (res && res.ok) {
          return applyOnline();
        }
        throw new Error(`HTTP_${res ? res.status : 0}`);
      } catch (_) {
        if (timer) clearTimeout(timer);
        state.isOfflineMode = true;
        TelemetryEngine.updatePillState('offline', 'Offline · Cache aktiv');
        updateLocationHeaderUI();
        return false;
      } finally {
        _netProbeInFlight = null;
      }
    })();
    return _netProbeInFlight;
  };

  if (isNativeIosApp()) {
    onNativeNetworkChange(() => {
      checkRealConnectivity();
    });
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('bw:openNotificationFeed', (ev) => {
      const targetTab = ev?.detail?.tab;
      if (targetTab && document.getElementById(targetTab)) {
        switchTab(targetTab);
      }
      openNotificationModal('feed');
    });
  }

  window.addEventListener('online', () => {
    checkRealConnectivity();
  });
  window.addEventListener('offline', () => {
    state.isOfflineMode = true;
    updateLocationHeaderUI();
    TelemetryEngine.updatePillState('offline', 'Offline · Cache aktiv');
  });
  window.addEventListener('focus', () => {
    checkRealConnectivity();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkRealConnectivity();
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      checkRealConnectivity();
    }
  }, 15000);
  checkRealConnectivity();
}

// Global Bindings for Tests & Cross-Domain Callbacks
window.state = state;
window.switchTab = switchTab;
export function openSettingsSection(sectionId = 'settings-sec-display', { instant = false } = {}) {
  switchTab('tab-settings', { skipScrollRestore: true });
  document.querySelectorAll('.settings-jump-pill').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.settingsTarget === sectionId);
  });
  const scrollToTarget = (behavior) => {
    if (state.activeTab !== 'tab-settings') return;
    const targetEl = document.getElementById(sectionId);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior, block: 'start' });
    }
  };
  if (instant) {
    scrollToTarget('instant');
    requestAnimationFrame(() => scrollToTarget('instant'));
    setTimeout(() => scrollToTarget('instant'), 90);
    return;
  }
  requestAnimationFrame(() => scrollToTarget('smooth'));
}
window.openSettingsSection = openSettingsSection;
window.loadLocation = loadLocation;
window.selectExactLocation = selectExactLocation;
window.renderOverviewTab = renderOverviewTab;
window.renderAdaptiveTab2 = renderAdaptiveTab2;
window.openDayDetailModal = openDayDetailModal;
window.convertTemp = convertTemp;
window.updatePointWeatherCard = updatePointWeatherCard;
window.openNotificationModal = openNotificationModal;
window.AlpineStorage = AlpineStorage;
window.toggleFavoriteLocation = toggleFavoriteLocation;
window.persistFavorites = persistFavorites;
window.showConnectionErrorOverlay = showConnectionErrorOverlay;
window.hideConnectionErrorOverlay = hideConnectionErrorOverlay;

// =============================================================================
// MAIN INITIALIZATION
// =============================================================================
function startApp() {
  TelemetryEngine.init();
  initPostureBridge();
  initNativeNavSync();
  initCockpitPreview();
  setupConnectionErrorOverlay();
  initScrollOptimizer();
  state.canvasEngine = new BackgroundCanvasEngine('weather-canvas');
  const savedGlassEco = typeof localStorage !== 'undefined' ? localStorage.getItem('best_weather_glass_eco') : null;
  const lowPowerHardware = (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
    (navigator.deviceMemory && navigator.deviceMemory <= 4);
  const initialGlassEco = savedGlassEco === 'true' || (savedGlassEco === null && lowPowerHardware);
  if (initialGlassEco) {
    document.body.classList.add('glass-eco');
    state.canvasEngine?.setEcoMode(true);
  }
  const glassEcoToggle = document.getElementById('glass-eco-toggle');
  if (glassEcoToggle) {
    glassEcoToggle.checked = initialGlassEco;
    glassEcoToggle.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked);
      try { localStorage.setItem('best_weather_glass_eco', enabled ? 'true' : 'false'); } catch (_) {}
      document.body.classList.toggle('glass-eco', enabled);
      state.canvasEngine?.setEcoMode(enabled);
    });
  }

  // Hintergrund-Farbwelt (Auto oder Custom Alpin-Farbthemes — sofortiges Live-Update via CSS-Vars & Attr)
  const BG_THEMES = {
    'alpine-navy': { top: '#0a224a', mid: '#164682', bot: '#081733', glow: 'rgba(56, 189, 248, 0.34)' },
    'aurora':      { top: '#052e2b', mid: '#0d5c52', bot: '#041c24', glow: 'rgba(45, 212, 191, 0.36)' },
    'alpenglow':   { top: '#2e123b', mid: '#63254f', bot: '#190b24', glow: 'rgba(244, 114, 182, 0.34)' },
    'glacier':     { top: '#164268', mid: '#2973a6', bot: '#0d2842', glow: 'rgba(125, 211, 252, 0.36)' },
    'obsidian':    { top: '#000000', mid: '#05070c', bot: '#000000', glow: 'rgba(148, 163, 184, 0.14)' }
  };
  const applyBgTheme = (themeKey) => {
    const chosen = (themeKey && BG_THEMES[themeKey]) ? themeKey : 'auto';
    const rootStyle = document.documentElement.style;
    const bodyStyle = document.body.style;
    if (chosen === 'auto') {
      document.documentElement.removeAttribute('data-bg-theme');
      document.body.removeAttribute('data-bg-theme');
      ['--bg-gradient-top', '--bg-gradient-mid', '--bg-gradient-bottom', '--accent-glow'].forEach(p => {
        rootStyle.removeProperty(p);
        bodyStyle.removeProperty(p);
      });
      bodyStyle.removeProperty('backgroundImage');
      bodyStyle.removeProperty('backgroundColor');
    } else {
      const t = BG_THEMES[chosen];
      document.documentElement.setAttribute('data-bg-theme', chosen);
      document.body.setAttribute('data-bg-theme', chosen);
      [rootStyle, bodyStyle].forEach(s => {
        s.setProperty('--bg-gradient-top', t.top);
        s.setProperty('--bg-gradient-mid', t.mid);
        s.setProperty('--bg-gradient-bottom', t.bot);
        s.setProperty('--accent-glow', t.glow);
      });
      bodyStyle.backgroundColor = t.bot;
      bodyStyle.backgroundImage = `linear-gradient(180deg, ${t.top} 0%, ${t.mid} 50%, ${t.bot} 100%)`;
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) metaTheme.setAttribute('content', t.top);
    }
    try { localStorage.setItem('best_weather_bg_theme', chosen); } catch (_) {}
    document.querySelectorAll('#bg-theme-chips .bg-theme-chip').forEach(btn => {
      const active = btn.dataset.bgTheme === chosen;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };
  const savedBgTheme = typeof localStorage !== 'undefined' ? localStorage.getItem('best_weather_bg_theme') : 'auto';
  applyBgTheme(savedBgTheme || 'auto');
  document.querySelectorAll('#bg-theme-chips .bg-theme-chip').forEach(btn => {
    btn.addEventListener('click', () => applyBgTheme(btn.dataset.bgTheme));
  });
  const syncGlobalPollenProfile = () => {
    state.pollenProfile = normalizePollenProfile(state.pollenProfile);
    state.pollenEnabled = state.pollenProfile.enabled !== false;
    try {
      localStorage.setItem('best_weather_pollen_enabled', state.pollenEnabled ? 'true' : 'false');
      AlpineStorage.safeSetItem('best_weather_pollen_profile_v1', state.pollenProfile);
    } catch (_) {}

    if (state.airQuality && state.airQuality.pollenHourly) {
      state.airQuality.pollen = analyzePollenSeries(state.airQuality.pollenHourly, {
        currentIdx: state.airQuality.pollenCurrentIdx || 0,
        profile: state.pollenProfile,
        elevation: state.currentLocation?.elevation || 500,
        weatherHourly: state.weatherData?.hourly || null
      });
    }

    const panel = document.getElementById('pollen-profile-panel');
    if (panel) panel.style.display = state.pollenEnabled ? 'flex' : 'none';

    const mapPollenBtn = document.getElementById('map-overlay-pollen-btn');
    if (mapPollenBtn) mapPollenBtn.style.display = state.pollenEnabled ? '' : 'none';
    const wasPollenOverlay = state.map?.activeOverlay === 'pollen';
    if (!state.pollenEnabled && wasPollenOverlay) {
      state.map.activeOverlay = 'precip';
      document.querySelectorAll('.map-overlay-btn').forEach(b => b.classList.toggle('active', b.dataset.overlay === 'precip'));
      const pFilterBar = document.getElementById('map-pollen-filter-bar');
      if (pFilterBar) pFilterBar.style.display = 'none';
    }

    const notifPollenRow = document.getElementById('notif-rule-item-pollen');
    if (notifPollenRow) {
      notifPollenRow.classList.toggle('is-globally-off', !state.pollenEnabled);
      notifPollenRow.style.display = state.pollenEnabled ? '' : 'none';
    }

    // UI synchronisieren
    document.querySelectorAll('#pollen-allergen-chips .ppp-chip').forEach(btn => {
      const active = state.pollenProfile.allergens.includes(btn.dataset.allergen);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const sensNorm = document.getElementById('pollen-sens-normal');
    const sensSens = document.getElementById('pollen-sens-sensitive');
    if (sensNorm) sensNorm.classList.toggle('active', state.pollenProfile.sensitivity !== 'sensitive');
    if (sensSens) sensSens.classList.toggle('active', state.pollenProfile.sensitivity === 'sensitive');

    renderOverviewTab();
    renderAirQualityAndUV();
    renderAdaptiveTab2();
    if (window.recomputeSportsTimeline) window.recomputeSportsTimeline();
    if (state.activeTab === 'tab-map' || wasPollenOverlay || state.map?.activeOverlay === 'pollen') {
      updateWeatherOverlay();
    }
  };

  const pollenToggle = document.getElementById('pollen-toggle');
  if (pollenToggle) {
    pollenToggle.checked = state.pollenEnabled;
    pollenToggle.addEventListener('change', (e) => {
      state.pollenProfile.enabled = Boolean(e.target.checked);
      syncGlobalPollenProfile();
    });
  }
  document.querySelectorAll('#pollen-allergen-chips .ppp-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.allergen;
      if (!key) return;
      const cur = new Set(state.pollenProfile.allergens || ALL_POLLEN_KEYS);
      if (cur.has(key)) {
        if (cur.size > 1) cur.delete(key); // Mindestens 1 Allergen aktiv lassen solange Pollen aktiv ist
      } else {
        cur.add(key);
      }
      state.pollenProfile.allergens = Array.from(cur);
      syncGlobalPollenProfile();
    });
  });
  const POLLEN_PRESETS = {
    all: [...ALL_POLLEN_KEYS],
    spring: ['alder', 'birch'],
    summer: ['grass'],
    late: ['mugwort', 'ragweed']
  };
  document.querySelectorAll('.ppp-preset-btn[data-pollen-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const list = POLLEN_PRESETS[btn.dataset.pollenPreset];
      if (list) {
        state.pollenProfile.allergens = [...list];
        syncGlobalPollenProfile();
      }
    });
  });
  [document.getElementById('pollen-sens-normal'), document.getElementById('pollen-sens-sensitive')].forEach(btn => {
    if (!btn) return;
    btn.addEventListener('click', () => {
      state.pollenProfile.sensitivity = btn.dataset.sensitivity === 'sensitive' ? 'sensitive' : 'normal';
      syncGlobalPollenProfile();
    });
  });
  // Initialen Profil-Zustand auf Settings-Panel & Map-Drawer anwenden
  setTimeout(() => {
    const panel = document.getElementById('pollen-profile-panel');
    if (panel) panel.style.display = state.pollenEnabled ? 'flex' : 'none';
    const mapPollenBtn = document.getElementById('map-overlay-pollen-btn');
    if (mapPollenBtn) mapPollenBtn.style.display = state.pollenEnabled ? '' : 'none';
    const notifPollenRow = document.getElementById('notif-rule-item-pollen');
    if (notifPollenRow) {
      notifPollenRow.classList.toggle('is-globally-off', !state.pollenEnabled);
      notifPollenRow.style.display = state.pollenEnabled ? '' : 'none';
    }
    document.querySelectorAll('#pollen-allergen-chips .ppp-chip').forEach(btn => {
      const active = state.pollenProfile.allergens.includes(btn.dataset.allergen);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const sn = document.getElementById('pollen-sens-normal');
    const ss = document.getElementById('pollen-sens-sensitive');
    if (sn) sn.classList.toggle('active', state.pollenProfile.sensitivity !== 'sensitive');
    if (ss) ss.classList.toggle('active', state.pollenProfile.sensitivity === 'sensitive');
  }, 0);
  state.nowcastRadarEnabled = (typeof localStorage !== 'undefined' ? localStorage.getItem('best_weather_nowcast_radar') : null) !== 'false';
  const nowcastRadarToggle = document.getElementById('nowcast-radar-toggle');
  if (nowcastRadarToggle) {
    nowcastRadarToggle.checked = state.nowcastRadarEnabled;
    nowcastRadarToggle.addEventListener('change', (e) => {
      state.nowcastRadarEnabled = Boolean(e.target.checked);
      try { localStorage.setItem('best_weather_nowcast_radar', state.nowcastRadarEnabled ? 'true' : 'false'); } catch (_) {}
      renderOverviewTab();
    });
  }
  state.nowcastGpxEnabled = (typeof localStorage !== 'undefined' ? localStorage.getItem('best_weather_nowcast_gpx') : null) !== 'false';
  const nowcastGpxToggle = document.getElementById('nowcast-gpx-toggle');
  if (nowcastGpxToggle) {
    nowcastGpxToggle.checked = state.nowcastGpxEnabled;
    nowcastGpxToggle.addEventListener('change', (e) => {
      state.nowcastGpxEnabled = Boolean(e.target.checked);
      try { localStorage.setItem('best_weather_nowcast_gpx', state.nowcastGpxEnabled ? 'true' : 'false'); } catch (_) {}
      if (window.recomputeSportsTimeline) window.recomputeSportsTimeline();
    });
  }
  initSearchHandlers({ onLoadLocation: loadLocation, onRenderOverview: renderOverviewTab, onRenderAdaptiveTab2: renderAdaptiveTab2 });
  initFavoritesHandlers({ onSelectLocation: selectExactLocation, onSwitchTab: switchTab });
  initVerificationHandlers({ onReload: loadLocation });

  setupDispatcherSubscriptions();
  setupTabs();
  setupSearch();
  setupSpotlightAndQuickGps();
  setupWallSelector();
  setupAltitudeSlider();
  setupMountainControls();
  setupFavorites();
  setupVerificationUI();
  setupLocationTypeToggle();
  setupHourlyGranularityToggle();
  setupMeteogramControls();
  setupGPXInspector();
  setupWebcamModal();
  const deferSecondaryInit = () => {
    try { setupSportsTab(); } catch (e) { console.warn('Sports Tab Setup skipped:', e); }
    try { initLeafletMap(); } catch (e) { console.warn('Leaflet Map Init skipped (offline):', e); }
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(deferSecondaryInit, { timeout: 300 });
  } else {
    setTimeout(deferSecondaryInit, 60);
  }
  setupSourcesQuickNav();
  setupExpertModeToggle();
  initBentoSheets();
  initNotifications();

  // Einstellungs-Quick-Jump & Shortcuts
  document.querySelectorAll('.settings-jump-pill[data-settings-target]').forEach(btn => {
    btn.addEventListener('click', () => {
      openSettingsSection(btn.dataset.settingsTarget);
    });
  });
  const settingsFeedBtn = document.getElementById('settings-open-notif-feed-btn');
  if (settingsFeedBtn) {
    settingsFeedBtn.addEventListener('click', () => openNotificationModal('feed'));
  }
  const settingsNetBtn = document.getElementById('settings-open-networks-btn');
  if (settingsNetBtn) {
    settingsNetBtn.addEventListener('click', () => switchTab('tab-networks'));
  }

  // Offline-Paket-Steuerung & Vorhalte-Dauer in Einstellungen (#settings-sec-system)
  const offlinePackBtn = document.getElementById('offline-pack-download-btn');
  const offlinePackClearBtn = document.getElementById('offline-pack-clear-btn');
  const offlinePackStatus = document.getElementById('offline-pack-status');
  const offlinePackDetails = document.getElementById('offline-pack-details');
  const offlineTtlPills = document.querySelectorAll('#offline-ttl-group .offline-ttl-pill');

  const formatBytes = (bytes) => {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  };

  const syncOfflineTtlPills = () => {
    const activeHours = String(AlpineStorage.getOfflineRetentionHours());
    offlineTtlPills.forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.ttlHours === activeHours);
    });
  };

  const refreshOfflinePackSummary = async () => {
    if (!offlinePackStatus) return;
    try {
      const sum = await getOfflinePackSummary();
      syncOfflineTtlPills();
      if (offlinePackClearBtn) {
        offlinePackClearBtn.style.display = (sum.count > 0 || sum.tileCount > 0 || sum.hasTour || sum.storageUsedBytes > 0) ? 'inline-flex' : 'none';
      }
      if (sum.count === 0) {
        offlinePackStatus.innerText = 'Noch keine Orte offline gesichert';
      } else {
        const d = sum.newestTs ? new Date(sum.newestTs) : null;
        const tsStr = d ? `${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : '';
        offlinePackStatus.innerText = `✓ ${sum.count} ${sum.count === 1 ? 'Ort' : 'Orte'} offline bereit${tsStr ? ` · Stand ${tsStr}` : ''}`;
      }

      if (offlinePackDetails) {
        offlinePackDetails.innerHTML = '';
        if (sum.items && sum.items.length > 0) {
          const list = document.createElement('div');
          list.className = 'offline-loc-list';
          sum.items.slice(0, 6).forEach(item => {
            const row = document.createElement('div');
            row.className = 'offline-loc-item';

            const nameSpan = document.createElement('span');
            const icon = item.loc?.isMountain ? '🏔️' : '🏙️';
            nameSpan.textContent = `${icon} ${item.name}`;

            const metaSpan = document.createElement('span');
            metaSpan.className = `offline-loc-meta${item.isStale ? ' is-stale' : ''}`;
            const itemDate = item.timestamp ? new Date(item.timestamp) : null;
            const dateLabel = itemDate
              ? `${itemDate.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} ${itemDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`
              : '—';
            const ttlLabel = item.isStale
              ? 'Veraltet (Notfall)'
              : (item.remainingHours >= 48
                ? `noch ${Math.ceil(item.remainingHours / 24)} Tage`
                : `noch ${Math.max(1, item.remainingHours)} Std.`);
            metaSpan.textContent = `${dateLabel} · ${ttlLabel}`;

            row.appendChild(nameSpan);
            row.appendChild(metaSpan);
            list.appendChild(row);
          });
          offlinePackDetails.appendChild(list);
        }

        const metrics = document.createElement('div');
        metrics.className = 'offline-metrics-row';
        const addChip = (txt) => {
          const chip = document.createElement('span');
          chip.className = 'offline-metric-chip';
          chip.textContent = txt;
          metrics.appendChild(chip);
        };
        addChip(`🗺️ ${sum.tileCount} Kartenkacheln`);
        if (sum.hasTour) addChip('🚴 GPX-Tour gesichert');
        addChip(`💾 ${formatBytes(sum.storageUsedBytes)} belegt`);
        offlinePackDetails.appendChild(metrics);
      }
    } catch (_) {}
  };

  syncOfflineTtlPills();
  offlineTtlPills.forEach(btn => {
    btn.addEventListener('click', async () => {
      const hours = Number(btn.dataset.ttlHours);
      AlpineStorage.setOfflineRetentionHours(hours);
      syncOfflineTtlPills();
      updateHeaderOfflineIndicator();
      await refreshOfflinePackSummary();
    });
  });
  refreshOfflinePackSummary();

  if (offlinePackClearBtn) {
    offlinePackClearBtn.addEventListener('click', async () => {
      offlinePackClearBtn.disabled = true;
      try {
        await clearAllOfflinePacks();
        await refreshOfflinePackSummary();
      } finally {
        offlinePackClearBtn.disabled = false;
      }
    });
  }

  if (offlinePackBtn) {
    offlinePackBtn.addEventListener('click', async () => {
      offlinePackBtn.disabled = true;
      const origText = offlinePackBtn.innerText;
      try {
        const res = await downloadOfflineTourPack({
          includeTiles: true,
          onProgress: (p) => {
            if (offlinePackStatus && p?.label) offlinePackStatus.innerText = p.label;
          }
        });
        offlinePackBtn.innerText = '✓ Gesichert!';
        await refreshOfflinePackSummary();
        if (offlinePackStatus) {
          offlinePackStatus.innerText = `✓ ${res.locationsCached} Orte & ${res.tilesCached} Kartenkacheln offline bereit`;
        }
        setTimeout(() => { offlinePackBtn.innerText = origText; }, 2200);
      } catch (err) {
        if (offlinePackStatus) offlinePackStatus.innerText = err.message || 'Offline-Download fehlgeschlagen';
        offlinePackBtn.innerText = origText;
      } finally {
        offlinePackBtn.disabled = false;
      }
    });
  }

  // Pull-Down-to-Refresh: Aktualisiert Wetter per Wischgeste auf Dashboard & Stadt-/Bergklima
  initPullToRefresh({
    onRefreshWeather: (targetLoc) => loadLocation(targetLoc || state.currentLocation, { forceRefresh: true })
  });

  // DEFAULT LOCATION: Beim Öffnen immer sofort laden (gespeicherter GPS-Standort oder Standardort, 0ms ohne Warten auf CoreLocation)
  const cachedGps = AlpineStorage.safeGetItem('best_weather_last_gps', null);
  const isGpsConfirmed = AlpineStorage.safeGetItem('bw_gps_confirmed') === 'true';
  if (cachedGps) {
    if (isGpsConfirmed) cachedGps.isGps = true;
    loadLocation(cachedGps);
  } else {
    loadLocation(state.currentLocation);
  }

  // Deep-Link zurück aus privacy.html direkt in die Einstellungen → Datenschutz & Rechtliches
  if (typeof window !== 'undefined' && window.location.search) {
    try {
      const params = new URLSearchParams(window.location.search);
      const requestedSection = params.get('settingsSection');
      if (requestedSection) {
        const targetEl = document.getElementById(requestedSection);
        if (targetEl && targetEl.closest('#tab-settings')) {
          params.delete('settingsSection');
          const nextSearch = params.toString();
          const cleanUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + (window.location.hash || '');
          window.history.replaceState({}, document.title, cleanUrl);
          openSettingsSection(requestedSection, { instant: true });
        }
      }
    } catch (_) {}
  }

  // Live-Standort via GPS synchronisieren (nur geräuschlos wenn 'granted', niemals unaufgefordert mit Popup)
  if (isNativeIosApp() || 'geolocation' in navigator) {
    triggerExactGps({ isStartup: true });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  startApp();
}
