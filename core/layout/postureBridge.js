/**
 * BEST WEATHER — Haltung des Geräts, Tastenkürzel und Tischuhr
 *
 * Setzt aus Fenstergröße und Gelenk (iOS-App: Ereignis `bw:devicePosture`) das Geräteprofil `data-device-profile` und
 * die Lage des Gelenks für das Stylesheet. Halb geklappt zeigt das iPhone Duo eine Uhr mit Wetter.
 */

import { describeNow } from '../conditions.js';
import { formatTemp } from '../domUtils.js';
import { getTodayDailyIndex } from '../forecastIndex.js';
import { isNativeMacApp } from '../nativeBridge.js';
import { radarRateAt } from '../rainRadar.js';
import { state } from '../state.js';
import { onWeatherUpdated } from '../weatherUpdates.js';
import { classifyDeviceProfile, classifyPosture, computeHingeLayout, computeTabletopLayout } from './deviceProfile.js';

let _currentPosture = 'flat';
let _currentDivisionRect = null;
let _isMac = false;
let _currentOverride = null;
let _tabletopDismissed = false;
let _clockTimer = null;
let _initialized = false;

function readQueryOverride() {
  try {
    const p = new URLSearchParams(window.location.search).get('posture');
    return p ? p.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

function ensureTabletopOverlay() {
  let el = document.getElementById('bw-tabletop-clock');
  if (el) return el;

  el = document.createElement('div');
  el.id = 'bw-tabletop-clock';
  el.className = 'bw-tabletop-clock';
  el.setAttribute('aria-label', 'Uhr mit Wetter');
  el.innerHTML = `
    <div class="bwt-top-pane">
      <div class="bwt-loc" id="bwt-loc-name"></div>
      <div class="bwt-time" id="bwt-clock-time"></div>
      <div class="bwt-temp-row">
        <span class="bwt-icon" id="bwt-wx-icon" role="img"></span>
        <span class="bwt-temp" id="bwt-temp-val">–</span>
      </div>
      <div class="bwt-minmax" id="bwt-minmax-val"></div>
    </div>
    <div class="bwt-hinge-gap" aria-hidden="true"></div>
    <div class="bwt-bottom-deck">
      <div class="bwt-deck-grid">
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-overview">☀️ Übersicht</button>
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-mountain">📊 Wetter Details</button>
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-sports">🚴 Sport</button>
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-map">🗺️ Karte</button>
      </div>
      <div class="bwt-deck-actions">
        <button type="button" class="action-btn action-btn-secondary" id="bwt-refresh-btn">🔄 Neu laden</button>
        <button type="button" class="action-btn action-btn-secondary" id="bwt-exit-btn">Uhr schließen</button>
      </div>
    </div>
  `;

  el.querySelectorAll('[data-bwt-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-bwt-tab');
      _tabletopDismissed = true;
      document.documentElement.dataset.tabletopDismissed = '1';
      if (targetTab && typeof window.switchTab === 'function') {
        window.switchTab(targetTab);
      }
      updateTabletopVisibility();
    });
  });

  el.querySelector('#bwt-refresh-btn')?.addEventListener('click', () => {
    if (typeof window.loadLocation === 'function' && state.currentLocation) {
      window.loadLocation(state.currentLocation, { forceRefresh: true });
    }
    updateTabletopData();
  });

  el.querySelector('#bwt-exit-btn')?.addEventListener('click', () => {
    _tabletopDismissed = true;
    document.documentElement.dataset.tabletopDismissed = '1';
    updateTabletopVisibility();
  });

  el.querySelector('.bwt-top-pane')?.addEventListener('click', () => {
    if (!el.classList.contains('is-tent')) return;
    _tabletopDismissed = true;
    document.documentElement.dataset.tabletopDismissed = '1';
    updateTabletopVisibility();
  });

  document.body.appendChild(el);
  return el;
}

function updateTabletopData() {
  const clock = document.getElementById('bwt-clock-time');
  if (!clock) return;
  const set = (id, text) => { document.getElementById(id).textContent = text; };
  clock.textContent = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  set('bwt-loc-name', state.currentLocation.name);
  const weather = state.weatherData;
  const temp = (value) => (Number.isFinite(value) ? formatTemp(value, { unit: state.unit, withUnit: false }) : '–');
  const now = weather?.current ? describeNow(weather, radarRateAt(state.rainRadar, Date.now())) : null;
  const today = weather ? getTodayDailyIndex(weather.daily).idx : 0;
  set('bwt-temp-val', temp(weather?.current?.temperature_2m));
  set('bwt-wx-icon', now?.icon || '');
  document.getElementById('bwt-wx-icon').setAttribute('aria-label', now?.label || '');
  set('bwt-minmax-val', weather ? `Heute ${temp(weather.daily.temperature_2m_min?.[today])} bis ${temp(weather.daily.temperature_2m_max?.[today])}` : 'Keine Wetterdaten');
}

function updateTabletopVisibility() {
  const profile = document.documentElement.dataset.deviceProfile;
  const shouldShow = (profile === 'duo-tabletop' || profile === 'duo-tent') && !_tabletopDismissed;
  const el = shouldShow ? ensureTabletopOverlay() : document.getElementById('bw-tabletop-clock');
  if (!el) return;
  el.classList.toggle('is-active', shouldShow);
  el.classList.toggle('is-tent', profile === 'duo-tent');
  if (shouldShow) {
    updateTabletopData();
    if (!_clockTimer) {
      _clockTimer = setInterval(updateTabletopData, 15000);
    }
  } else if (_clockTimer) {
    clearInterval(_clockTimer);
    _clockTimer = null;
  }
}

function applyDeviceLayoutProfile() {
  const root = document.documentElement;
  if (!root) return 'phone-compact';

  const w = window.innerWidth || root.clientWidth || 390;
  const h = window.innerHeight || root.clientHeight || 844;
  const profile = classifyDeviceProfile({
    width: w,
    height: h,
    posture: _currentPosture,
    isMac: _isMac,
    overrideProfile: _currentOverride
  });

  root.dataset.deviceProfile = profile;
  root.dataset.posture = profile === 'duo-tabletop'
    ? 'tabletop'
    : (profile === 'duo-tent' ? 'tent' : (profile === 'duo-book' ? 'book' : _currentPosture));
  root.dataset.orientation = w >= h ? 'landscape' : 'portrait';
  root.style.setProperty('--bw-vw', `${w}px`);
  root.style.setProperty('--bw-vh', `${h}px`);

  if (profile === 'duo-inner' || profile === 'duo-book') {
    const defaultGap = profile === 'duo-book' ? 38 : 24;
    const hinge = computeHingeLayout({ width: w, divisionRect: _currentDivisionRect, defaultGap });
    root.style.setProperty('--bw-hinge-x', `${hinge.hingeX}px`);
    root.style.setProperty('--bw-hinge-w', `${hinge.hingeW}px`);
    root.style.setProperty('--bw-pane-left', `${hinge.leftPaneW}px`);
    root.style.setProperty('--bw-pane-right', `${hinge.rightPaneW}px`);
  } else {
    root.style.setProperty('--bw-hinge-x', '50%');
    root.style.setProperty('--bw-hinge-w', '0px');
    root.style.setProperty('--bw-pane-left', `${w}px`);
    root.style.setProperty('--bw-pane-right', `${w}px`);
  }
  if (profile === 'duo-tabletop') {
    const { hingeY, hingeH } = computeTabletopLayout({ height: h, divisionRect: _currentDivisionRect });
    root.style.setProperty('--bw-hinge-y', `${hingeY}px`);
    root.style.setProperty('--bw-hinge-h', `${hingeH}px`);
  }

  updateTabletopVisibility();
  return profile;
}

function handleShortcutAction(action) {
  const tabMap = {
    'tab-1': 'tab-overview',
    'tab-2': 'tab-mountain',
    'tab-3': 'tab-sports',
    'tab-4': 'tab-map',
    'tab-5': 'tab-settings'
  };
  if (tabMap[action] && typeof window.switchTab === 'function') {
    window.switchTab(tabMap[action]);
    return true;
  }
  if (action === 'refresh' && typeof window.loadLocation === 'function' && state.currentLocation) {
    window.loadLocation(state.currentLocation, { forceRefresh: true });
    return true;
  }
  return false;
}

export function initPostureBridge() {
  if (_initialized || typeof window === 'undefined') return;
  _initialized = true;

  _isMac = isNativeMacApp();
  _currentOverride = readQueryOverride();
  applyDeviceLayoutProfile();

  let rafId = 0;
  const scheduleSync = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      applyDeviceLayoutProfile();
    });
  };

  window.addEventListener('resize', scheduleSync, { passive: true });
  window.addEventListener('orientationchange', () => {
    setTimeout(scheduleSync, 80);
    setTimeout(scheduleSync, 280);
  }, { passive: true });

  // iOS-App: Winkel und Lage des Gelenks
  window.addEventListener('bw:devicePosture', (/** @type {CustomEvent} */ ev) => {
    const d = ev?.detail || {};
    _currentDivisionRect = d.divisionRect && typeof d.divisionRect === 'object' ? d.divisionRect : null;
    const prev = _currentPosture;
    _currentPosture = classifyPosture({ divisionRect: _currentDivisionRect, hingeAngle: d.hingeAngle });
    // Wer die Uhr schließt, sieht sie erst wieder, wenn das Gerät zwischendurch anders stand
    const isClock = (posture) => posture === 'tabletop' || posture === 'tent';
    if (isClock(_currentPosture) && !isClock(prev)) {
      _tabletopDismissed = false;
      delete document.documentElement.dataset.tabletopDismissed;
    }
    if (typeof d.isMac === 'boolean') _isMac = d.isMac;
    scheduleSync();
  });

  // Tastenkürzel aus dem Menü der iOS-App
  window.addEventListener('bw:nativeShortcut', (/** @type {CustomEvent} */ ev) => {
    if (ev?.detail?.action) handleShortcutAction(ev.detail.action);
  });

  // Tastenkürzel ⌘1 bis ⌘5 und ⌘, (Einstellungen); ⌘K öffnet die Schnellsuche (features/search.js)
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || /** @type {HTMLElement | null} */ (document.activeElement)?.isContentEditable) return;

    if (e.key >= '1' && e.key <= '5' && handleShortcutAction(`tab-${e.key}`)) e.preventDefault();
    else if (e.key === ',' && handleShortcutAction('tab-5')) e.preventDefault();
  });

  onWeatherUpdated(updateTabletopData);
}
