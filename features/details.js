/**
 * BEST WEATHER — Tab „Details“: Bergansicht für Gipfel und Hochlagen, Landansicht für alle anderen Orte
 */

import { state } from '../core/state.js';
import { KNOWN_PLACES } from '../data/places.js';
import { renderAltitudeCard, setupAltitudeCard } from './details/altitudeCard.js';
import { renderAvalancheCard, renderSnowCard, renderWebcamsCard } from './details/alpineCards.js';
import { renderGauges } from './details/gaugesCard.js';
import { loadLandValues, renderLandView, setupLandView } from './details/landView.js';
import { renderSlopeCard, setupSlopeCard } from './details/slopeCard.js';
import { renderSummitCard } from './details/summitCard.js';

/** Holt nach, was nur in diesem Tab gebraucht wird. */
export function openDetailsTab() {
  if (!state.currentLocation.isMountain) loadLandValues();
}

export function renderDetailsTab() {
  const isMountain = Boolean(state.currentLocation.isMountain);
  const parts = document.querySelectorAll('#tab-mountain [data-view]');
  if (!parts.length) return;
  parts.forEach((/** @type {HTMLElement} */ part) => { part.hidden = (part.dataset.view === 'mountain') !== isMountain; });
  renderGauges();
  if (isMountain) {
    renderSummitCard();
    renderAltitudeCard();
    renderSnowCard();
    renderAvalancheCard();
    renderSlopeCard();
    renderWebcamsCard();
  } else {
    renderLandView();
  }
  if (state.activeTab === 'tab-mountain') openDetailsTab();
}

export function setupDetailsTab() {
  setupAltitudeCard();
  setupSlopeCard();
  setupLandView();
  document.querySelectorAll('[data-mountain]').forEach((/** @type {HTMLElement} */ button) => {
    button.addEventListener('click', () => window.selectExactLocation(KNOWN_PLACES.find((p) => p.name === button.dataset.mountain)));
  });
  document.querySelectorAll('[data-toggle-view]').forEach((button) => {
    button.addEventListener('click', () => window.loadLocation({ ...state.currentLocation, isMountain: !state.currentLocation.isMountain }));
  });
}
