/**
 * BEST WEATHER — Übersicht: bis wann der geöffnete Ort ohne Empfang nutzbar ist
 *
 * Die Zeile steht nur da, wenn der Ort wirklich gespeichert ist. Der Hinweis darunter erklärt das einmal: Er bleibt stehen, bis ihn
 * jemand schließt oder „Mehr dazu“ wählt, und kommt dann nicht wieder.
 */

import { isSamePlace } from '../core/contracts.js';
import { holdPage } from '../core/holdPage.js';
import { isExamplePlace } from '../core/startPlace.js';
import { state } from '../core/state.js';
import { shortDate } from '../core/timeUtils.js';
import { AlpineStorage } from '../storage.js';

const HINT_SEEN_KEY = 'best_weather_offline_hint_seen';
const byId = (id) => document.getElementById(id);

/** Für einen neuen Ort, solange noch nicht bekannt ist, ob er gespeichert ist. */
export function hideOfflineUse() {
  byId('offline-use-btn').hidden = true;
}

export async function renderOfflineUse() {
  const place = state.currentLocation;
  const saved = await AlpineStorage.getOfflineState(place);
  if (!isSamePlace(place, state.currentLocation)) return;
  // Am Beispielort steht schon die Frage nach dem richtigen Ort
  const isPlaceAsked = isExamplePlace() && !state.favorites.length;
  const isHintShown = Boolean(saved) && !isPlaceAsked && !AlpineStorage.safeGetItem(HINT_SEEN_KEY);
  holdPage(() => {
    byId('offline-use-btn').hidden = !saved;
    byId('offline-hint').hidden = !isHintShown;
    if (saved) byId('offline-use-text').textContent = `${state.isOfflineMode ? 'Gespeichertes Wetter, gilt' : 'Ohne Empfang nutzbar'} bis ${shortDate(saved.until)}`;
  });
}

function dismissHint() {
  AlpineStorage.safeSetItem(HINT_SEEN_KEY, '1');
  byId('offline-hint').hidden = true;
}

/** @param {{ openDetails: () => void }} handlers */
export function setupOfflineUse({ openDetails }) {
  byId('offline-use-btn').addEventListener('click', openDetails);
  byId('offline-hint-close').addEventListener('click', dismissHint);
  byId('offline-hint-more').addEventListener('click', () => {
    dismissHint();
    openDetails();
  });
}
