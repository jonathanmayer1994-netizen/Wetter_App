/**
 * BEST WEATHER — Ortssuche: Suchzeile und Schnellsuche (⌘K)
 *
 * Beide zeigen dieselbe Liste: ohne Eingabe Favoriten, zuletzt gesuchte und bekannte Orte, sonst die Treffer. Der eigene
 * Standort und angetippte Kartenpunkte kommen nie in den Suchverlauf.
 */

import { isSamePlace } from '../core/contracts.js';
import { escapeHtml } from '../core/domUtils.js';
import { freeBottom } from '../core/dockAnchor.js';
import { parseCoordinates, placeAt, searchPlaces } from '../core/geocoding.js';
import { finite, formatNumber } from '../core/metrics.js';
import { ModalManager } from '../core/modalManager.js';
import { rememberChosenPlace } from '../core/startPlace.js';
import { state } from '../core/state.js';
import { KNOWN_PLACES } from '../data/places.js';
import { AlpineStorage } from '../storage.js';
import { isFavorite, toggleFavoriteLocation } from './favorites.js';
import { loadLocation } from './placeLoader.js';

const RECENTS_KEY = 'alpine_recent_searches';
const MAX_RECENTS = 5;
const TYPING_PAUSE_MS = 250;

const iconOf = (place) => (place.isMountain ? '🏔️' : '🏙️');

// --- Verlauf ------------------------------------------------------------------------------------

function recentPlaces() {
  const saved = AlpineStorage.safeGetItem(RECENTS_KEY, []);
  return Array.isArray(saved) ? saved.filter((p) => p?.name && finite(p.lat) && finite(p.lon)) : [];
}

function rememberSearch({ name, lat, lon, elevation, isMountain, country = '', postcode = '', regionLabel = '' }) {
  const place = { name, lat, lon, elevation, isMountain, country, postcode, regionLabel };
  AlpineStorage.safeSetItem(RECENTS_KEY, [place, ...recentPlaces().filter((p) => !isSamePlace(p, place))].slice(0, MAX_RECENTS));
}

/** Zeigt einen gewählten Ort an; er steht dann im Suchverlauf und beim nächsten Start wieder da, solange kein Standort bekannt ist. */
export function selectExactLocation(place) {
  if (!place.isGps) rememberChosenPlace(place);
  if (!place.isGps && !place.isMapPoint) rememberSearch(place);
  return loadLocation(place);
}

// --- Liste ----------------------------------------------------------------------------------------

/** Eine Zeile: der Ort selbst, dazu Stern oder Entfernen als eigener Knopf. */
function placeRow(place, { onPick, onRemove }) {
  const row = document.createElement('li');
  row.className = 'place-row';
  row.innerHTML = `
    <button type="button" class="place-pick">
      <span class="place-icon" aria-hidden="true">${iconOf(place)}</span>
      <span class="place-text"><strong>${escapeHtml(place.name)}</strong><span>${escapeHtml([place.postcode, place.regionLabel || place.country].filter(Boolean).join(' '))}</span></span>
      ${finite(place.elevation) ? `<span class="place-height">${formatNumber(place.elevation)} m</span>` : ''}
    </button>
    <button type="button" class="place-side"></button>`;
  row.querySelector('.place-pick').addEventListener('click', () => onPick(place));
  const side = /** @type {HTMLButtonElement} */ (row.querySelector('.place-side'));
  if (onRemove) {
    side.textContent = '✕';
    side.setAttribute('aria-label', `${place.name} aus dem Verlauf entfernen`);
    side.addEventListener('click', () => onRemove(place));
    return row;
  }
  const showStar = (isSaved) => {
    side.textContent = isSaved ? '★' : '☆';
    side.classList.toggle('is-favorite', isSaved);
    side.setAttribute('aria-pressed', String(isSaved));
    side.setAttribute('aria-label', `${place.name} als Favorit`);
  };
  side.addEventListener('click', () => showStar(toggleFavoriteLocation(place)));
  showStar(isFavorite(place));
  return row;
}

function placeList(places, options) {
  const list = document.createElement('ul');
  list.className = 'place-list';
  list.append(...places.map((place) => placeRow(place, options)));
  return list;
}

function placeChips(places, onPick) {
  const chips = document.createElement('div');
  chips.className = 'place-chips';
  chips.append(...places.map((place) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'place-chip';
    chip.innerHTML = `<span aria-hidden="true">${iconOf(place)}</span> ${escapeHtml(place.name)}${finite(place.elevation) ? ` <small>${formatNumber(place.elevation)} m</small>` : ''}`;
    chip.addEventListener('click', () => onPick(place));
    return chip;
  }));
  return chips;
}

function groupTitle(text, action) {
  const title = document.createElement('div');
  title.className = 'place-group-title';
  title.append(Object.assign(document.createElement('span'), { textContent: text }));
  if (action) {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: action.text });
    button.addEventListener('click', action.run);
    title.append(button);
  }
  return title;
}

function message(text) {
  return Object.assign(document.createElement('p'), { className: 'place-message', textContent: text });
}

/** Vorschläge ohne Eingabe */
function suggestions(onPick, rerender) {
  const recents = recentPlaces();
  const saveRecents = (list) => {
    AlpineStorage.safeSetItem(RECENTS_KEY, list);
    rerender();
  };
  return [
    ...(state.favorites.length ? [groupTitle('Deine Favoriten'), placeChips(state.favorites, onPick)] : []),
    ...(recents.length ? [
      groupTitle('Zuletzt gesucht', { text: 'Verlauf löschen', run: () => saveRecents([]) }),
      placeList(recents, { onPick, onRemove: (place) => saveRecents(recents.filter((p) => p !== place)) })
    ] : []),
    groupTitle('Bekannte Gipfel und Orte'),
    placeChips(KNOWN_PLACES, onPick)
  ];
}

// --- Eingabe ------------------------------------------------------------------------------------------

/**
 * Verbindet ein Eingabefeld mit seiner Liste. Enter nimmt den ersten Treffer, die Pfeiltasten wandern durch die Liste.
 * @param {{ input: HTMLInputElement, list: HTMLElement, onShow?: () => void, onDone: () => void }} parts
 */
function connectSearch({ input, list, onShow = () => {}, onDone }) {
  let typingTimer = 0;
  /** @type {AbortController | null} */
  let request = null;

  const show = (...content) => {
    list.replaceChildren(...content);
    onShow();
  };
  const stop = () => {
    clearTimeout(typingTimer);
    request?.abort();
    request = null;
  };
  const pick = (place) => {
    stop();
    input.value = '';
    onDone();
    selectExactLocation(place);
  };
  const showSuggestions = () => show(...suggestions(pick, showSuggestions));

  /** Zeigt die Treffer zur Eingabe und gibt sie zurück. */
  async function search() {
    stop();
    const query = input.value.trim();
    if (query.length < 2) {
      showSuggestions();
      return [];
    }
    const { signal } = request = new AbortController();
    try {
      const spot = parseCoordinates(query);
      const places = spot ? [await placeAt(spot, { signal })] : await searchPlaces(query, { signal });
      if (signal.aborted) return [];
      show(places.length ? placeList(places, { onPick: pick }) : message(`Kein Ort und kein Berg namens „${query}“ gefunden.`));
      return places;
    } catch (err) {
      if (!signal.aborted) {
        console.warn('Suche nicht möglich:', err?.message || err);
        show(message('Die Ortssuche ist gerade nicht erreichbar. Gespeicherte Orte findest du unter deinen Favoriten.'));
      }
      return [];
    }
  }

  input.addEventListener('input', () => {
    stop();
    typingTimer = setTimeout(search, input.value.trim().length < 2 ? 0 : TYPING_PAUSE_MS);
  });
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      /** @type {HTMLElement | null} */ (list.querySelector('.place-pick, .place-chip'))?.focus();
    } else if (e.key === 'Enter' && input.value.trim()) {
      e.preventDefault();
      const [first] = await search();
      if (first) pick(first);
    }
  });
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.place-pick, .place-chip')]);
    const next = items.indexOf(/** @type {HTMLElement} */ (document.activeElement)) + (e.key === 'ArrowDown' ? 1 : -1);
    e.preventDefault();
    (items[next] || input).focus();
  });
  return { search, stop };
}

// --- Suchzeile --------------------------------------------------------------------------------------------

export function setupSearch() {
  const input = /** @type {HTMLInputElement | null} */ (document.getElementById('location-search-input'));
  const dropdown = document.getElementById('search-results-dropdown');
  const clearButton = document.getElementById('clear-search-btn');
  if (!input || !dropdown) return;

  /** Auf dem Handy endet die Liste über der Tastatur oder über der Leiste unten. */
  const fitHeight = () => {
    const top = dropdown.getBoundingClientRect().top;
    dropdown.style.maxHeight = window.innerWidth <= 768 && top > 0 ? `${Math.max(180, Math.floor(freeBottom() - top - 14))}px` : '';
  };
  const setOpen = (isOpen) => {
    dropdown.style.display = isOpen ? 'block' : 'none';
    document.body.classList.toggle('search-dropdown-open', isOpen);
    if (isOpen) requestAnimationFrame(fitHeight);
  };
  const showClearButton = () => { if (clearButton) clearButton.style.display = input.value ? 'flex' : 'none'; };
  const { search, stop } = connectSearch({
    input,
    list: dropdown,
    onShow: () => setOpen(true),
    onDone: () => {
      setOpen(false);
      showClearButton();
      input.blur();
    }
  });

  input.addEventListener('focus', () => search());
  input.addEventListener('input', showClearButton);
  clearButton?.addEventListener('click', () => {
    input.value = '';
    showClearButton();
    input.focus();
    search();
  });
  const close = () => {
    stop();
    setOpen(false);
  };
  document.addEventListener('pointerdown', (e) => {
    if (/** @type {Element} */ (e.target).closest('.search-container')) return;
    close();
    // Ein Tipp auf die Seite nimmt iOS den Fokus nicht weg, die Tastatur bliebe offen
    input.blur();
  });
  document.getElementById('cancel-search-btn')?.addEventListener('click', () => {
    input.value = '';
    showClearButton();
    close();
    input.blur();
  });
  input.closest('.search-container')?.addEventListener('keydown', (e) => {
    if (/** @type {KeyboardEvent} */ (e).key !== 'Escape') return;
    close();
    input.blur();
  });
  window.visualViewport?.addEventListener('resize', () => { if (dropdown.style.display === 'block') fitHeight(); });

  // Reicht die Liste nicht zum Scrollen, darf auf dem iPhone nicht die Seite dahinter wandern
  let touchY = 0;
  dropdown.addEventListener('touchstart', (e) => { touchY = e.touches[0]?.clientY ?? 0; }, { passive: true });
  dropdown.addEventListener('touchmove', (e) => {
    const y = e.touches[0]?.clientY ?? 0;
    const isDown = y > touchY;
    touchY = y;
    const isAtEnd = isDown ? dropdown.scrollTop <= 0 : dropdown.scrollTop + dropdown.clientHeight >= dropdown.scrollHeight - 1;
    if (isAtEnd && e.cancelable) e.preventDefault();
  }, { passive: false });
}

// --- Schnellsuche --------------------------------------------------------------------------------------------

export function setupQuickSearch() {
  const overlay = document.getElementById('spotlight-modal-overlay');
  const input = /** @type {HTMLInputElement | null} */ (document.getElementById('spotlight-search-input'));
  const list = document.getElementById('spotlight-results-list');
  if (!overlay || !input || !list) return;

  const hide = () => {
    overlay.style.display = 'none';
    ModalManager.close(overlay);
  };
  const { search, stop } = connectSearch({ input, list, onDone: hide });
  const close = () => {
    stop();
    hide();
  };
  const open = () => {
    overlay.style.display = 'flex';
    input.value = '';
    search();
    ModalManager.open(overlay, { onClose: close, initialFocus: input });
  };

  // Verhindert, dass ein einziger ⌘K-Druck auf dem Mac erst über das Menü öffnet und sofort per keydown wieder schließt
  const SHORTCUT_DEDUPE_MS = 250;
  let lastShortcutAt = -Infinity;
  const toggleFromShortcut = () => {
    const now = performance.now();
    if (now - lastShortcutAt < SHORTCUT_DEDUPE_MS) return;
    lastShortcutAt = now;
    if (overlay.style.display === 'flex') close();
    else open();
  };

  document.getElementById('spotlight-modal-close')?.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return;
    e.preventDefault();
    toggleFromShortcut();
  });
  // Tastenkürzel der iOS-App auf iPad und Mac
  window.addEventListener('bw:nativeShortcut', (/** @type {CustomEvent} */ e) => { if (e.detail?.action === 'search') toggleFromShortcut(); });
}
