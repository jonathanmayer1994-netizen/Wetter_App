/**
 * BEST WEATHER — Einstellungen: Pollen und eigene Allergene
 */

import { ALL_POLLEN_KEYS, normalizePollenProfile } from '../../core/pollenEngine.js';
import { state } from '../../core/state.js';
import { AlpineStorage } from '../../storage.js';
import { setMapOverlay } from '../lazyTabs.js';
import { onPollenProfileChanged } from '../notifications.js';
import { refreshPlaceView } from '../placeLoader.js';

const PROFILE_KEY = 'best_weather_pollen_profile_v1';
const PRESETS = { all: ALL_POLLEN_KEYS, spring: ['alder', 'birch'], summer: ['grass'], late: ['mugwort', 'ragweed'] };

const byId = (id) => document.getElementById(id);
/** @returns {HTMLElement[]} */
const all = (selector) => [...document.querySelectorAll(selector)];

function show() {
  const { enabled, allergens, sensitivity } = state.pollenProfile;
  const press = (button, isOn, className) => {
    button.classList.toggle(className, isOn);
    button.setAttribute('aria-pressed', String(isOn));
  };
  /** @type {HTMLInputElement} */ (byId('pollen-toggle')).checked = enabled;
  byId('pollen-profile-panel').hidden = !enabled;
  byId('map-overlay-pollen-btn').hidden = !enabled;
  all('.ppp-chip[data-allergen]').forEach((chip) => press(chip, allergens.includes(chip.dataset.allergen), 'is-active'));
  all('.sus-btn[data-sensitivity]').forEach((button) => press(button, button.dataset.sensitivity === sensitivity, 'active'));
}

function change(changes) {
  state.pollenProfile = normalizePollenProfile({ ...state.pollenProfile, ...changes });
  AlpineStorage.safeSetItem(PROFILE_KEY, state.pollenProfile);
  show();
  if (!state.pollenProfile.enabled && state.map.activeOverlay === 'pollen') setMapOverlay('precip');
  onPollenProfileChanged();
  refreshPlaceView();
}

function toggleAllergen(key) {
  const { allergens } = state.pollenProfile;
  const next = allergens.includes(key) ? allergens.filter((k) => k !== key) : [...allergens, key];
  // Ohne Allergen gäbe es nichts zu zeigen; dafür ist der Schalter darüber da
  if (next.length) change({ allergens: next });
}

export function setupPollenProfile() {
  show();
  byId('pollen-toggle').addEventListener('change', (e) => change({ enabled: /** @type {HTMLInputElement} */ (e.target).checked }));
  all('.ppp-chip[data-allergen]').forEach((chip) => chip.addEventListener('click', () => toggleAllergen(chip.dataset.allergen)));
  all('.ppp-preset-btn[data-pollen-preset]').forEach((button) => button.addEventListener('click', () => change({ allergens: PRESETS[button.dataset.pollenPreset] })));
  all('.sus-btn[data-sensitivity]').forEach((button) => button.addEventListener('click', () => change({ sensitivity: button.dataset.sensitivity })));
}
