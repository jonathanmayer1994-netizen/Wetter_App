/**
 * BEST WEATHER — Favoriten: Stern am Ort und Liste in den Einstellungen
 */

import { isSamePlace, plainPlaceName } from '../core/contracts.js';
import { escapeHtml } from '../core/domUtils.js';
import { formatHeight } from '../core/metrics.js';
import { showNotice } from '../core/notice.js';
import { isExamplePlace } from '../core/startPlace.js';
import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';

const byId = (id) => document.getElementById(id);

/** Was ein Tippen auslöst; app.js setzt es beim Start. */
const actions = { pickPlace: (_place) => {}, showMyLocation: () => {}, openOverview: () => {} };

export const isFavorite = (place) => state.favorites.some((f) => isSamePlace(f, place));

function saveAndRender() {
  AlpineStorage.saveFavorites(state.favorites);
  updateFavStarUI();
  renderFavoritesTab();
}

/** Nimmt einen Ort auf oder entfernt ihn. Gibt zurück, ob er jetzt Favorit ist. */
export function toggleFavoriteLocation(place) {
  if (isFavorite(place)) {
    state.favorites = state.favorites.filter((f) => !isSamePlace(f, place));
  } else {
    const { lat, lon, elevation = null, isMountain = false, country = '', regionLabel = '', postcode = '' } = place;
    state.favorites = [...state.favorites, { name: plainPlaceName(place), lat, lon, elevation, isMountain, country, regionLabel, postcode }];
  }
  saveAndRender();
  return isFavorite(place);
}

const toggleCurrent = () => toggleFavoriteLocation(state.currentLocation);

function removeFavorite(place) {
  const before = state.favorites;
  state.favorites = before.filter((f) => f !== place);
  saveAndRender();
  showNotice(`„${place.name}“ ist kein Favorit mehr.`, {
    actionText: 'Rückgängig',
    onAction: () => {
      state.favorites = before;
      saveAndRender();
    }
  });
}

export function updateFavStarUI() {
  const button = byId('fav-toggle-btn');
  if (!button) return;
  const isSaved = isFavorite(state.currentLocation);
  button.classList.toggle('favorited', isSaved);
  button.setAttribute('aria-pressed', String(isSaved));
  button.title = isSaved ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen';
  button.setAttribute('aria-label', 'Favorit');
}

// --- Liste in den Einstellungen --------------------------------------------------------------------

function favoriteRow(place) {
  const row = document.createElement('li');
  row.className = 'favorite-card';
  const details = [formatHeight(place.elevation), place.postcode, place.regionLabel || place.country].filter(Boolean).join(' · ');
  row.innerHTML = `
    <button type="button" class="fav-pick">
      <span class="fav-name"><span aria-hidden="true">${place.isMountain ? '🏔️' : '🏙️'}</span> ${escapeHtml(place.name)}</span>
      <span class="fav-meta">${escapeHtml(details)}</span>
    </button>
    <button type="button" class="fav-del-btn">✕</button>`;
  row.querySelector('.fav-pick').addEventListener('click', () => {
    actions.pickPlace(place);
    actions.openOverview();
  });
  const remove = row.querySelector('.fav-del-btn');
  remove.setAttribute('aria-label', `${place.name} aus den Favoriten entfernen`);
  remove.addEventListener('click', () => removeFavorite(place));
  return row;
}

function renderList() {
  const list = byId('favorites-grid');
  if (!list) return;
  if (state.favorites.length) {
    list.replaceChildren(...state.favorites.map(favoriteRow));
    return;
  }
  list.innerHTML = `
    <li class="empty-favorites-box">
      <strong>Noch keine Favoriten</strong>
      <p>Suche einen Ort oder Berg und tippe auf den Stern. Die Liste bleibt auf diesem Gerät.</p>
    </li>`;
}

export function renderFavoritesTab() {
  renderList();
  // Beim allerersten Start fragt die Übersicht nach dem richtigen Ort
  byId('first-place-card')?.toggleAttribute('hidden', state.favorites.length > 0 || !isExamplePlace());
  const { isGps, name } = state.currentLocation;
  byId('favorites-gps-card')?.classList.toggle('active-gps', Boolean(isGps));
  const status = byId('fgc-status-desc');
  if (status) status.textContent = isGps ? `Gerade angezeigt: ${[name, formatHeight(state.currentLocation.elevation)].filter(Boolean).join(' · ')}` : 'Wetter dort, wo du gerade bist';
}

/** Der Browser soll die gespeicherten Daten nicht von sich aus löschen. */
function askForPersistentStorage() {
  navigator.storage?.persisted?.().then((isPersistent) => isPersistent || navigator.storage.persist()).catch(() => {});
}

/** @param {Partial<typeof actions>} handlers */
export function setupFavorites(handlers) {
  Object.assign(actions, handlers);
  byId('fav-toggle-btn')?.addEventListener('click', toggleCurrent);
  byId('add-current-favorite-btn')?.addEventListener('click', toggleCurrent);
  byId('favorites-gps-card')?.addEventListener('click', () => {
    actions.showMyLocation();
    actions.openOverview();
  });
  askForPersistentStorage();
  renderFavoritesTab();
  if (state.favorites.length) return;
  AlpineStorage.findSavedFavorites().then((saved) => {
    if (!saved.length || state.favorites.length) return;
    state.favorites = saved;
    saveAndRender();
  });
}
