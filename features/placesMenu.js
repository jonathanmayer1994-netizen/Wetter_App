/**
 * BEST WEATHER — „Meine Orte“: das Fenster am Pfeil neben dem Stern
 *
 * Öffnet einen Favoriten oder lädt ihn für unterwegs. Geladen wird immer nur der angetippte Ort: Alle auf einmal zu laden
 * würde das Kontingent des Wetterdienstes belasten, das sich alle Nutzer teilen.
 */

import { isSamePlace } from '../core/contracts.js';
import { escapeHtml } from '../core/domUtils.js';
import { formatHeight } from '../core/metrics.js';
import { savePlaceForOffline } from '../core/offlinePlaces.js';
import { closePopover, openPopover, setupPopover } from '../core/popover.js';
import { state } from '../core/state.js';
import { shortDate } from '../core/timeUtils.js';
import { AlpineStorage } from '../storage.js';
import { renderOfflineUse } from './offlineUse.js';

const byId = (id) => document.getElementById(id);
const icon = (path) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const ICON_LOAD = icon('M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14');
const ICON_SAVED = icon('M5 12.5l4.5 4.5L19 7.5');
const ICON_LOADING = icon('M12 4a8 8 0 1 1-8 8');

/** Was ein Tippen auslöst; app.js setzt es beim Start. */
const actions = { pickPlace: (_place) => {}, openOverview: () => {}, openList: () => {} };
/** Orte, die gerade laden; sie laden auch weiter, wenn das Fenster zugeht. */
const loading = new Set();

const isOpenPlace = (place) => isSamePlace(state.currentLocation, place);

/** @param {{ until: string } | null} saved */
function describeStatus(place, saved, problem) {
  const id = AlpineStorage.placeId(place);
  if (loading.has(id)) return { kind: 'loading', text: 'Wird geladen …' };
  const text = problem || (saved ? `Offline bis ${shortDate(saved.until)}` : 'Nur mit Empfang');
  return { kind: saved ? 'saved' : 'missing', text: isOpenPlace(place) ? `Geöffnet · ${text}` : text };
}

/** Ändert nur Text und Symbol einer Zeile, damit der Fokus auf dem Knopf bleibt. */
async function updateRow(place, problem = '') {
  const id = AlpineStorage.placeId(place);
  // Der geöffnete Ort liegt unter seinen eigenen Koordinaten im Speicher, die leicht vom Favoriten abweichen können
  const saved = await AlpineStorage.getOfflineState(place) || (isOpenPlace(place) ? await AlpineStorage.getOfflineState(state.currentLocation) : null);
  const row = byId('places-menu-list').querySelector(`[data-place-id="${CSS.escape(id)}"]`);
  if (!row) return;
  const { kind, text } = describeStatus(place, saved, problem);
  row.querySelector('.my-place-status').textContent = text;
  const button = /** @type {HTMLElement} */ (row.querySelector('.my-place-load'));
  button.dataset.state = kind;
  button.innerHTML = { loading: ICON_LOADING, saved: ICON_SAVED, missing: ICON_LOAD }[kind];
  button.setAttribute('aria-busy', String(kind === 'loading'));
  button.setAttribute('aria-label', kind === 'saved' ? `${place.name} ist für unterwegs gespeichert, neu laden` : `${place.name} für unterwegs laden`);
}

async function loadPlace(place) {
  const id = AlpineStorage.placeId(place);
  if (loading.has(id)) return;
  if (state.isOfflineMode) {
    updateRow(place, 'Laden geht nur mit Empfang');
    return;
  }
  loading.add(id);
  updateRow(place);
  const isSaved = await savePlaceForOffline(place, { pollenProfile: state.pollenProfile }).catch((err) => {
    console.warn(`${place.name} nicht gespeichert:`, err?.message || err);
    return false;
  });
  loading.delete(id);
  updateRow(place, isSaved ? '' : 'Nicht geladen, versuche es später noch einmal');
  if (isSaved && isOpenPlace(place)) renderOfflineUse();
}

function rowHtml(place) {
  return `<li class="my-place" data-place-id="${escapeHtml(AlpineStorage.placeId(place))}">
    <button type="button" class="my-place-open"${isOpenPlace(place) ? ' aria-current="true"' : ''}>
      <span class="my-place-name">${escapeHtml(place.name)} <small>${escapeHtml(formatHeight(place.elevation))}</small></span>
      <span class="my-place-status" role="status"></span>
    </button>
    <button type="button" class="my-place-load" data-state="missing"></button>
  </li>`;
}

function openPlacesMenu() {
  const { favorites } = state;
  byId('places-menu-list').innerHTML = favorites.map(rowHtml).join('');
  byId('places-menu-list').hidden = !favorites.length;
  byId('places-menu-empty').hidden = favorites.length > 0;
  byId('places-menu-edit').hidden = !favorites.length;
  favorites.forEach((place) => updateRow(place));
  openPopover(byId('places-menu'), byId('places-menu-btn'));
}

function onListClick({ target }) {
  const id = target.closest('.my-place')?.dataset.placeId;
  const place = state.favorites.find((p) => AlpineStorage.placeId(p) === id);
  if (!place) return;
  if (target.closest('.my-place-load')) {
    loadPlace(place);
  } else if (target.closest('.my-place-open')) {
    closePopover(byId('places-menu'));
    if (!isOpenPlace(place)) actions.pickPlace(place);
    if (['tab-settings', 'tab-networks'].includes(state.activeTab)) actions.openOverview();
  }
}

/** @param {typeof actions} handlers */
export function setupPlacesMenu(handlers) {
  Object.assign(actions, handlers);
  const overlay = byId('places-menu');
  setupPopover(overlay);
  byId('places-menu-btn').addEventListener('click', openPlacesMenu);
  byId('places-menu-list').addEventListener('click', onListClick);
  byId('places-menu-edit').addEventListener('click', () => {
    closePopover(overlay);
    actions.openList();
  });
}
