/**
 * BEST WEATHER — Favorites Feature Module (Task 1a)
 * Manages saved locations, mountain presets, persistent localStorage synchronization,
 * and favorite toggle UI star states.
 */

import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';
import { escapeHtml } from '../httpClient.js';
import { GoogleSheetsSync } from '../core/googleSheetsSync.js';

const STORAGE_KEY = 'best_weather_favorites_v4';

let onSelectLocationCallback = null;
let onSwitchTabCallback = null;
let _favoritesSetupDone = false;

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
}

export function setupFavorites(options = {}) {
  if (options.onSelectLocation) onSelectLocationCallback = options.onSelectLocation;
  if (options.onSwitchTab) onSwitchTabCallback = options.onSwitchTab;
  if (_favoritesSetupDone) {
    renderFavoritesTab();
    return;
  }
  _favoritesSetupDone = true;

  const addBtn = document.getElementById('add-current-favorite-btn');
  const favToggle = document.getElementById('fav-toggle-btn');
  const gpsCard = document.getElementById('favorites-gps-card');

  if (addBtn) addBtn.addEventListener('click', toggleFavoriteCurrent);
  if (favToggle) favToggle.addEventListener('click', toggleFavoriteCurrent);

  if (gpsCard) {
    gpsCard.addEventListener('click', () => {
      if (window.triggerExactGps) window.triggerExactGps();
      if (onSwitchTabCallback) onSwitchTabCallback('tab-overview');
      else if (window.switchTab) window.switchTab('tab-overview');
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

  // Google Sheets Cloud Sync (verstecktes Akkordeon in Einstellungen)
  const syncAccordion = document.getElementById('cloud-sync-accordion');
  const gsheetsInput = document.getElementById('gsheets-url-input');
  const gsheetsSaveBtn = document.getElementById('gsheets-save-btn');
  const gsheetsSyncBtn = document.getElementById('gsheets-sync-now-btn');

  if (syncAccordion) {
    syncAccordion.addEventListener('toggle', () => {
      if (syncAccordion.open) {
        GoogleSheetsSync.updateStatusUI();
        if (gsheetsInput) gsheetsInput.value = GoogleSheetsSync.getUrl();
      }
    });
  }

  if (gsheetsSaveBtn && gsheetsInput) {
    gsheetsSaveBtn.addEventListener('click', async () => {
      const url = gsheetsInput.value.trim();
      GoogleSheetsSync.setUrl(url);
      gsheetsSaveBtn.textContent = '⏳ Verbinde...';
      const res = await GoogleSheetsSync.pullAll();
      gsheetsSaveBtn.textContent = res.success ? '✅ Gespeichert' : '⚠️ Gespeichert';
      setTimeout(() => { gsheetsSaveBtn.textContent = '💾 Speichern'; }, 2000);
    });
  }

  if (gsheetsSyncBtn) {
    gsheetsSyncBtn.addEventListener('click', async () => {
      gsheetsSyncBtn.textContent = '⏳ Synchronisiere...';
      const res = await GoogleSheetsSync.pullAll();
      gsheetsSyncBtn.textContent = res.success ? '✅ Synchronisiert' : '⚠️ Fehler';
      setTimeout(() => { gsheetsSyncBtn.textContent = '🔄 Jetzt syncen'; }, 2000);
    });
  }

  GoogleSheetsSync.updateStatusUI();
  renderFavoritesTab();
}

export function toggleFavoriteLocation(loc) {
  if (!loc || !loc.name) return false;
  const idx = state.favorites.findIndex(f => f.name.toLowerCase() === loc.name.toLowerCase());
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
      elevation: loc.elevation || 500,
      country: loc.country || '',
      isMountain: !!loc.isMountain
    };
    state.favorites.push(changedFav);
  }

  persistFavorites(state.favorites);
  updateFavStarUI();
  renderFavoritesTab();

  // Cloud Sync in Google Sheets im Hintergrund
  if (changedFav && GoogleSheetsSync.isConnected()) {
    GoogleSheetsSync.syncFavoriteChange(changedFav, isRemoved);
  }

  return !isRemoved;
}

export function toggleFavoriteCurrent() {
  return toggleFavoriteLocation(state.currentLocation);
}

export function updateFavStarUI() {
  const btn = document.getElementById('fav-toggle-btn');
  if (!btn || !state.currentLocation) return;
  const isFav = state.favorites.some(f => f.name.toLowerCase() === state.currentLocation.name.toLowerCase());
  btn.innerText = isFav ? '★' : '☆';
  btn.classList.toggle('favorited', isFav);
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
  gpsPill.innerHTML = `<span class="ofs-icon">📍</span><span>Standort</span>`;
  gpsPill.addEventListener('click', () => {
    if (window.triggerExactGps) window.triggerExactGps({ isStartup: false });
  });
  strip.appendChild(gpsPill);

  favs.forEach(fav => {
    const isActive = !isCurrentGps && cur && cur.name && cur.name.toLowerCase() === fav.name.toLowerCase();
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `ofs-pill ${isActive ? 'is-active' : ''}`;
    const icon = fav.isMountain ? '🏔️' : '🏙️';
    const eleStr = Number.isFinite(Number(fav.elevation)) ? ` · ${Math.round(Number(fav.elevation)).toLocaleString('de-DE')}m` : '';
    pill.innerHTML = `<span class="ofs-icon">${icon}</span><span>${escapeHtml(fav.name)}</span><span class="ofs-ele">${eleStr}</span>`;
    pill.addEventListener('click', () => {
      if (onSelectLocationCallback) onSelectLocationCallback(fav);
      else if (window.selectExactLocation) window.selectExactLocation(fav);
    });
    strip.appendChild(pill);
  });

  if (cur && cur.name && !isCurrentGps && !favs.some(f => f.name.toLowerCase() === cur.name.toLowerCase())) {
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
  managePill.innerHTML = `<span>⚙️</span>`;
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
    const isCurrentGps = state.currentLocation && (state.currentLocation.isGps || state.currentLocation.name.startsWith('Mein Standort'));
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
    card.innerHTML = `
      <div class="fav-info">
        <div class="fav-name">${typeIcon} ${escapeHtml(fav.name)}</div>
        <div class="fav-meta">Höhe: ${eleStr} • ${escapeHtml(fav.country || '')}</div>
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
      const removed = state.favorites.splice(i, 1)[0];
      persistFavorites(state.favorites);
      renderFavoritesTab();
      updateFavStarUI();
      if (removed && GoogleSheetsSync.isConnected()) {
        GoogleSheetsSync.syncFavoriteChange(removed, true);
      }
    });

    grid.appendChild(card);
  });
}
