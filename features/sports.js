/**
 * BEST WEATHER — Touren-Tab: Strecke öffnen und Ansichten verbinden
 */

import { holdPage } from '../core/holdPage.js';
import { state } from '../core/state.js';
import { GPX_LIMITS } from '../engines/gpx.js';
import { renderHero, setupShareButton, showTourError } from './tour/heroCard.js';
import { renderHazards, renderPlanner, setupPlanner } from './tour/plannerCard.js';
import { renderPoint, setupPoint } from './tour/pointCard.js';
import { renderProfile, renderProfilePosition } from './tour/profile.js';
import { fitRoute, renderMapPosition, renderRoute, renderStopLabels, setupRouteMap } from './tour/routeMap.js';
import { loadTourSettings, onTourChange, openGpxFile, openSampleTour, recompute, refreshTourIfOld, restoreTour } from './tour/session.js';
import { renderSettings, setupSettings } from './tour/settingsCard.js';
import { renderSkiCard } from './tour/skiCard.js';
import { markCurrentStop, renderStops, setupStops } from './tour/stopList.js';
import { renderTrafficLight } from './tour/trafficLight.js';
import { updateNavigationWarningBadges } from './warnings.js';

const byId = (id) => document.getElementById(id);

const RENDER = {
  track() {
    renderRoute();
    renderStopLabels();
    renderProfile();
    renderPosition();
  },
  tour() {
    renderHero();
    renderSettings();
    renderHazards();
    renderTrafficLight(state.sports.tour, state.sports.avalanche);
    renderProfile();
    renderStops();
    renderSkiCard();
    renderPlanner();
    renderStopLabels();
    renderPosition();
    showTourError();
    updateNavigationWarningBadges();
  },
  position: renderPosition,
  error: showTourError
};

function renderPosition() {
  renderPoint();
  renderProfilePosition();
  renderMapPosition();
  markCurrentStop();
}

async function openFile(file) {
  if (!file) return;
  if (file.size > GPX_LIMITS.bytes) {
    state.sports.error = 'Die Datei ist größer als 10 MB.';
    showTourError();
    return;
  }
  await openGpxFile(file);
}

function setupUpload() {
  const input = /** @type {HTMLInputElement | null} */ (byId('sports-file-input'));
  const zone = byId('sports-upload-card');
  if (!input || !zone) return;
  byId('sports-browse-btn')?.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    openFile(input.files?.[0]);
    // Dieselbe Datei soll sich nach einer Änderung erneut öffnen lassen
    input.value = '';
  });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('is-dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('is-dragover');
    openFile(e.dataTransfer?.files?.[0]);
  });
  document.querySelectorAll('.tour-sample-btn').forEach((/** @type {HTMLElement} */ button) => {
    button.addEventListener('click', () => openSampleTour(button.dataset.tour));
  });
}

function setupSportsTab() {
  loadTourSettings();
  setupUpload();
  setupSettings();
  setupPoint();
  setupRouteMap();
  setupStops();
  setupPlanner();
  setupShareButton();
  onTourChange((change) => holdPage(RENDER[change]));
}

/** Beim ersten Öffnen kommt die letzte Tour, später wird nur aufgefrischt, was veraltet ist. */
export async function openSportsTab() {
  if (!state.sports.initialized) {
    state.sports.initialized = true;
    setupSportsTab();
    await restoreTour();
    return;
  }
  requestAnimationFrame(fitRoute);
  refreshTourIfOld();
}

/** Nach dem Wechsel zwischen °C und °F. */
export const refreshTourTexts = () => recompute();
