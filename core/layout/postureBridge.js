/**
 * BEST WEATHER — Native Posture, Hinge & Keyboard Shortcut Bridge
 * Synchronizes iOS 27.1+ `DeviceHinge` / `ReservedRegion` events (via `bw:devicePosture`)
 * and viewport geometry into canonical CSS custom properties and `data-device-profile`.
 * Also mounts the iPhone Duo Tabletop "Alpine Desk Clock" overlay (`70°–135°` posture).
 */

import { classifyDeviceProfile, computeHingeLayout } from './deviceProfile.js';
import { state } from '../state.js';
import { dispatcher, ACTIONS } from '../dispatcher.js';

let _currentPosture = 'flat';
let _currentHingeAngle = null;
let _currentDivisionRect = null;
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

function formatTabletopTemp() {
  const cur = state.weatherData?.current?.temperature_2m;
  if (cur !== null && cur !== undefined && Number.isFinite(Number(cur))) {
    const unit = state.tempUnit === 'F' ? 'F' : 'C';
    const val = unit === 'F' ? (Number(cur) * 9) / 5 + 32 : Number(cur);
    return `${Math.round(val)}°`;
  }
  const heroTxt = document.getElementById('hero-current-temp')?.textContent?.trim();
  if (heroTxt && /^-?\d+(?:[.,]\d+)?$/.test(heroTxt)) {
    return `${Math.round(Number(heroTxt.replace(',', '.')))}°`;
  }
  return '--°';
}

function formatTabletopMinMax() {
  const maxArr = state.weatherData?.daily?.temperature_2m_max;
  const minArr = state.weatherData?.daily?.temperature_2m_min;
  const hi = Array.isArray(maxArr) && maxArr[0] !== null && maxArr[0] !== undefined && Number.isFinite(Number(maxArr[0]))
    ? Number(maxArr[0])
    : null;
  const lo = Array.isArray(minArr) && minArr[0] !== null && minArr[0] !== undefined && Number.isFinite(Number(minArr[0]))
    ? Number(minArr[0])
    : null;
  if (hi !== null && lo !== null) {
    const unit = state.tempUnit === 'F' ? 'F' : 'C';
    const conv = (v) => Math.round(unit === 'F' ? (v * 9) / 5 + 32 : v);
    return `↓ ${conv(lo)}°  ·  ↑ ${conv(hi)}°`;
  }
  const heroHi = document.getElementById('hero-temp-max')?.textContent?.trim();
  const heroLo = document.getElementById('hero-temp-min')?.textContent?.trim();
  if (heroHi && heroLo && heroHi !== '--°' && heroLo !== '--°') {
    return `↓ ${heroLo}  ·  ↑ ${heroHi}`;
  }
  return '';
}

function extractHeroConditionParts() {
  const raw = document.getElementById('hero-condition-text')?.textContent?.trim() || '';
  if (!raw || raw === '—') return { icon: '', label: '' };
  const match = raw.match(/^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*(.*)$/u);
  if (match) {
    return { icon: match[1], label: match[2].trim() };
  }
  return { icon: '', label: raw };
}

function ensureTabletopOverlay() {
  let el = document.getElementById('bw-tabletop-clock');
  if (el) return el;

  el = document.createElement('div');
  el.id = 'bw-tabletop-clock';
  el.className = 'bw-tabletop-clock';
  el.setAttribute('aria-label', 'Alpine Hütten-Wetteruhr');
  el.innerHTML = `
    <div class="bwt-top-pane">
      <div class="bwt-loc" id="bwt-loc-name">Best Weather</div>
      <div class="bwt-time" id="bwt-clock-time">--:--</div>
      <div class="bwt-temp-row">
        <span class="bwt-icon" id="bwt-wx-icon">🌤️</span>
        <span class="bwt-temp" id="bwt-temp-val">--°</span>
      </div>
      <div class="bwt-minmax" id="bwt-minmax-val"></div>
    </div>
    <div class="bwt-hinge-gap" aria-hidden="true"></div>
    <div class="bwt-bottom-deck">
      <div class="bwt-deck-title">Schnellzugriff</div>
      <div class="bwt-deck-grid">
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-overview">☀️ Wetter</button>
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-mountain">🏔️ Bergklima</button>
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-map">🗺️ Live-Radar</button>
        <button type="button" class="bwt-deck-btn" data-bwt-tab="tab-sports">🚴 Sport &amp; GPX</button>
      </div>
      <div class="bwt-deck-actions">
        <button type="button" class="bwt-action-pill" id="bwt-refresh-btn">🔄 Aktualisieren</button>
        <button type="button" class="bwt-action-pill" id="bwt-exit-btn">Vollansicht</button>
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
  const clockEl = document.getElementById('bwt-clock-time');
  const locEl = document.getElementById('bwt-loc-name');
  const tempEl = document.getElementById('bwt-temp-val');
  const mmEl = document.getElementById('bwt-minmax-val');
  const iconEl = document.getElementById('bwt-wx-icon');
  if (!clockEl) return;

  const now = new Date();
  clockEl.textContent = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (locEl) locEl.textContent = state.currentLocation?.name || 'Best Weather';
  if (tempEl) tempEl.textContent = formatTabletopTemp();
  if (mmEl) mmEl.textContent = formatTabletopMinMax();

  const heroCond = extractHeroConditionParts();
  if (iconEl) {
    iconEl.textContent = heroCond.icon || '🌤️';
  }
  if (mmEl) {
    const minMax = formatTabletopMinMax();
    mmEl.textContent = minMax || heroCond.label;
  }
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

export function applyDeviceLayoutProfile() {
  const root = document.documentElement;
  if (!root) return 'phone-compact';

  const w = window.innerWidth || root.clientWidth || 390;
  const h = window.innerHeight || root.clientHeight || 844;
  const profile = classifyDeviceProfile({
    width: w,
    height: h,
    posture: _currentPosture,
    hingeAngle: _currentHingeAngle,
    hasDivision: Boolean(_currentDivisionRect && _currentDivisionRect.width > 0),
    divisionRect: _currentDivisionRect,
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
  if (action === 'search') {
    const searchInput = document.getElementById('location-search-input') || document.getElementById('search-input');
    if (searchInput) {
      searchInput.focus();
      searchInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return true;
    }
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

  // Native iOS 27.1+ DeviceHinge + ReservedRegion event
  window.addEventListener('bw:devicePosture', (ev) => {
    const d = ev?.detail || {};
    _currentHingeAngle = typeof d.hingeAngle === 'number' && Number.isFinite(d.hingeAngle) ? d.hingeAngle : null;
    if (typeof d.posture === 'string') {
      const prev = _currentPosture;
      _currentPosture = d.posture.toLowerCase();
      if ((_currentPosture === 'tabletop' || _currentPosture === 'tent') && prev !== _currentPosture) {
        _tabletopDismissed = false;
        delete document.documentElement.dataset.tabletopDismissed;
      }
    }
    _currentDivisionRect = d.divisionRect && typeof d.divisionRect === 'object' ? d.divisionRect : null;
    scheduleSync();
  });

  // Native iPad/Mac keyboard command bridge
  window.addEventListener('bw:nativeShortcut', (ev) => {
    if (ev?.detail?.action) handleShortcutAction(ev.detail.action);
  });

  // Browser / iPad / Mac keyboard shortcuts (⌘1–5, ⌘K, ⌘R)
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable) return;

    if (e.key >= '1' && e.key <= '5') {
      if (handleShortcutAction(`tab-${e.key}`)) e.preventDefault();
    } else if (e.key.toLowerCase() === 'k') {
      if (handleShortcutAction('search')) e.preventDefault();
    }
  });

  // Keep tabletop clock live as soon as weather/location updates arrive
  dispatcher.on(ACTIONS.WEATHER_UPDATED, () => {
    setTimeout(updateTabletopData, 0);
  });
  dispatcher.on(ACTIONS.LOCATION_LOADED, () => {
    setTimeout(updateTabletopData, 0);
  });

  window.__setDeviceProfileOverride = (profile) => {
    _currentOverride = profile || null;
    _tabletopDismissed = false;
    delete document.documentElement.dataset.tabletopDismissed;
    return applyDeviceLayoutProfile();
  };
  window.__updateTabletopData = updateTabletopData;
}
