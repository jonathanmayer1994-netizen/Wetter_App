/**
 * BEST WEATHER — Search & Spotlight Feature Module (Task 1a)
 * Handles live geocoding autocomplete, Apple Spotlight (⌘K) quick search,
 * GPS reverse-geocoding, and recent searches persistence.
 */

import { state } from '../core/state.js';
import { OFFICIAL_KNOWN_ELEVATIONS } from '../core/constants.js';
import { AlpineStorage } from '../storage.js';
import { resilientFetch, escapeHtml } from '../httpClient.js';
import { haversineDistanceKm } from '../core/domUtils.js';
export { haversineDistanceKm };
import { MicroEngine } from '../microEngine.js';
import { toggleFavoriteLocation } from './favorites.js';
import { isNativeIosApp, getNativeGeolocationPermission, getNativeCurrentPosition } from '../core/nativeBridge.js';

let onLoadLocationCallback = null;
let onRenderOverviewCallback = null;
let onRenderAdaptiveTab2Callback = null;

export async function resolvePostcodeForLocation(lat, lon) {
  const numLat = Number(lat);
  const numLon = Number(lon);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLon)) return '';
  try {
    const data = await resilientFetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${numLat.toFixed(3)}&longitude=${numLon.toFixed(3)}&localityLanguage=de`,
      {
        cacheKey: `plz_v2_${numLat.toFixed(3)}_${numLon.toFixed(3)}`,
        ttlMs: 30 * 24 * 60 * 60 * 1000,
        persist: true
      }
    );
    if (!data || !data.postcode) return '';
    if (String(data.lookupSource || '').toLowerCase().includes('ip')) return '';
    if (Number.isFinite(data.latitude) && Number.isFinite(data.longitude)) {
      if (Math.abs(data.latitude - numLat) > 0.5 || Math.abs(data.longitude - numLon) > 0.5) {
        return '';
      }
    }
    return String(data.postcode).trim();
  } catch (_) {
    return '';
  }
}

function isSameLocation(a, b) {
  if (!a || !b) return false;
  const aLat = Number(a.lat ?? a.latitude);
  const aLon = Number(a.lon ?? a.longitude);
  const bLat = Number(b.lat ?? b.latitude);
  const bLon = Number(b.lon ?? b.longitude);
  if (Number.isFinite(aLat) && Number.isFinite(aLon) && Number.isFinite(bLat) && Number.isFinite(bLon)) {
    return Math.abs(aLat - bLat) < 0.02 && Math.abs(aLon - bLon) < 0.02;
  }
  return Boolean(a.name && b.name && a.name.toLowerCase() === b.name.toLowerCase());
}

function buildSearchRegionSubtitle(item) {
  const nameLower = String(item?.name || '').toLowerCase();
  const localArea = [item.admin4, item.admin3, item.admin2].find(
    v => v && String(v).trim().toLowerCase() !== nameLower
  );
  const adminPart = [item.admin1, item.country].filter(Boolean).join(', ');
  if (localArea && adminPart) return `${localArea} · ${adminPart}`;
  return adminPart || localArea || '';
}

function syncSearchDropdownMaxHeight(dropdown) {
  if (!dropdown) return;
  if (typeof window === 'undefined' || window.innerWidth > 768) {
    dropdown.style.maxHeight = '';
    return;
  }
  const vvHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const rect = dropdown.getBoundingClientRect();
  if (rect.top > 0) {
    const avail = Math.max(180, Math.floor(vvHeight - rect.top - 14));
    dropdown.style.maxHeight = `${avail}px`;
  }
}

function setSearchDropdownOpen(dropdown, isOpen) {
  if (!dropdown) return;
  dropdown.style.display = isOpen ? 'block' : 'none';
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('search-dropdown-open', Boolean(isOpen));
  }
  if (isOpen) {
    requestAnimationFrame(() => syncSearchDropdownMaxHeight(dropdown));
  } else {
    dropdown.style.maxHeight = '';
  }
}

async function fetchElevationPoint(lat, lon) {
  try {
    const elData = await resilientFetch(
      `https://api.open-meteo.com/v1/elevation?latitude=${Number(lat).toFixed(3)}&longitude=${Number(lon).toFixed(3)}`,
      { ttlMs: 30 * 24 * 60 * 60 * 1000, persist: true }
    );
    if (elData && elData.elevation && elData.elevation[0] !== undefined) {
      return Math.round(elData.elevation[0]);
    }
  } catch (_) {}
  return 500;
}

export function initSearchHandlers({ onLoadLocation, onRenderOverview, onRenderAdaptiveTab2 }) {
  if (onLoadLocation) onLoadLocationCallback = onLoadLocation;
  if (onRenderOverview) onRenderOverviewCallback = onRenderOverview;
  if (onRenderAdaptiveTab2) onRenderAdaptiveTab2Callback = onRenderAdaptiveTab2;
}

export function selectExactLocation(loc, { addToRecents = true } = {}) {
  // Aktueller GPS-Standort und Kartenpunkte sind kein Teil der Suche und werden nie im Verlauf gespeichert
  if (addToRecents && loc && !loc.isGps && !loc.isMapPoint && !/^Mein Standort/i.test(loc.name || '') && !/^(?:Kartenpunkt|Bergpunkt)/i.test(loc.name || '')) {
    addSpotlightRecent(loc);
  }
  if (onLoadLocationCallback) {
    onLoadLocationCallback(loc);
  } else if (window.loadLocation) {
    window.loadLocation(loc);
  }
}

export function getSpotlightRecents() {
  const raw = AlpineStorage.safeGetItem('alpine_recent_searches', []);
  if (!Array.isArray(raw)) return [];
  // Bereinigt historischen Speicher: Schließt GPS-Standorte und Kartenpunkte strikt aus
  const sanitized = raw.filter(item => 
    item && item.name && 
    !item.isGps && 
    !item.isMapPoint && 
    !/^Mein Standort/i.test(item.name) && 
    !/^(?:Kartenpunkt|Bergpunkt)/i.test(item.name)
  );
  if (sanitized.length !== raw.length) {
    AlpineStorage.safeSetItem('alpine_recent_searches', sanitized);
  }
  return sanitized;
}

export function addSpotlightRecent(loc) {
  if (!loc || !loc.name) return;
  // Der aktuelle Ort ist kein Teil der Suche und erscheint niemals im Suchverlauf oder in den Suchergebnissen
  if (loc.isGps || loc.isMapPoint || /^Mein Standort/i.test(loc.name) || /^(?:Kartenpunkt|Bergpunkt)/i.test(loc.name)) {
    return;
  }
  try {
    let list = getSpotlightRecents();
    if (!Array.isArray(list)) list = [];
    list = list.filter(item => !isSameLocation(item, loc));
    list.unshift({
      name: loc.name,
      lat: loc.lat,
      lon: loc.lon,
      elevation: loc.elevation,
      isMountain: !!loc.isMountain,
      country: loc.country || '',
      postcode: loc.postcode || '',
      regionLabel: loc.regionLabel || ''
    });
    AlpineStorage.safeSetItem('alpine_recent_searches', list.slice(0, 5));
  } catch (e) {}
}

export function renderSpotlightRecentsUI() {
  const box = document.getElementById('spotlight-recent-chips');
  const listElem = document.getElementById('spotlight-recent-list');
  if (!box || !listElem) return;
  const recents = getSpotlightRecents();
  if (recents.length === 0) {
    box.style.display = 'none';
    return;
  }
  listElem.innerHTML = recents.map(r => {
    const elevNum = Number(r.elevation);
    const elevHtml = (r.elevation !== null && r.elevation !== undefined && r.elevation !== '' && Number.isFinite(elevNum))
      ? `<span style="opacity:0.65; font-size:10px;">${Math.round(elevNum).toLocaleString('de-DE')}m</span>`
      : '';
    return `
    <button type="button" class="recent-chip" data-recent="${escapeHtml(r.name)}">
      <span>${r.isMountain ? '🏔️' : '🏙️'}</span>
      <span>${escapeHtml(r.name)}</span>
      ${r.postcode ? `<span class="dd-postcode">${escapeHtml(r.postcode)}</span>` : ''}
      ${elevHtml}
    </button>
  `;
  }).join('');
  box.style.display = 'flex';

  listElem.querySelectorAll('.recent-chip').forEach((btn, idx) => {
    btn.onclick = () => {
      const targetLoc = recents[idx];
      if (targetLoc) {
        selectExactLocation(targetLoc);
        const modal = document.getElementById('spotlight-modal-overlay');
        if (modal) modal.style.display = 'none';
      }
    };
  });
}

export function renderSearchRecentsAndPresetsDropdown() {
  const dropdown = document.getElementById('search-results-dropdown');
  const input = document.getElementById('location-search-input');
  if (!dropdown) return;

  const recents = getSpotlightRecents();
  const favs = Array.isArray(state.favorites) ? state.favorites : [];
  const presets = [
    { name: 'Zugspitze', lat: 47.421, lon: 10.985, elevation: 2962, isMountain: true, country: 'Deutschland' },
    { name: 'Matterhorn', lat: 45.976, lon: 7.658, elevation: 4478, isMountain: true, country: 'Schweiz' },
    { name: 'Großglockner', lat: 47.074, lon: 12.695, elevation: 3798, isMountain: true, country: 'Österreich' },
    { name: 'Nebelhorn', lat: 47.422, lon: 10.342, elevation: 2224, isMountain: true, country: 'Deutschland' },
    { name: 'München', lat: 48.137, lon: 11.575, elevation: 519, isMountain: false, country: 'Deutschland' }
  ];

  let html = `<div class="recent-searches-box">`;

  if (favs.length > 0) {
    html += `
      <div class="recent-header-row">
        <span>⭐ Deine Favoriten</span>
      </div>
      <div class="recent-presets-row" style="margin-bottom:6px;">
    `;
    favs.forEach((f, idx) => {
      const eleTxt = Number.isFinite(Number(f.elevation)) ? `${Math.round(Number(f.elevation))}m` : '';
      const plzTxt = f.postcode ? ` · ${escapeHtml(f.postcode)}` : '';
      html += `
        <button type="button" class="recent-preset-chip search-fav-chip" data-fav-idx="${idx}">
          ${f.isMountain ? '🏔️' : '🏙️'} ${escapeHtml(f.name)}${plzTxt} ${eleTxt ? `<span style="opacity:0.65; font-size:10px;">${eleTxt}</span>` : ''}
        </button>
      `;
    });
    html += `</div>`;
  }

  if (recents && recents.length > 0) {
    html += `
      <div class="recent-header-row">
        <span>⏱️ Zuletzt gesucht</span>
        <button type="button" class="recent-clear-btn" id="search-clear-recents-btn">Verlauf löschen</button>
      </div>
      <div class="recent-list-container">
    `;
    recents.forEach((item, idx) => {
      const icon = item.isMountain ? '🏔️' : '🏙️';
      const subText = item.regionLabel || item.country || (item.isMountain ? 'Berg / Gipfel' : 'Ort');
      html += `
        <div class="dropdown-item recent-search-item" data-idx="${idx}">
          <div style="display:flex; align-items:center; gap:8px; min-width:0;">
            <span style="font-size:16px;">${icon}</span>
            <div style="min-width:0;">
              <div class="dropdown-city">${escapeHtml(item.name)} ${item.postcode ? `<span class="dd-postcode">${escapeHtml(item.postcode)}</span>` : ''}</div>
              <div class="dropdown-region">${escapeHtml(subText)}</div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="dropdown-elevation">${item.elevation ? item.elevation.toLocaleString('de-DE') + ' m' : ''}</span>
            <button type="button" class="recent-item-del" data-del-name="${escapeHtml(item.name)}" title="Aus Verlauf entfernen">✕</button>
          </div>
        </div>
      `;
    });
    html += `</div>`;
  }

  html += `
    <div class="recent-header-row" style="margin-top:4px;">
      <span>🏔️ Beliebte Gipfel & Orte</span>
    </div>
    <div class="recent-presets-row">
  `;

  presets.forEach((p, idx) => {
    html += `
      <button type="button" class="recent-preset-chip" data-preset-idx="${idx}">
        ${p.isMountain ? '🏔️' : '🏙️'} ${escapeHtml(p.name)} <span style="opacity:0.65; font-size:10px;">${p.elevation}m</span>
      </button>
    `;
  });

  html += `</div></div>`;

  dropdown.innerHTML = html;
  setSearchDropdownOpen(dropdown, true);

  // Event handlers for saved favorites inside search dropdown
  dropdown.querySelectorAll('.search-fav-chip[data-fav-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.favIdx, 10);
      if (favs[idx]) {
        setSearchDropdownOpen(dropdown, false);
        if (input) input.blur();
        selectExactLocation(favs[idx]);
      }
    });
  });

  // Event handlers for recents
  if (recents && recents.length > 0) {
    const clearRecentsBtn = dropdown.querySelector('#search-clear-recents-btn');
    if (clearRecentsBtn) {
      clearRecentsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        AlpineStorage.safeSetItem('alpine_recent_searches', []);
        renderSearchRecentsAndPresetsDropdown();
        renderSpotlightRecentsUI();
      });
    }

    dropdown.querySelectorAll('.recent-search-item').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.recent-item-del')) return;
        const idx = parseInt(row.dataset.idx, 10);
        const item = recents[idx];
        if (item) {
          setSearchDropdownOpen(dropdown, false);
          if (input) {
            input.value = '';
            input.blur();
          }
          selectExactLocation(item);
        }
      });
    });

    dropdown.querySelectorAll('.recent-item-del').forEach(delBtn => {
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nameToDel = delBtn.dataset.delName;
        let list = getSpotlightRecents();
        list = list.filter(r => r.name !== nameToDel);
        AlpineStorage.safeSetItem('alpine_recent_searches', list);
        renderSearchRecentsAndPresetsDropdown();
        renderSpotlightRecentsUI();
      });
    });
  }

  // Event handlers for presets
  dropdown.querySelectorAll('.recent-preset-chip').forEach(chip => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(chip.dataset.presetIdx, 10);
      const p = presets[idx];
      if (p) {
        setSearchDropdownOpen(dropdown, false);
        if (input) {
          input.value = '';
          input.blur();
        }
        selectExactLocation(p);
      }
    });
  });
}

export function determineIfMountain(name, featureCode, elevation) {
  const n = name.toLowerCase();
  if (Object.hasOwn(OFFICIAL_KNOWN_ELEVATIONS, n) && OFFICIAL_KNOWN_ELEVATIONS[n].isMountain !== undefined) {
    return OFFICIAL_KNOWN_ELEVATIONS[n].isMountain;
  }
  if (featureCode && featureCode.startsWith('PPL')) {
    return false;
  }
  if (featureCode === 'MT' || featureCode === 'PK' || featureCode === 'PASS' || featureCode === 'MTS' || featureCode === 'HLL' || featureCode === 'RDGE') {
    return true;
  }
  if (n.includes('spitze') || n.includes('horn') || n.includes('kogel') || n.includes('gipfel') || n.includes('wand') || n.includes('grat') || n.includes('massiv') || n.includes('berg')) {
    return true;
  }
  if (elevation >= 1300 && (!featureCode || !featureCode.startsWith('PPL'))) {
    return true;
  }
  return false;
}

const GPS_PERM_META_KEY = 'best_weather_gps_permission_v1';
const GPS_FRESH_WINDOW_MS = 3 * 60 * 1000;
let _gpsWatchId = null;
let _lastGpsTapMs = 0;
let _iosGpsHintShown = false;

function showIosGpsTipOnce() {
  if (_iosGpsHintShown || typeof document === 'undefined') return;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return;
  _iosGpsHintShown = true;
  if (AlpineStorage.safeGetItem('bw_ios_gps_tip_dismissed') === 'true') return;

  const existing = document.getElementById('bw-ios-gps-tip');
  if (existing) return;
  const tip = document.createElement('div');
  tip.id = 'bw-ios-gps-tip';
  tip.style.cssText = 'position:fixed;bottom:84px;left:16px;right:16px;max-width:420px;margin:0 auto;z-index:10000;background:rgba(15,23,42,0.95);border:1px solid rgba(56,189,248,0.4);border-radius:14px;padding:10px 14px;color:#e2e8f0;font-size:12px;line-height:1.4;display:flex;align-items:center;justify-content:space-between;gap:10px;box-shadow:0 10px 28px rgba(0,0,0,0.45);';
  tip.innerHTML = '<span>📍 <strong>iPhone-Tipp:</strong> Damit iOS nicht erneut fragt: <em>Einstellungen → Datenschutz → Ortungsdienste → Safari-Websites → Beim Verwenden der App</em>.</span><button type="button" style="background:rgba(56,189,248,0.2);border:1px solid rgba(56,189,248,0.4);color:#7dd3fc;border-radius:8px;padding:4px 8px;font-weight:700;cursor:pointer;flex-shrink:0;">OK</button>';
  tip.querySelector('button').addEventListener('click', () => {
    AlpineStorage.safeSetItem('bw_ios_gps_tip_dismissed', 'true');
    tip.remove();
  });
  document.body.appendChild(tip);
  setTimeout(() => { if (tip.parentNode) tip.remove(); }, 10000);
}

const GPS_MOVED_THRESHOLD_KM = 2.0;
let _gpsWatchResolveInFlight = false;

async function resolveGpsLocationDetails(lat, lon, fallback = null) {
  const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
  const canReuseFallback =
    fallback &&
    Number.isFinite(fallback.elevation) &&
    haversineDistanceKm(fallback.lat, fallback.lon, lat, lon) < GPS_MOVED_THRESHOLD_KM &&
    fallback.name &&
    fallback.name !== 'Mein Standort';

  if (canReuseFallback) {
    return {
      ...fallback,
      lat,
      lon,
      isGps: true,
      updatedAt: Date.now()
    };
  }

  let gpsElev = isOfflineNow
    ? (Number.isFinite(Number(fallback?.elevation)) ? Number(fallback.elevation) : 500)
    : await fetchElevationPoint(lat, lon);
  let locationName = 'Mein Standort';

  if (!isOfflineNow) {
    try {
      const revData = await resilientFetch(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&localityLanguage=de`,
        { ttlMs: 24 * 60 * 60 * 1000, persist: true }
      );
      const place = revData && (revData.locality || revData.city || revData.principalSubdivision);
      if (place) {
        locationName = `Mein Standort (${place})`;
      }
    } catch (_) {}
  }

  return {
    name: locationName,
    lat,
    lon,
    elevation: gpsElev,
    isMountain: gpsElev >= 1000,
    isGps: true,
    updatedAt: Date.now()
  };
}

function persistGpsLocation(locObj) {
  if (!locObj || !Number.isFinite(locObj.lat) || !Number.isFinite(locObj.lon)) return;
  AlpineStorage.setMeta('best_weather_last_gps', locObj);
  AlpineStorage.safeSetItem('best_weather_last_gps', locObj);
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('bestweather:gps-updated', { detail: locObj }));
  }
}

function ensureGpsWatch() {
  if (isNativeIosApp()) return;
  if (_gpsWatchId !== null || !('geolocation' in navigator) || typeof navigator.geolocation.watchPosition !== 'function') return;
  try {
    _gpsWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const cached = AlpineStorage.safeGetItem('best_weather_last_gps', null);
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        const distKm = cached ? haversineDistanceKm(cached.lat, cached.lon, lat, lon) : Infinity;

        if (distKm < GPS_MOVED_THRESHOLD_KM && cached?.name && cached.name !== 'Mein Standort') {
          const refreshed = { ...cached, lat, lon, isGps: true, updatedAt: Date.now() };
          AlpineStorage.safeSetItem('best_weather_last_gps', refreshed);
          AlpineStorage.setMeta('best_weather_last_gps', refreshed);
          return;
        }

        if (_gpsWatchResolveInFlight) return;
        _gpsWatchResolveInFlight = true;
        try {
          const resolved = await resolveGpsLocationDetails(lat, lon, null);
          persistGpsLocation(resolved);
        } finally {
          _gpsWatchResolveInFlight = false;
        }
      },
      () => {},
      { enableHighAccuracy: false, maximumAge: 180000, timeout: 15000 }
    );
  } catch (_) {}
}

/**
 * Stiller GPS-Abgleich im Hintergrund (nur bei bereits dauerhaft erteilter Freigabe),
 * aktualisiert best_weather_last_gps für Push & Morgenbericht ohne einen gesuchten Ort im UI zu überschreiben.
 */
function acquireCurrentPosition(options = {}) {
  if (isNativeIosApp()) {
    return getNativeCurrentPosition(options);
  }
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      const err = new Error('Geolocation nicht unterstützt');
      err.code = 2;
      reject(err);
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

export async function refreshGpsForPushSilently({ force = false } = {}) {
  if (!isNativeIosApp() && !('geolocation' in navigator)) return null;
  const permState = await getGeolocationPermissionState();
  if (permState !== 'granted' && !force) return null;

  if (permState === 'granted') {
    ensureGpsWatch();
  }

  try {
    const pos = await acquireCurrentPosition({ enableHighAccuracy: false, maximumAge: force ? 0 : 120000, timeout: 8000 });
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;
    AlpineStorage.setMeta(GPS_PERM_META_KEY, { status: 'granted', updatedAt: Date.now() });
    AlpineStorage.safeSetItem('bw_gps_confirmed', 'true');

    const cached = AlpineStorage.safeGetItem('best_weather_last_gps', null);
    const distKm = cached ? haversineDistanceKm(cached.lat, cached.lon, lat, lon) : Infinity;
    const needsResolve =
      force ||
      distKm >= GPS_MOVED_THRESHOLD_KM ||
      !cached?.name ||
      cached.name === 'Mein Standort' ||
      !Number.isFinite(cached?.elevation);

    const updated = needsResolve
      ? await resolveGpsLocationDetails(lat, lon, distKm < GPS_MOVED_THRESHOLD_KM ? cached : null)
      : { ...cached, lat, lon, isGps: true, updatedAt: Date.now() };

    persistGpsLocation(updated);
    return updated;
  } catch (_) {
    return null;
  }
}

async function getGeolocationPermissionState() {
  if (isNativeIosApp()) {
    return (await getNativeGeolocationPermission()) || 'prompt';
  }
  if (typeof navigator === 'undefined' || !navigator.permissions || typeof navigator.permissions.query !== 'function') {
    return 'unsupported';
  }
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    return status && status.state ? status.state : 'unsupported';
  } catch (_) {
    return 'unsupported';
  }
}

export async function triggerExactGps(options = {}) {
  const isStartup = !!(options && options.isStartup);
  const quickGpsBtn = document.getElementById('quick-gps-btn');

  if (!isNativeIosApp() && !('geolocation' in navigator)) {
    if (!isStartup) {
      alert('Geolocation wird von diesem Browser nicht unterstützt.');
    }
    return;
  }

  // Beim App-Start: NIEMALS unaufgefordert nach Geolocation fragen, falls nicht dauerhaft 'granted'
  if (isStartup) {
    const prevLsGps = AlpineStorage.safeGetItem('best_weather_last_gps', null);
    const [permState, storedPerm, idbLastGps] = await Promise.all([
      getGeolocationPermissionState(),
      AlpineStorage.getMeta(GPS_PERM_META_KEY, null),
      AlpineStorage.getMeta('best_weather_last_gps', null)
    ]);

    if (permState === 'denied' || (storedPerm && storedPerm.status === 'denied')) {
      AlpineStorage.setMeta(GPS_PERM_META_KEY, { status: 'denied', updatedAt: Date.now() });
      return;
    }

    const cachedGps = prevLsGps || idbLastGps;
    if (cachedGps) {
      if (!prevLsGps && idbLastGps) {
        AlpineStorage.safeSetItem('best_weather_last_gps', idbLastGps);
      }
      // Der bestätigte GPS-Standort wurde beim Start bereits sofort geladen!
    }

    // Nur wenn das System Geolocation bereits DAUERHAFT freigegeben hat ('granted'),
    // dürfen wir geräuschlos im Hintergrund ohne Popup die Koordinate abgleichen.
    // Bei 'prompt' oder 'unsupported' darf beim Start KEIN System-Popup erscheinen!
    if (permState !== 'granted') {
      return;
    }
    ensureGpsWatch();
  } else {
    const now = Date.now();
    const isForceRefresh = (now - _lastGpsTapMs) < 3500;
    _lastGpsTapMs = now;
    const cachedGps = AlpineStorage.safeGetItem('best_weather_last_gps', null);
    const isFreshFix = cachedGps && Number.isFinite(cachedGps.lat) && Number.isFinite(cachedGps.lon) &&
      cachedGps.updatedAt && (now - cachedGps.updatedAt) < GPS_FRESH_WINDOW_MS;

    if (isFreshFix && !isForceRefresh) {
      // Frischer bestätigter Fix vorhanden -> sofort ohne neuen iOS-System-Dialog anwenden!
      selectExactLocation(cachedGps, { addToRecents: false });
      return;
    }

    if (quickGpsBtn) {
      quickGpsBtn.style.opacity = '0.7';
      quickGpsBtn.classList.add('is-locating');
      const txt = quickGpsBtn.querySelector('.hgp-text, .sig-text');
      if (txt) txt.innerText = 'Ermittle... 🛰️';
    }
  }

  const wasAlreadyConfirmed = AlpineStorage.safeGetItem('bw_gps_confirmed') === 'true';
  const promptStartedAt = Date.now();

  try {
    const pos = await acquireCurrentPosition({ enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;

    // Bestätigung dauerhaft in LocalStorage + IndexedDB sichern (für immer pro iPhone)
    AlpineStorage.setMeta(GPS_PERM_META_KEY, { status: 'granted', updatedAt: Date.now() });
    AlpineStorage.safeSetItem('bw_gps_confirmed', 'true');

    if (!isNativeIosApp() && !isStartup && wasAlreadyConfirmed && (Date.now() - promptStartedAt) > 1800) {
      const curPerm = await getGeolocationPermissionState();
      if (curPerm === 'prompt') showIosGpsTipOnce();
    }
    if ((await getGeolocationPermissionState()) === 'granted') {
      ensureGpsWatch();
    }

    if (quickGpsBtn) {
      quickGpsBtn.style.opacity = '1';
      quickGpsBtn.classList.remove('is-locating');
      const txt = quickGpsBtn.querySelector('.hgp-text, .sig-text');
      if (txt) txt.innerText = 'Standort';
    }

    const cachedGps = AlpineStorage.safeGetItem('best_weather_last_gps', null);
    const canReuseCached = isStartup && cachedGps &&
      haversineDistanceKm(cachedGps.lat, cachedGps.lon, lat, lon) < GPS_MOVED_THRESHOLD_KM;
    const locObj = await resolveGpsLocationDetails(lat, lon, canReuseCached ? cachedGps : null);

    // In persistent storage (LocalStorage + IndexedDB) sichern & Push-Sync informieren
    persistGpsLocation(locObj);

    // Falls der User bereits manuell einen anderen Ort (z. B. Oberstdorf) gesucht hat, niemals beim Start im UI überschreiben!
    if (isStartup && state.currentLocation && !state.currentLocation.isGps) {
      return;
    }
    // Falls beim Start bereits fast identische Koordinaten geladen werden/wurden, nur Objekt still aktualisieren
    const isAlreadyLoaded = isStartup &&
      state.currentLocation &&
      Math.abs(state.currentLocation.lat - lat) < 0.015 &&
      Math.abs(state.currentLocation.lon - lon) < 0.015;

    if (!isAlreadyLoaded) {
      selectExactLocation(locObj, { addToRecents: false });
    } else {
      state.currentLocation = locObj;
      if (window.renderFavoritesTab) window.renderFavoritesTab();
    }
  } catch (err) {
    if (err && err.code === 1) {
      AlpineStorage.setMeta(GPS_PERM_META_KEY, { status: 'denied', updatedAt: Date.now() });
      AlpineStorage.safeRemoveItem('bw_gps_confirmed');
    }
    if (quickGpsBtn) {
      quickGpsBtn.style.opacity = '1';
      quickGpsBtn.classList.remove('is-locating');
      const txt = quickGpsBtn.querySelector('.hgp-text, .sig-text');
      if (txt) txt.innerText = 'Standort';
    }
    console.warn('GPS location notice:', err);
    if (!isStartup) {
      alert('GPS-Standort konnte nicht ermittelt werden. Bitte Standortfreigabe in den Geräteeinstellungen prüfen.');
    }
  }
}
window.triggerExactGps = triggerExactGps;

export function setupSearch(options = {}) {
  if (options.onLoadLocation) onLoadLocationCallback = options.onLoadLocation;
  if (options.onRenderOverview) onRenderOverviewCallback = options.onRenderOverview;
  if (options.onRenderAdaptiveTab2) onRenderAdaptiveTab2Callback = options.onRenderAdaptiveTab2;

  const input = document.getElementById('location-search-input');
  const dropdown = document.getElementById('search-results-dropdown');
  const clearBtn = document.getElementById('clear-search-btn');

  if (!input || !dropdown) return;

  let debounceTimer = null;

  input.addEventListener('focus', () => {
    if (window.scrollX !== 0) {
      window.scrollTo(0, window.scrollY);
    }
    if (input.value.trim().length < 2) {
      renderSearchRecentsAndPresetsDropdown();
    }
  });

  input.addEventListener('blur', () => {
    if (window.scrollX !== 0) {
      window.scrollTo(0, window.scrollY);
    }
  });

  input.addEventListener('click', () => {
    if (input.value.trim().length < 2) {
      renderSearchRecentsAndPresetsDropdown();
    }
  });

  input.addEventListener('input', (e) => {
    const q = e.target.value.trim();
    if (clearBtn) clearBtn.style.display = q.length > 0 ? 'flex' : 'none';

    if (debounceTimer) clearTimeout(debounceTimer);
    if (q.length < 2) {
      renderSearchRecentsAndPresetsDropdown();
      return;
    }

    debounceTimer = setTimeout(async () => {
      try {
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=10&language=de&format=json`;
        const data = await resilientFetch(url, { cancelCategory: 'main_search', ttlMs: 24 * 60 * 60 * 1000, persist: true });

        dropdown.innerHTML = '';
        if (data.results && data.results.length > 0) {
          const scored = data.results.map(item => {
            let score = 0;
            const country = (item.country || '').toLowerCase();
            if (['schweiz', 'österreich', 'deutschland', 'italien', 'liechtenstein', 'frankreich'].includes(country)) {
              score += 100;
            }
            const fc = item.feature_code || '';
            if (['MT', 'PK'].includes(fc)) score += 30;
            if (['PPLA', 'PPLC'].includes(fc)) score += 20;
            if (item.name.toLowerCase() === q.toLowerCase()) score += 50;
            const pop = item.population || 0;
            score += Math.min(50, pop / 10000);
            return { item, score };
          });
          scored.sort((a, b) => b.score - a.score);

          scored.forEach(({ item }) => {
            const row = document.createElement('div');
            row.className = 'dropdown-item';

            const nLower = item.name.toLowerCase();
            let officialElev = Number.isFinite(Number(item.elevation)) ? Math.round(Number(item.elevation)) : 500;
            let isMtn = determineIfMountain(item.name, item.feature_code, officialElev);

            if (Object.hasOwn(OFFICIAL_KNOWN_ELEVATIONS, nLower)) {
              officialElev = OFFICIAL_KNOWN_ELEVATIONS[nLower].elevation;
              isMtn = OFFICIAL_KNOWN_ELEVATIONS[nLower].isMountain;
            }

            const icon = isMtn ? '🏔️' : '🏙️';
            const admin = buildSearchRegionSubtitle(item);
            const initialPostcode = (!isMtn && Array.isArray(item.postcodes) && item.postcodes[0])
              ? String(item.postcodes[0]).trim()
              : '';
            const locPayload = {
              name: item.name,
              lat: item.latitude,
              lon: item.longitude,
              elevation: officialElev,
              country: item.country || '',
              regionLabel: admin,
              postcode: initialPostcode,
              isMountain: isMtn
            };
            const isFav = state.favorites.some(f => isSameLocation(f, locPayload));

            row.innerHTML = `
              <div class="dd-info">
                <div class="dropdown-city">
                  <span>${icon} ${escapeHtml(item.name)}</span>
                  <span class="dd-postcode" data-postcode-slot style="${initialPostcode ? '' : 'display:none;'}">${escapeHtml(initialPostcode)}</span>
                </div>
                <div class="dropdown-region">${escapeHtml(admin)}</div>
              </div>
              <div class="dd-right">
                <span class="dropdown-elevation">${officialElev.toLocaleString('de-DE')} m</span>
                <button type="button" class="search-item-star-btn ${isFav ? 'favorited' : ''}" title="${isFav ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}" aria-label="Favorit umschalten">
                  ${isFav ? '★' : '☆'}
                </button>
              </div>
            `;

            if (!isMtn && !initialPostcode) {
              const slot = row.querySelector('[data-postcode-slot]');
              resolvePostcodeForLocation(item.latitude, item.longitude).then((plz) => {
                if (!plz || !row.isConnected) return;
                locPayload.postcode = plz;
                if (slot) {
                  slot.textContent = plz;
                  slot.style.display = '';
                }
              });
            }

            const starBtn = row.querySelector('.search-item-star-btn');
            if (starBtn) {
              starBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const nowFav = toggleFavoriteLocation({ ...locPayload });
                starBtn.innerText = nowFav ? '★' : '☆';
                starBtn.classList.toggle('favorited', nowFav);
                starBtn.title = nowFav ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen';
              });
            }

            row.addEventListener('click', () => {
              setSearchDropdownOpen(dropdown, false);
              input.value = '';
              if (clearBtn) clearBtn.style.display = 'none';
              input.blur();
              selectExactLocation({ ...locPayload });
            });

            dropdown.appendChild(row);
          });
          setSearchDropdownOpen(dropdown, true);
        } else {
          dropdown.innerHTML = '<div style="padding:14px; text-align:center; color:rgba(255,255,255,0.6); font-size:13px;">Kein Ort gefunden</div>';
          setSearchDropdownOpen(dropdown, true);
        }
      } catch (err) {
        console.error('Suche fehlgeschlagen:', err);
      }
    }, 250);
  });

  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      const q = input.value.trim();
      if (!q) return;

      const firstItem = dropdown.querySelector('.dropdown-item');
      if (firstItem) {
        firstItem.click();
        return;
      }

      const coordMatch = q.match(/^([-+]?\d{1,2}(?:\.\d+)?)[,\s]+([-+]?\d{1,3}(?:\.\d+)?)$/);
      if (coordMatch) {
        const lat = parseFloat(coordMatch[1]);
        const lon = parseFloat(coordMatch[2]);
        if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
          const elev = await fetchElevationPoint(lat, lon);
          selectExactLocation({
            name: `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`,
            lat,
            lon,
            elevation: elev,
            isMountain: elev >= 1000
          });
          setSearchDropdownOpen(dropdown, false);
          input.value = '';
          if (clearBtn) clearBtn.style.display = 'none';
          return;
        }
      }

      try {
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=de&format=json`;
        const data = await resilientFetch(url, { ttlMs: 24 * 60 * 60 * 1000, persist: true });
        if (data.results && data.results.length > 0) {
          const item = data.results[0];
          const nLower = item.name.toLowerCase();
          let officialElev = Number.isFinite(Number(item.elevation)) ? Math.round(Number(item.elevation)) : 500;
          let isMtn = determineIfMountain(item.name, item.feature_code, officialElev);
          if (Object.hasOwn(OFFICIAL_KNOWN_ELEVATIONS, nLower)) {
            officialElev = OFFICIAL_KNOWN_ELEVATIONS[nLower].elevation;
            isMtn = OFFICIAL_KNOWN_ELEVATIONS[nLower].isMountain;
          }
          const initialPostcode = (!isMtn && Array.isArray(item.postcodes) && item.postcodes[0])
            ? String(item.postcodes[0]).trim()
            : '';
          selectExactLocation({
            name: item.name,
            lat: item.latitude,
            lon: item.longitude,
            elevation: officialElev,
            country: item.country || '',
            regionLabel: buildSearchRegionSubtitle(item),
            postcode: initialPostcode,
            isMountain: isMtn
          });
          setSearchDropdownOpen(dropdown, false);
          input.value = '';
          if (clearBtn) clearBtn.style.display = 'none';
        }
      } catch(err) {}
    }
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      input.value = '';
      clearBtn.style.display = 'none';
      renderSearchRecentsAndPresetsDropdown();
      input.focus();
    });
  }

  // Touch-Scroll-Isolation für iPhone/iOS: Scroll-Geste bleibt strikt in der Suchliste
  let ddTouchY = 0;
  dropdown.addEventListener('touchstart', (e) => {
    e.stopPropagation();
    if (e.touches && e.touches[0]) ddTouchY = e.touches[0].clientY;
  }, { passive: true });
  dropdown.addEventListener('touchmove', (e) => {
    e.stopPropagation();
    if (!e.touches || !e.touches[0]) return;
    const curY = e.touches[0].clientY;
    const deltaY = curY - ddTouchY;
    ddTouchY = curY;
    const noOverflow = dropdown.scrollHeight <= dropdown.clientHeight + 1;
    const atTopPull = dropdown.scrollTop <= 0 && deltaY > 0;
    const atBottomPull = (dropdown.scrollTop + dropdown.clientHeight >= dropdown.scrollHeight - 1) && deltaY < 0;
    if ((noOverflow || atTopPull || atBottomPull) && e.cancelable) {
      e.preventDefault();
    }
  }, { passive: false });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (dropdown.style.display === 'block') syncSearchDropdownMaxHeight(dropdown);
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-container') && !e.target.closest('.search-dropdown')) {
      setSearchDropdownOpen(dropdown, false);
    }
  });

  const unitCBtn = document.getElementById('settings-unit-c');
  const unitFBtn = document.getElementById('settings-unit-f');
  const applyUnitSelection = (nextUnit) => {
    state.unit = nextUnit;
    try { localStorage.setItem('best_weather_unit', nextUnit); } catch (_) {}
    if (unitCBtn) unitCBtn.classList.toggle('active', nextUnit === 'celsius');
    if (unitFBtn) unitFBtn.classList.toggle('active', nextUnit === 'fahrenheit');
    if (onRenderOverviewCallback) onRenderOverviewCallback();
    else if (window.renderOverviewTab) window.renderOverviewTab();
    if (onRenderAdaptiveTab2Callback) onRenderAdaptiveTab2Callback();
    else if (window.renderAdaptiveTab2) window.renderAdaptiveTab2();
    if (window.recomputeSportsTimeline) window.recomputeSportsTimeline();
  };
  if (unitCBtn) unitCBtn.classList.toggle('active', state.unit === 'celsius');
  if (unitFBtn) unitFBtn.classList.toggle('active', state.unit === 'fahrenheit');

  if (unitCBtn) unitCBtn.addEventListener('click', () => applyUnitSelection('celsius'));
  if (unitFBtn) unitFBtn.addEventListener('click', () => applyUnitSelection('fahrenheit'));
}

export function setupSpotlightAndQuickGps() {
  const quickGpsBtn = document.getElementById('quick-gps-btn');
  const modal = document.getElementById('spotlight-modal-overlay');
  const closeBtn = document.getElementById('spotlight-modal-close');
  const input = document.getElementById('spotlight-search-input');
  const resultsContainer = document.getElementById('spotlight-results-list');
  const quickChips = document.querySelectorAll('.spotlight-quick-chips .sq-chip');

  if (!modal || !input) return;

  let selectedIndex = -1;
  let debounceTimer = null;

  function trapModalFocus(e) {
    if (e.key !== 'Tab') return;
    const focusable = modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else {
      if (document.activeElement === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    }
  }

  function openSpotlight() {
    modal.style.display = 'flex';
    input.value = '';
    selectedIndex = -1;
    renderSpotlightRecentsUI();
    renderSpotlightInitial();
    modal.addEventListener('keydown', trapModalFocus);
    setTimeout(() => input.focus({ preventScroll: true }), 60);
  }

  function closeSpotlight() {
    modal.style.display = 'none';
    modal.removeEventListener('keydown', trapModalFocus);
    if (debounceTimer) clearTimeout(debounceTimer);
  }

  function renderSpotlightInitial() {
    resultsContainer.innerHTML = `
      <div style="padding: 22px 14px; text-align: center; color: var(--text-secondary); font-size: 13px;">
        💡 Tippe Stadt, Berggipfel oder Koordinaten ein oder klicke oben eine Schnellwahl.
      </div>
    `;
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', closeSpotlight);
  }

  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      closeSpotlight();
    }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (modal.style.display === 'flex') {
        closeSpotlight();
      } else {
        openSpotlight();
      }
    } else if (e.key === 'Escape' && modal.style.display === 'flex') {
      closeSpotlight();
    }
  });

  quickChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const q = chip.dataset.quick;
      closeSpotlight();
      if (q === 'gps') {
        triggerExactGps();
      } else if (q === 'matterhorn') {
        selectExactLocation({ name: 'Matterhorn', lat: 45.9765, lon: 7.6586, elevation: 4478, country: 'Schweiz', isMountain: true });
      } else if (q === 'zugspitze') {
        selectExactLocation({ name: 'Zugspitze', lat: 47.4211, lon: 10.9853, elevation: 2962, country: 'Deutschland', isMountain: true });
      } else if (q === 'grossglockner') {
        selectExactLocation({ name: 'Großglockner', lat: 47.0742, lon: 12.6947, elevation: 3798, country: 'Österreich', isMountain: true });
      } else if (q === 'watzmann') {
        selectExactLocation({ name: 'Watzmann-Mittelspitze', lat: 47.5539, lon: 12.9217, elevation: 2713, country: 'Deutschland', isMountain: true });
      } else if (q === 'muenchen') {
        selectExactLocation({ name: 'München', lat: 48.1371, lon: 11.5754, elevation: 519, country: 'Deutschland', isMountain: false });
      } else if (q === 'innsbruck') {
        selectExactLocation({ name: 'Innsbruck', lat: 47.2692, lon: 11.4041, elevation: 574, country: 'Österreich', isMountain: false });
      } else if (q === 'zuerich') {
        selectExactLocation({ name: 'Zürich', lat: 47.3769, lon: 8.5417, elevation: 408, country: 'Schweiz', isMountain: false });
      }
    });
  });

  if (quickGpsBtn) {
    quickGpsBtn.addEventListener('click', () => triggerExactGps({ isStartup: false }));
  }

  input.addEventListener('input', (e) => {
    const q = e.target.value.trim();
    if (debounceTimer) clearTimeout(debounceTimer);
    selectedIndex = -1;

    if (q.length < 2) {
      renderSpotlightInitial();
      return;
    }

    debounceTimer = setTimeout(async () => {
      const coordMatch = q.match(/^([-+]?\d{1,2}(?:\.\d+)?)[,\s]+([-+]?\d{1,3}(?:\.\d+)?)$/);
      if (coordMatch) {
        const lat = parseFloat(coordMatch[1]);
        const lon = parseFloat(coordMatch[2]);
        if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
          const elev = await fetchElevationPoint(lat, lon);

          resultsContainer.innerHTML = '';
          const row = document.createElement('div');
          row.className = 'spotlight-item selected';
          row.innerHTML = `
            <div class="si-left">
              <span class="si-icon">📍</span>
              <div>
                <span class="si-name">${lat.toFixed(4)}°, ${lon.toFixed(4)}°</span>
                <span class="si-sub">Koordinaten-Punkt</span>
              </div>
            </div>
            <div class="si-right">${elev.toLocaleString('de-DE')} m</div>
          `;
          row.addEventListener('click', () => {
            selectExactLocation({
              name: `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`,
              lat,
              lon,
              elevation: elev,
              isMountain: elev >= 1000
            });
            closeSpotlight();
          });
          resultsContainer.appendChild(row);
          selectedIndex = 0;
          return;
        }
      }

      try {
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=10&language=de&format=json`;
        const data = await resilientFetch(url, { cancelCategory: 'spotlight_search', ttlMs: 24 * 60 * 60 * 1000, persist: true });

        if (data.results && data.results.length > 0) {
          const scored = data.results.map(item => {
            let score = 0;
            const country = (item.country || '').toLowerCase();
            if (['schweiz', 'österreich', 'deutschland', 'italien', 'liechtenstein', 'frankreich'].includes(country)) {
              score += 100;
            }
            const fc = item.feature_code || '';
            if (['MT', 'PK'].includes(fc)) score += 35;
            if (['PPLA', 'PPLC'].includes(fc)) score += 20;
            if (item.name.toLowerCase() === q.toLowerCase()) score += 50;
            const pop = item.population || 0;
            score += Math.min(50, pop / 10000);
            return { item, score };
          });
          scored.sort((a, b) => b.score - a.score);

          resultsContainer.innerHTML = '';
          scored.forEach(({ item }, idx) => {
            const nLower = item.name.toLowerCase();
            let officialElev = Number.isFinite(Number(item.elevation)) ? Math.round(Number(item.elevation)) : 500;
            let isMtn = determineIfMountain(item.name, item.feature_code, officialElev);
            if (Object.hasOwn(OFFICIAL_KNOWN_ELEVATIONS, nLower)) {
              officialElev = OFFICIAL_KNOWN_ELEVATIONS[nLower].elevation;
              isMtn = OFFICIAL_KNOWN_ELEVATIONS[nLower].isMountain;
            }
            const icon = isMtn ? '🏔️' : '🏙️';
            const admin = buildSearchRegionSubtitle(item);
            const initialPostcode = (!isMtn && Array.isArray(item.postcodes) && item.postcodes[0])
              ? String(item.postcodes[0]).trim()
              : '';
            const locPayload = {
              name: item.name,
              lat: item.latitude,
              lon: item.longitude,
              elevation: officialElev,
              country: item.country || '',
              regionLabel: admin,
              postcode: initialPostcode,
              isMountain: isMtn
            };

            const isFav = state.favorites.some(f => isSameLocation(f, locPayload));

            const row = document.createElement('div');
            row.className = `spotlight-item ${idx === 0 ? 'selected' : ''}`;
            row.innerHTML = `
              <div class="si-left">
                <span class="si-icon">${icon}</span>
                <div>
                  <span class="si-name">${escapeHtml(item.name)} <span class="dd-postcode" data-postcode-slot style="${initialPostcode ? '' : 'display:none;'}">${escapeHtml(initialPostcode)}</span></span>
                  <span class="si-sub">${escapeHtml(admin)}</span>
                </div>
              </div>
              <div class="si-right">
                <span>${officialElev.toLocaleString('de-DE')} m</span>
                <button type="button" class="spotlight-fav-star-btn ${isFav ? 'favorited' : ''}" title="${isFav ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}" aria-label="Favorit umschalten">
                  ${isFav ? '★' : '☆'}
                </button>
              </div>
            `;

            if (!isMtn && !initialPostcode) {
              const slot = row.querySelector('[data-postcode-slot]');
              resolvePostcodeForLocation(item.latitude, item.longitude).then((plz) => {
                if (!plz || !row.isConnected) return;
                locPayload.postcode = plz;
                if (slot) {
                  slot.textContent = plz;
                  slot.style.display = '';
                }
              });
            }

            const starBtn = row.querySelector('.spotlight-fav-star-btn');
            if (starBtn) {
              starBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const nowFav = toggleFavoriteLocation({ ...locPayload });
                starBtn.innerText = nowFav ? '★' : '☆';
                starBtn.classList.toggle('favorited', nowFav);
                starBtn.title = nowFav ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen';
              });
            }

            row.addEventListener('click', () => {
              selectExactLocation({ ...locPayload });
              closeSpotlight();
            });

            resultsContainer.appendChild(row);
          });
          selectedIndex = 0;
        } else {
          resultsContainer.innerHTML = `
            <div style="padding: 20px; text-align: center; color: var(--text-secondary); font-size: 13px;">
              Kein Ort oder Berggipfel gefunden für "${escapeHtml(q)}"
            </div>
          `;
          selectedIndex = -1;
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          console.error('Spotlight Suche fehlgeschlagen:', err);
        }
      }
    }, 200);
  });

  input.addEventListener('keydown', (e) => {
    const items = resultsContainer.querySelectorAll('.spotlight-item');
    if (items.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIndex = (selectedIndex + 1) % items.length;
      items.forEach((it, i) => it.classList.toggle('selected', i === selectedIndex));
      items[selectedIndex].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIndex = (selectedIndex - 1 + items.length) % items.length;
      items.forEach((it, i) => it.classList.toggle('selected', i === selectedIndex));
      items[selectedIndex].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const targetItem = selectedIndex >= 0 ? items[selectedIndex] : items[0];
      if (targetItem) {
        targetItem.click();
      }
    }
  });
}

export function updateNavigationWarningBadges() {
  const mtnDotMobile = document.getElementById('mbn-dot-mountain');
  const mtnDotDesktop = document.getElementById('tab-dot-mountain');
  const sportsDotMobile = document.getElementById('mbn-dot-sports');
  const sportsDotDesktop = document.getElementById('tab-dot-sports');

  const loc = state.currentLocation;
  const av = (!loc?.isMountain)
    ? null
    : ((state.microData && state.microData.avalancheReport)
      ? state.microData.avalancheReport
      : (state.weatherData
        ? MicroEngine.computeAvalancheReport(loc.lat, loc.lon, loc.elevation, state.weatherData, {
            ...(state.microData ? state.microData.terrain10m : {}),
            officialBulletin: state.microData ? state.microData.officialBulletin : null,
            snowStationData: state.microData ? state.microData.snowStationData : null
          })
        : null));

  const hasMountainWarning = Boolean(loc?.isMountain && av && av.dangerLevel >= 3);
  [mtnDotMobile, mtnDotDesktop].forEach(dot => {
    if (dot) {
      dot.style.display = hasMountainWarning ? 'block' : 'none';
      dot.classList.toggle('dot-orange', !!(av && av.dangerLevel === 3));
    }
  });

  const hasCustomSportsRoute = Boolean(state.sports.parsedGPX && !state.sports.activeTour);
  const sportsHazardLevel = state.sports.hazards?.level;
  const hasSportsWarning = hasCustomSportsRoute && (sportsHazardLevel === 'yellow' || sportsHazardLevel === 'red');
  [sportsDotMobile, sportsDotDesktop].forEach(dot => {
    if (dot) {
      dot.style.display = hasSportsWarning ? 'block' : 'none';
      dot.classList.toggle('dot-orange', sportsHazardLevel === 'yellow');
    }
  });
}
