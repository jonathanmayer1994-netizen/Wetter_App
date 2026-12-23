/**
 * BEST WEATHER — Favorites Feature Module (Task 1a)
 * Manages saved locations, mountain presets, persistent localStorage synchronization,
 * and favorite toggle UI star states.
 */

import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';
import { escapeHtml } from '../httpClient.js';
import { resolvePostcodeForLocation } from './search.js';

function isSameFavorite(a, b) {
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

async function enrichFavoritePostcodeIfMissing(fav) {
  if (!fav || fav.isMountain || fav.postcode) return;
  const lat = Number(fav.lat ?? fav.latitude);
  const lon = Number(fav.lon ?? fav.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const plz = await resolvePostcodeForLocation(lat, lon);
  if (plz) {
    fav.postcode = plz;
    persistFavorites(state.favorites);
    renderFavoritesTab();
  }
}

const STORAGE_KEY = 'best_weather_favorites_v4';

let onSelectLocationCallback = null;
let onSwitchTabCallback = null;
let _favoritesSetupDone = false;
let _persistRequested = false;

function ensurePersistentStorage() {
  if (_persistRequested) return;
  _persistRequested = true;
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
    Promise.resolve(navigator.storage.persisted ? navigator.storage.persisted() : false)
      .then(already => (already ? true : navigator.storage.persist()))
      .catch(() => {});
  }
}

export function initFavoritesHandlers({ onSelectLocation, onSwitchTab }) {
  onSelectLocationCallback = onSelectLocation;
  onSwitchTabCallback = onSwitchTab;
}

/**
 * Persistiert Favoriten atomar in der 3-Stufen-Kaskade:
 * 1. Runtime-State (state.favorites)
 * 2. Gerätespezifischer LocalStorage (bw_favs_UUID + Fallback-Key)
 * 3. Beständiges IndexedDB (device_favorites in BestWeatherAlpineDB)
 */
export function persistFavorites(favorites) {
  const deviceUuid = AlpineStorage.getDeviceUuid();
  const deviceKey = AlpineStorage.getDeviceFavoritesKey(deviceUuid);
  AlpineStorage.safeSetItem(deviceKey, favorites);
  AlpineStorage.safeSetItem(STORAGE_KEY, favorites);
  AlpineStorage.saveDeviceFavorites(deviceUuid, favorites).catch(() => {});
  ensurePersistentStorage();
}

export function setupFavorites(options = {}) {
  if (options.onSelectLocation) onSelectLocationCallback = options.onSelectLocation;
  if (options.onSwitchTab) onSwitchTabCallback = options.onSwitchTab;
  if (_favoritesSetupDone) {
    renderFavoritesTab();
    return;
  }
  _favoritesSetupDone = true;
  ensurePersistentStorage();

  const addBtn = document.getElementById('add-current-favorite-btn');
  const favToggle = document.getElementById('fav-toggle-btn');
  const gpsCard = document.getElementById('favorites-gps-card');

  if (addBtn) addBtn.addEventListener('click', toggleFavoriteCurrent);
  if (favToggle) favToggle.addEventListener('click', toggleFavoriteCurrent);

  if (gpsCard) {
    const activateGpsCard = () => {
      if (window.triggerExactGps) window.triggerExactGps();
      if (onSwitchTabCallback) onSwitchTabCallback('tab-overview');
      else if (window.switchTab) window.switchTab('tab-overview');
    };
    if (!gpsCard.hasAttribute('tabindex')) gpsCard.setAttribute('tabindex', '0');
    if (!gpsCard.hasAttribute('role')) gpsCard.setAttribute('role', 'button');
    gpsCard.addEventListener('click', activateGpsCard);
    gpsCard.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activateGpsCard();
      }
    });
  }

  // Auto-Recovery: Falls LocalStorage nach PWA-Update / Cache-Bust leer ist, aus IndexedDB wiederherstellen
  (async () => {
    if (!state.favorites || state.favorites.length === 0) {
      const deviceUuid = AlpineStorage.getDeviceUuid();
      const idbFavs = await AlpineStorage.getDeviceFavorites(deviceUuid);
      if (Array.isArray(idbFavs) && idbFavs.length > 0) {
        state.favorites = idbFavs;
        persistFavorites(state.favorites);
        updateFavStarUI();
        renderFavoritesTab();
      }
    }
  })();

  renderFavoritesTab();
}

export function toggleFavoriteLocation(loc) {
  if (!loc || !loc.name) return false;
  const idx = state.favorites.findIndex(f => isSameFavorite(f, loc));
  let changedFav = null;
  let isRemoved = false;

  if (idx >= 0) {
    changedFav = state.favorites[idx];
    isRemoved = true;
    state.favorites.splice(idx, 1);
  } else {
    changedFav = {
      name: loc.name,
      lat: loc.lat || loc.latitude,
      lon: loc.lon || loc.longitude,
      elevation: Number.isFinite(Number(loc.elevation)) ? Math.round(Number(loc.elevation)) : 500,
      country: loc.country || '',
      regionLabel: loc.regionLabel || '',
      postcode: loc.postcode || '',
      isMountain: !!loc.isMountain
    };
    state.favorites.push(changedFav);
    enrichFavoritePostcodeIfMissing(changedFav);
  }

  persistFavorites(state.favorites);
  updateFavStarUI();
  renderFavoritesTab();

  return !isRemoved;
}

export function toggleFavoriteCurrent() {
  return toggleFavoriteLocation(state.currentLocation);
}

export function updateFavStarUI() {
  const btn = document.getElementById('fav-toggle-btn');
  if (!btn || !state.currentLocation) return;
  const isFav = state.favorites.some(f => isSameFavorite(f, state.currentLocation));
  btn.classList.toggle('favorited', isFav);
  btn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
  btn.title = isFav ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen';
  btn.setAttribute('aria-label', btn.title);
}

export function renderOverviewFavoritesStrip() {
  const strip = document.getElementById('overview-favorites-strip');
  if (!strip) return;

  const cur = state.currentLocation;
  const isCurrentGps = Boolean(cur && (cur.isGps || String(cur.name || '').startsWith('Mein Standort')));
  const favs = Array.isArray(state.favorites) ? state.favorites : [];

  strip.innerHTML = '';

  const gpsPill = document.createElement('button');
  gpsPill.type = 'button';
  gpsPill.className = `ofs-pill ofs-gps-pill ${isCurrentGps ? 'is-active' : ''}`;
  gpsPill.title = 'Aktuellen GPS-Standort laden';
  gpsPill.innerHTML = `<span class="ofs-dot" aria-hidden="true"></span><span>Standort</span>`;
  gpsPill.addEventListener('click', () => {
    if (window.triggerExactGps) window.triggerExactGps({ isStartup: false });
  });
  strip.appendChild(gpsPill);

  favs.forEach(fav => {
    const isActive = !isCurrentGps && cur && isSameFavorite(cur, fav);
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `ofs-pill ${isActive ? 'is-active' : ''}`;
    const plzStr = fav.postcode ? ` · ${escapeHtml(fav.postcode)}` : '';
    const eleStr = Number.isFinite(Number(fav.elevation)) ? ` · ${Math.round(Number(fav.elevation)).toLocaleString('de-DE')}m` : '';
    pill.innerHTML = `<span>${escapeHtml(fav.name)}${plzStr}</span><span class="ofs-ele">${eleStr}</span>`;
    pill.addEventListener('click', () => {
      if (onSelectLocationCallback) onSelectLocationCallback(fav);
      else if (window.selectExactLocation) window.selectExactLocation(fav);
    });
    strip.appendChild(pill);
  });

  if (cur && cur.name && !isCurrentGps && !favs.some(f => isSameFavorite(f, cur))) {
    const addPill = document.createElement('button');
    addPill.type = 'button';
    addPill.className = 'ofs-pill ofs-add-pill';
    addPill.title = `${cur.name} zu Favoriten hinzufügen`;
    addPill.innerHTML = `<span>+ Merken</span>`;
    addPill.addEventListener('click', toggleFavoriteCurrent);
    strip.appendChild(addPill);
  }

  const managePill = document.createElement('button');
  managePill.type = 'button';
  managePill.className = 'ofs-pill ofs-manage-pill';
  managePill.title = 'Favoriten verwalten (Einstellungen)';
  managePill.setAttribute('aria-label', 'Favoriten verwalten');
  managePill.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="6.5" x2="20" y2="6.5"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17.5" x2="20" y2="17.5"/><circle cx="9" cy="6.5" r="2" fill="rgb(13,22,38)"/><circle cx="15.5" cy="12" r="2" fill="rgb(13,22,38)"/><circle cx="10.5" cy="17.5" r="2" fill="rgb(13,22,38)"/></svg>`;
  managePill.addEventListener('click', () => {
    if (window.openSettingsSection) window.openSettingsSection('settings-sec-favorites');
    else if (onSwitchTabCallback) onSwitchTabCallback('tab-settings');
  });
  strip.appendChild(managePill);
}

export function renderFavoritesTab() {
  renderOverviewFavoritesStrip();

  // 1. Status der GPS-Option oberhalb der Favoriten aktualisieren
  const gpsCard = document.getElementById('favorites-gps-card');
  const gpsSub = document.getElementById('fgc-status-desc');
  if (gpsCard && gpsSub) {
    const isCurrentGps = Boolean(state.currentLocation && (state.currentLocation.isGps || (state.currentLocation.name || '').startsWith('Mein Standort')));
    gpsCard.classList.toggle('active-gps', !!isCurrentGps);
    if (isCurrentGps) {
      gpsSub.innerText = `🟢 Aktiv ausgewählt (${state.currentLocation.name} • ${state.currentLocation.elevation} m) • Tippen zum Aktualisieren`;
    } else {
      gpsSub.innerText = 'Gerätestandort & Berghöhe live per GPS ermitteln';
    }
  }

  // 2. Gespeicherte Favoriten aus Google Sheet / LocalStorage rendern
  const grid = document.getElementById('favorites-grid');
  if (!grid) return;

  grid.innerHTML = '';
  if (!state.favorites || state.favorites.length === 0) {
    grid.innerHTML = `
      <div class="empty-favorites-box">
        <span class="empty-fav-icon">⭐</span>
        <div class="empty-fav-title">Keine Favoriten gespeichert</div>
        <p class="empty-fav-desc">Deine Favoriten werden auf diesem Gerät gespeichert. Suche oben nach einem Ort oder Berg und tippe auf das Stern-Symbol (★), um ihn hinzuzufügen.</p>
      </div>
    `;
    return;
  }

  state.favorites.forEach((fav, i) => {
    const card = document.createElement('div');
    card.className = 'favorite-card';
    const typeIcon = fav.isMountain ? '🏔️' : '🏙️';
    const eleNum = Number(fav.elevation);
    const eleStr = Number.isFinite(eleNum) ? `${Math.round(eleNum).toLocaleString('de-DE')} m` : '—';
    const plzBadge = fav.postcode ? ` <span class="dd-postcode">${escapeHtml(fav.postcode)}</span>` : '';
    const metaParts = [`Höhe: ${eleStr}`, fav.postcode || '', fav.regionLabel || fav.country || ''].filter(Boolean);
    card.innerHTML = `
      <div class="fav-info">
        <div class="fav-name">${typeIcon} ${escapeHtml(fav.name)}${plzBadge}</div>
        <div class="fav-meta">${escapeHtml(metaParts.join(' • '))}</div>
      </div>
      <div class="fav-actions">
        <button class="fav-del-btn" title="Löschen" aria-label="Favorit löschen">✕</button>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (!e.target.classList.contains('fav-del-btn')) {
        if (onSelectLocationCallback) onSelectLocationCallback(fav);
        else if (window.selectExactLocation) window.selectExactLocation(fav);
        if (onSwitchTabCallback) onSwitchTabCallback('tab-overview');
        else if (window.switchTab) window.switchTab('tab-overview');
      }
    });

    card.querySelector('.fav-del-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      state.favorites.splice(i, 1);
      persistFavorites(state.favorites);
      renderFavoritesTab();
      updateFavStarUI();
    });

    grid.appendChild(card);
  });
}
