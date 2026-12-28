/**
 * BEST WEATHER — Verbindung zu Widgets, Siri und Sperrbildschirm der iOS-App
 *
 * Swift bekommt den geöffneten Ort, die Favoriten und die Einheit. Dazu kommt eine Kopie der Einstellungen, denn iOS darf
 * den Speicher des WebViews bei Platzmangel leeren. Im Browser passiert hier nichts.
 */

import { isSamePlace, plainPlaceName } from '../core/contracts.js';
import { isNativeIosApp, showRainOnLockScreen, syncNativeAppState } from '../core/nativeBridge.js';
import { showNotice } from '../core/notice.js';
import { isExamplePlace } from '../core/startPlace.js';
import { state } from '../core/state.js';
import { onWeatherUpdated } from '../core/weatherUpdates.js';
import { AlpineStorage } from '../storage.js';
import { switchTab } from './navigation.js';
import { loadLocation } from './placeLoader.js';

const RAIN_NOTICES = {
  dry: 'In den nächsten zwei Stunden fällt an diesem Ort nichts mehr.',
  offline: 'Der Regenverlauf ließ sich nicht laden. Versuche es mit Empfang noch einmal.',
  unavailable: 'iOS lässt die Anzeige gerade nicht zu. Du erlaubst sie in den Einstellungen des iPhones unter „Best Weather“ mit „Live-Aktivitäten“.'
};

let lastSent = '';

/** Ort ohne genaue Position: auf rund 100 m gerundet wie bei jeder Abfrage */
const forNative = (place) => ({
  name: plainPlaceName(place), lat: Number(place.lat.toFixed(3)), lon: Number(place.lon.toFixed(3)), elevation: place.elevation ?? null
});

function sync() {
  const appState = {
    // Der Beispielort beim ersten Öffnen ist nicht gewählt und gehört in kein Widget
    place: isExamplePlace() ? null : forNative(state.currentLocation),
    favorites: state.favorites.map(forNative),
    unit: state.unit,
    settings: AlpineStorage.exportSettings()
  };
  const text = JSON.stringify(appState);
  if (text === lastSent) return;
  lastSent = text;
  syncNativeAppState(appState);
}

async function showRain(button) {
  button.disabled = true;
  const answer = await showRainOnLockScreen({ place: forNative(state.currentLocation), unit: state.unit });
  button.disabled = false;
  if (answer?.ok) showNotice('Der Regenverlauf steht jetzt auf dem Sperrbildschirm. Er frischt sich auf, sobald du die App öffnest.');
  else showNotice(RAIN_NOTICES[answer?.error] || RAIN_NOTICES.unavailable, { isError: true });
}

/** Ein Widget oder der Regenverlauf wurde angetippt. */
function openPlace(place) {
  switchTab('tab-overview');
  if (isSamePlace(place, state.currentLocation)) return;
  loadLocation(state.favorites.find((f) => isSamePlace(f, place)) || place);
}

export function setupNativeSync() {
  if (!isNativeIosApp()) return;
  onWeatherUpdated(sync);
  document.addEventListener('visibilitychange', () => { if (document.hidden) sync(); });
  window.addEventListener('bw:openPlace', (/** @type {CustomEvent} */ e) => openPlace(e.detail));
  document.getElementById('hourly-nowcast-banner')?.addEventListener('click', (e) => {
    const button = /** @type {HTMLElement} */ (e.target).closest('.rain-lock-btn');
    if (button) showRain(button);
  });
}
