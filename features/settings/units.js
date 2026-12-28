/**
 * BEST WEATHER — Einstellungen: Temperatur in °C oder °F
 */

import { state } from '../../core/state.js';
import { AlpineStorage } from '../../storage.js';
import { refreshTourTexts } from '../lazyTabs.js';
import { refreshPlaceView } from '../placeLoader.js';

const UNIT_KEY = 'best_weather_unit';

export function setupUnits() {
  /** @type {HTMLElement[]} */
  const buttons = Array.from(document.querySelectorAll('.sus-btn[data-unit]'));
  const show = () => buttons.forEach((button) => {
    const isOn = button.dataset.unit === state.unit;
    button.classList.toggle('active', isOn);
    button.setAttribute('aria-pressed', String(isOn));
  });
  buttons.forEach((button) => button.addEventListener('click', () => {
    if (state.unit === button.dataset.unit) return;
    state.unit = button.dataset.unit;
    AlpineStorage.safeSetItem(UNIT_KEY, state.unit);
    show();
    // Die Karte liest die Einheit beim nächsten Öffnen
    refreshPlaceView();
    refreshTourTexts();
  }));
  show();
}
