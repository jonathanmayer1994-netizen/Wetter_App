/**
 * BEST WEATHER — Karte
 *
 * Verdrahtet Leaflet, Wetterebenen, Zeitleiste und Anzeigen. Die Werte kommen aus features/map/mapWeather.js,
 * gezeichnet wird in features/map/mapCanvas.js.
 */

import '../vendor/leaflet/leaflet.js';
import { BASE_LAYERS } from '../core/constants.js';
import { ModalManager } from '../core/modalManager.js';
import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';
import { createReliefLayer, createVectorLayer } from './map/baseMap.js';
import { DwdRadarStore } from './map/dwdRadarStore.js';
import { WeatherCanvasEngine } from './map/mapCanvas.js';
import {
  clearInspectedMapPoint, createUserLocationBeaconIcon, inspectMapPoint, promoteInspectedPointToPrimary, setPointCardCollapsed,
  syncMapHudControls, updatePointWeatherCard, updateThunderstormAlertBox
} from './map/mapHud.js';
import { clearMapLabels, updateMapLabels } from './map/mapLabels.js';
import { updateMapLegend } from './map/mapLegend.js';
import {
  ensureFreshMapRadar, followMap, getActiveInterpolatedRadarSpec, getInterpolatedRadarSpec, realignRadarTimelineTimestamps,
  setTimelineRenderer, setupUnifiedRadarControls, showUnifiedRadarFrame, stepRadar, stopRadarAnimation, syncTimelineReach, toggleRadarPlay, updateKindChip
} from './map/mapTimeline.js';
import { weatherMapStyle } from './map/mapStyle.js';
import { hideRoute, focusRoute, isRouteShown, START_ZOOM, syncRoute } from './map/mapRoute.js';
import { mapBounds } from './map/mapWeather.js';
import { MIN_MAP_ZOOM, ModelGrid, usesOwnFiles } from './map/modelGrid.js';
import { PollenGrid } from './map/pollenGrid.js';
import { isCarryFrame } from './map/radarCarry.js';
import { RainField } from './map/rainField.js';
import { updateTerrainView } from './map/terrainView.js';
import { initMapSolarTransition, isMapCurrentlyDark, updateMapSolarTransition } from './mapSolar.js';

/** Beim Abspielen genügt es, die Zahlen auf der Karte siebenmal je Sekunde zu erneuern. */
const LABEL_EVERY_MS = 140;
const BASE_KEY = 'best_weather_map_base';

const byId = (id) => document.getElementById(id);
const isMapVisible = () => state.activeTab === 'tab-map' && !document.hidden;
/** Auf dem Handy füllt die Karte den ganzen Bildschirm, auch quer gehalten. */
const wantsFullscreen = () => window.innerWidth <= 768 || document.documentElement.dataset.deviceProfile === 'phone-landscape';
const isFullscreen = () => document.body.classList.contains('mobile-map-fullscreen-active');
/** Ohne gültige eigene Wahl passt die Grundkarte zum Design der App. */
const chosenBase = () => {
  const saved = AlpineStorage.safeGetItem(BASE_KEY);
  return BASE_LAYERS[saved] ? saved : (document.documentElement.dataset.theme === 'light' ? 'osm-standard' : 'osm-dark');
};
/**
 * Ab dieser Größe bleiben Menü und Legende neben der Karte offen. Darunter verdecken sie die Karte und schließen von selbst.
 * Große Schrift braucht entsprechend mehr Platz.
 */
const hasRoom = () => {
  const textScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
  return window.innerWidth >= 769 * textScale && window.innerHeight >= 700 * textScale;
};

// --- Zeichnen ------------------------------------------------------------------------------------------------

let labelsAt = 0;
let refreshPending = 0;

/** Zeichnet Karte und Anzeigen für einen Zeitpunkt. `isFast` spart beim Ziehen und Abspielen Beschriftungen, nie am Bild. */
function renderMap(spec, { isFast = false } = {}) {
  if (!state.map.instance) return;
  const overlay = state.map.activeOverlay || 'precip';
  WeatherCanvasEngine.render(spec, overlay);
  if (!isFast || performance.now() - labelsAt >= LABEL_EVERY_MS) {
    labelsAt = performance.now();
    updateMapLabels(overlay, spec.frame.timestampMs);
    updateThunderstormAlertBox(spec, overlay);
  }
  updatePointWeatherCard(spec);
}

/** Zeichnet den gewählten Zeitpunkt neu, höchstens einmal je Bildaufbau. */
function refreshMap() {
  if (refreshPending || !isMapVisible() || state.map.radarPlaying) return;
  refreshPending = requestAnimationFrame(() => {
    refreshPending = 0;
    const spec = getActiveInterpolatedRadarSpec();
    if (spec) renderMap(spec);
  });
}

/** Lädt, was dem sichtbaren Ausschnitt noch fehlt. */
function requestMapData() {
  const map = state.map.instance;
  if (!map || !isMapVisible()) return;
  const bounds = mapBounds();
  const ms = getActiveInterpolatedRadarSpec()?.frame.timestampMs ?? Date.now();
  ModelGrid.request(bounds, { ms });
  if ((state.map.activeOverlay || 'precip') === 'precip') RainField.request(bounds, ms);
  if (state.map.activeOverlay === 'pollen' && state.pollenProfile.enabled) PollenGrid.request(bounds);
  if (['precip', 'temp'].includes(state.map.activeOverlay)) updateTerrainView(bounds, map.getZoom(), refreshMap);
}

setTimelineRenderer(renderMap);
PollenGrid.onChange = refreshMap;
let shownSources = '';
/** Welche Quellen der Ausschnitt nutzt, steht erst mit der Antwort des Dienstes fest. */
function syncSources() {
  const sources = [...RainField.sourcesFor(mapBounds()), usesOwnFiles(mapBounds())].join();
  if (sources !== shownSources) syncMapHudControls();
  shownSources = sources;
}
ModelGrid.onChange = () => {
  if (state.map.instance) syncSources();
  // Liegt der Regen inzwischen vor, nennt die Punktkarte ihn gleich; das Feld der Leiste soll dann nicht mehr „Wird geladen“ sagen
  updateKindChip();
  refreshMap();
};
RainField.setOnChange(() => {
  if (state.map.instance) {
    syncTimelineReach();
    syncSources();
  }
  updateKindChip();
  refreshMap();
});
DwdRadarStore.setOnReady((path) => {
  const spec = getActiveInterpolatedRadarSpec();
  // Vorausgeladene Radarbilder zeichnen die Karte nur neu, wenn sie gerade sichtbar sind
  if (spec && ([spec.frameA, spec.frameB].some((frame) => frame?.radarPath === path) || isCarryFrame(path, spec.frame.timestampMs))) refreshMap();
});

// --- Aufbau ---------------------------------------------------------------------------------------------------

function createPanes(map) {
  /** @type {Array<[string, number, string?]>} */
  const panes = [['hillshadePane', 205], ['topReliefPane', 420, 'multiply'], ['labelsOverlayPane', 450]];
  for (const [name, zIndex, blend] of panes) {
    const pane = map.getPane(name) || map.createPane(name);
    Object.assign(pane.style, { zIndex: String(zIndex), pointerEvents: 'none', ...(blend ? { mixBlendMode: blend } : {}) });
  }
}

function initLeafletMap() {
  const { lat, lon } = state.currentLocation;
  const map = L.map('interactive-map', { zoomControl: false, attributionControl: false, minZoom: MIN_MAP_ZOOM, maxZoom: 20 }).setView([lat, lon], START_ZOOM);
  state.map.instance = map;
  createPanes(map);
  // Bei Nacht zeichnet die Karte mit helleren Farben, die Legende dann auch
  initMapSolarTransition(map, () => updateMapLegend());
  setMapBaseLayer(chosenBase());
  window.addEventListener('bw:theme', () => {
    if (chosenBase() !== state.map.activeBase) setMapBaseLayer(chosenBase());
  });
  state.map.marker = L.marker([lat, lon], {
    icon: createUserLocationBeaconIcon(state.currentLocation), title: 'Gewählter Ort', alt: 'Gewählter Ort', zIndexOffset: 3000
  }).addTo(map);

  setupTapToInspect(map);
  setupMapMovement(map);
  setupLayerDrawer();
  setupLegend();
  setupOptions();
  setupButtons();
  setupMobileMapFullscreen();
  setupShortcuts();
  setupResize();
  setupVisibility();
  setupUnifiedRadarControls();
  syncMapHudControls();
}

/** Öffnet den Karten-Tab. Die Karte entsteht erst beim ersten Mal, vorher fragt sie bei keinem Kartendienst an. */
export function openMap() {
  if (wantsFullscreen()) enterMobileMapFullscreen();
  if (!state.map.instance) initLeafletMap();
  requestAnimationFrame(() => {
    if (state.activeTab !== 'tab-map' || !state.map.instance) return;
    state.map._suppressNextMoveEndRender = true;
    state.map.instance.invalidateSize({ animate: false });
    state.map._suppressNextMoveEndRender = false;
    // Erst jetzt steht die Größe der Karte fest
    syncRoute();
    focusRoute();
    updateWeatherOverlay();
  });
}

/** Hält beim Verlassen des Karten-Tabs alles an, was sich bewegt, und beendet das Vollbild. */
export function leaveMap() {
  stopRadarAnimation();
  stopWindCanvas();
  setDrawerOpen(false);
  exitMobileMapFullscreen();
}

/** Ein Tippen zeigt die Werte der Stelle; ein Doppeltippen zoomt und wählt nichts aus. */
function setupTapToInspect(map) {
  let timer = null;
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  map.on('click', (e) => {
    if (state.map.legendVisible && !hasRoom()) {
      setLegendVisible(false);
      return;
    }
    if (timer) {
      cancel();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      inspectMapPoint(e.latlng.lat, e.latlng.lng);
    }, 180);
  });
  map.on('dblclick', cancel);
}

function setupMapMovement(map) {
  let pending = 0;
  map.on('movestart', () => {
    if (state.map.activeOverlay === 'wind') WeatherCanvasEngine.stopAnimation();
  });
  map.on('move', () => {
    if (!isMapVisible() || state.map._suppressNextMoveEndRender || state.map.activeOverlay === 'wind' || pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      const spec = getActiveInterpolatedRadarSpec();
      if (spec) WeatherCanvasEngine.render(spec, state.map.activeOverlay);
    });
  });
  map.on('moveend', () => {
    syncMapHudControls();
    if (!isMapVisible() || state.map._suppressNextMoveEndRender) return;
    syncTopReliefVisibility();
    followMap();
    requestMapData();
    refreshMap();
  });
}

function setupResize() {
  let timer = null;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (state.activeTab !== 'tab-map') return;
      if (wantsFullscreen() && !isFullscreen()) enterMobileMapFullscreen();
      else if (!wantsFullscreen() && isFullscreen()) exitMobileMapFullscreen();
      state.map.instance?.invalidateSize({ animate: false });
      refreshMap();
    }, 100);
  }, { passive: true });
}

function setupVisibility() {
  document.addEventListener('visibilitychange', () => {
    if (state.activeTab !== 'tab-map') return;
    if (document.hidden) {
      stopRadarAnimation();
      stopWindCanvas();
    } else {
      updateWeatherOverlay();
    }
  });
}

/** Das Relief über den Wetterfarben hilft erst ab dieser Zoomstufe und bremst die Windbewegung. */
function syncTopReliefVisibility() {
  const { instance: map, topReliefLayer: relief, activeOverlay } = state.map;
  if (!map || !relief) return;
  const isWanted = map.getZoom() >= 8 && activeOverlay !== 'wind';
  if (isWanted !== map.hasLayer(relief)) map[isWanted ? 'addLayer' : 'removeLayer'](relief);
}

// --- Ebenen --------------------------------------------------------------------------------------------------------

function markChosen(selector, isChosen) {
  document.querySelectorAll(selector).forEach((/** @type {HTMLElement} */ btn) => {
    btn.classList.toggle('active', isChosen(btn));
    btn.setAttribute('aria-pressed', String(isChosen(btn)));
  });
}

function setMapBaseLayer(key) {
  const conf = BASE_LAYERS[key];
  const map = state.map.instance;
  if (!map) return;
  state.map.activeBase = key;
  markChosen('.map-base-btn', (btn) => btn.dataset.base === key);
  for (const name of ['baseTileLayer', 'hillshadeTileLayer', 'topReliefLayer', 'baseLabelsLayer']) {
    if (state.map[name]) map.removeLayer(state.map[name]);
    state.map[name] = null;
  }

  const { maxZoom } = conf;
  state.map.baseTileLayer = createVectorLayer(weatherMapStyle(conf.vector, { labels: false }), {
    pane: 'tilePane', maxZoom, onError: (err) => console.warn('[Karte] Basiskarte nicht verfügbar:', err.message)
  }).addTo(map);
  state.map.hillshadeTileLayer = createReliefLayer({ pane: 'hillshadePane', mode: conf.relief, opacity: conf.isDark ? 0.8 : 0.55, maxZoom }).addTo(map);
  if (conf.topRelief) {
    state.map.topReliefLayer = createReliefLayer({ pane: 'topReliefPane', mode: 'multiply', opacity: 0.44, maxZoom, className: 'map-relief-tile' });
    syncTopReliefVisibility();
  }
  state.map.baseLabelsLayer = createVectorLayer(weatherMapStyle(conf.vector, { labels: true }), { pane: 'labelsOverlayPane', maxZoom }).addTo(map);
  updateMapSolarTransition();
  updateMapLegend();
  syncMapHudControls();
  refreshMap();
}

export function setMapOverlay(overlayKey) {
  state.map.activeOverlay = overlayKey;
  markChosen('.map-overlay-btn', (btn) => btn.dataset.overlay === overlayKey);
  syncTopReliefVisibility();
  updateWeatherOverlay();
}

/** Bringt Karte, Legende und Anzeigen auf den Stand der gewählten Ebene und lädt fehlende Daten. */
function updateWeatherOverlay() {
  if (!state.map.instance) return;
  updateMapLegend();
  syncMapHudControls();
  syncRoute();
  if (state.activeTab !== 'tab-map') return;
  syncTimelineReach();
  requestMapData();
  ensureFreshMapRadar();
}

export function updateMapLocation() {
  const { instance: map, marker } = state.map;
  if (!map) return;
  const loc = state.currentLocation;
  clearInspectedMapPoint();
  // Auch jedes Auffrischen kommt hier vorbei; es soll die Karte nicht von der Strecke wegziehen
  const isSameSpot = marker?.getLatLng().equals([loc.lat, loc.lon]);
  if (!isSameSpot || !isRouteShown()) map.panTo([loc.lat, loc.lon], { animate: isMapVisible() });
  marker?.setLatLng([loc.lat, loc.lon]);
  marker?.setIcon(createUserLocationBeaconIcon(loc));
  updateWeatherOverlay();
}

function stopWindCanvas() {
  WeatherCanvasEngine.stopAnimation({ hideCanvas: true });
  clearMapLabels();
}

// --- Bedienfelder -----------------------------------------------------------------------------------------------------

/** Klick, der die Karte darunter nicht erreicht. */
const onTap = (id, handler) => byId(id)?.addEventListener('click', (e) => {
  e.stopPropagation();
  handler(e);
});

function setDrawerOpen(isOpen) {
  const drawer = byId('map-layer-drawer');
  if (!drawer || drawer.classList.contains('is-open') === isOpen) return;
  if (isOpen && !hasRoom()) setLegendVisible(false);
  drawer.classList.toggle('is-open', isOpen);
  drawer.style.display = isOpen ? '' : 'none';
  byId('map-layer-backdrop')?.style.setProperty('display', isOpen ? '' : 'none');
  byId('map-layer-pill')?.setAttribute('aria-expanded', String(isOpen));
  if (isOpen) {
    drawer.scrollTop = 0;
    ModalManager.open(drawer, { onClose: () => setDrawerOpen(false), initialFocus: drawer.querySelector('.map-overlay-btn.active') });
  } else {
    ModalManager.close(drawer);
  }
}

function setupLayerDrawer() {
  onTap('map-layer-pill', () => setDrawerOpen(!byId('map-layer-drawer')?.classList.contains('is-open')));
  for (const id of ['map-layer-close-btn', 'map-layer-backdrop']) onTap(id, () => setDrawerOpen(false));
  const choose = (selector, apply) => document.querySelectorAll(selector).forEach((/** @type {HTMLElement} */ btn) => btn.addEventListener('click', () => {
    apply(btn);
    // Verdeckt das Menü die Karte, ist nach der Auswahl gleich das Ergebnis zu sehen
    if (!hasRoom()) setDrawerOpen(false);
  }));
  choose('.map-overlay-btn', (btn) => setMapOverlay(btn.dataset.overlay));
  choose('.map-base-btn', (btn) => {
    AlpineStorage.safeSetItem(BASE_KEY, btn.dataset.base);
    setMapBaseLayer(btn.dataset.base);
  });

  document.querySelectorAll('.mpf-pill').forEach((/** @type {HTMLElement} */ btn) => btn.addEventListener('click', () => {
    state.map.pollenFilter = btn.dataset.pollenFilter || 'personal';
    document.querySelectorAll('.mpf-pill').forEach((other) => {
      other.classList.toggle('is-active', other === btn);
      other.setAttribute('aria-pressed', String(other === btn));
    });
    refreshMap();
  }));
}

/** Schalter im Menü, die nur das Niederschlagsbild betreffen. */
function setupOptions() {
  const bind = (id, key) => byId(id)?.addEventListener('change', (e) => {
    state.map[key] = /** @type {HTMLInputElement} */ (e.target).checked;
    if (key === 'showLightningOverlay') {
      state.map._thunderAlertDismissed = false;
      clearMapLabels();
    }
    updateMapLegend();
    refreshMap();
  });
  bind('map-option-phase', 'precipPhaseEnabled');
  bind('map-option-fog', 'showStratusOverlay');
  bind('map-option-storms', 'showLightningOverlay');
}

function setLegendVisible(isVisible) {
  state.map.legendVisible = isVisible;
  syncMapHudControls();
}

function setupLegend() {
  state.map.legendVisible = hasRoom();
  onTap('map-legend-toggle-btn', () => setLegendVisible(!state.map.legendVisible));
  document.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (state.map.legendVisible && !hasRoom() && !target.closest('#map-legend-card, #map-legend-toggle-btn')) setLegendVisible(false);
  });
}

function setShortcutsVisible(isVisible) {
  const card = byId('map-shortcuts-card');
  const btn = byId('map-shortcuts-btn');
  if (!card || !btn) return;
  card.hidden = !isVisible;
  btn.setAttribute('aria-expanded', String(isVisible));
}

function setupButtons() {
  onTap('ms-fab-zoom-in', () => state.map.instance?.zoomIn());
  onTap('ms-fab-zoom-out', () => state.map.instance?.zoomOut());
  onTap('ms-fab-recenter', () => {
    clearInspectedMapPoint();
    state.map.instance?.panTo([state.currentLocation.lat, state.currentLocation.lon], { animate: true });
  });
  onTap('map-shortcuts-btn', () => setShortcutsVisible(Boolean(byId('map-shortcuts-card')?.hidden)));
  onTap('map-shortcuts-close', () => setShortcutsVisible(false));
  document.addEventListener('click', (e) => {
    const card = byId('map-shortcuts-card');
    if (!card || card.hidden) return;
    const target = /** @type {Element} */ (e.target);
    if (!target.closest('#map-shortcuts-card, #map-shortcuts-btn')) setShortcutsVisible(false);
  });
  onTap('tab-close-btn', () => {
    state.map._thunderAlertDismissed = true;
    byId('thunderstorm-alert-box')?.style.setProperty('display', 'none');
  });
  onTap('gatb-close-btn', hideRoute);
  onTap('mpw-load-primary-btn', promoteInspectedPointToPrimary);
  onTap('mpw-clear-inspect-btn', clearInspectedMapPoint);
  onTap('mpw-mobile-toggle-btn', () => setPointCardCollapsed(!byId('map-point-weather-card')?.classList.contains('collapsed')));
}

/** Tastatur: Leertaste spielt ab, Pfeile gehen einen Schritt, 1–7 wählen die Ebene, L zeigt die Legende, ? die Hilfe, Esc schließt. */
function setupShortcuts() {
  const overlays = ['precip', 'wind', 'lightning', 'clouds', 'temp', 'pressure', 'pollen'];
  const actions = {
    ' ': toggleRadarPlay,
    ArrowLeft: () => { stopRadarAnimation(); stepRadar(-1); },
    ArrowRight: () => { stopRadarAnimation(); stepRadar(1); },
    '+': () => state.map.instance?.zoomIn(),
    '=': () => state.map.instance?.zoomIn(),
    '-': () => state.map.instance?.zoomOut(),
    l: () => setLegendVisible(!state.map.legendVisible),
    '?': () => setShortcutsVisible(Boolean(byId('map-shortcuts-card')?.hidden)),
    Escape: () => {
      if (byId('map-shortcuts-card') && !byId('map-shortcuts-card').hidden) setShortcutsVisible(false);
      else if (state.map.legendVisible && !hasRoom()) setLegendVisible(false);
      else if (state.map.inspectedPoint) clearInspectedMapPoint();
      else if (isFullscreen()) closeMap();
    }
  };
  document.addEventListener('keydown', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    // Offene Fenster und das Menü schließt core/modalManager.js mit Escape selbst
    if (state.activeTab !== 'tab-map' || e.defaultPrevented || ModalManager.depth || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable || (e.key === ' ' && target.closest('button, a'))) return;
    const overlay = overlays[Number(e.key) - 1];
    const action = overlay ? () => { if (overlay !== 'pollen' || state.pollenProfile.enabled) setMapOverlay(overlay); } : actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!action) return;
    if (e.key !== 'Escape') e.preventDefault();
    action();
  });
}

// --- Vollbild auf dem Handy -----------------------------------------------------------------------------------------------

function enterMobileMapFullscreen() {
  document.body.classList.add('mobile-map-fullscreen-active');
  byId('fullscreen-map-wrapper')?.classList.add('is-fullscreen');
  if (!state.map.inspectedPoint) setPointCardCollapsed(true);
  state.map.instance?.invalidateSize({ animate: false });
  requestAnimationFrame(() => state.map.instance?.invalidateSize({ animate: false }));
}

function exitMobileMapFullscreen() {
  document.body.classList.remove('mobile-map-fullscreen-active');
  byId('fullscreen-map-wrapper')?.classList.remove('is-fullscreen');
  state.map.instance?.invalidateSize({ animate: false });
}

function closeMap() {
  window.switchTab(state.previousTab || 'tab-overview');
}

function setupMobileMapFullscreen() {
  onTap('map-mobile-close-btn', closeMap);
  byId('fullscreen-map-wrapper')?.addEventListener('dblclick', (e) => e.stopPropagation());
}

export { ensureFreshMapRadar };

// Für Tests und die Fehlersuche in der Konsole
Object.assign(window, {
  updatePointWeatherCard, WeatherCanvasEngine, DwdRadarStore, ModelGrid, PollenGrid, showUnifiedRadarFrame, getInterpolatedRadarSpec,
  setMapBaseLayer, setMapOverlay, isMapCurrentlyDark, ensureFreshMapRadar, realignRadarTimelineTimestamps, inspectMapPoint, clearInspectedMapPoint
});
