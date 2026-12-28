/**
 * BEST WEATHER — Übersicht
 * Kopfbereich: hero.js, Stundenleiste: hourlyStrip.js, Zehn-Tage-Liste: dailyList.js, Kacheln: bentoTiles.js
 */

import { refreshOfficialWarnings } from './warnings.js';
import { state } from '../core/state.js';
import { renderHero, updateHeroHazardAlert } from './hero.js';
import { renderHourlySlider } from './hourlyStrip.js';
import { loadModelComparison, renderModelCard } from './modelCard.js';
import { renderBentoGrid } from './bentoTiles.js';
import { renderDailyList, updateDailyWarnings } from './dailyList.js';
import { AlpineStorage } from '../storage.js';

export function renderOverviewTab() {
  const weather = state.weatherData;
  if (!weather?.current) return;
  const { current, daily, hourly } = weather;
  renderHero(weather);
  renderHourlySlider();
  renderDailyList(daily, hourly);
  renderBentoGrid(weather);
  const updateHazard = () => updateHeroHazardAlert(current, daily, hourly, state.microData);
  updateHazard();
  refreshOfficialWarnings(state.currentLocation, () => {
    updateHazard();
    updateDailyWarnings();
  });
}

/**
 * Auf dem iPad sind rechts alle zehn Tage offen und brauchen je zwei Zeilen. Dort füllen die Kacheln die Spalte unter den Stunden.
 * Ab 1237 px genügt je Tag eine Zeile, dann passen sie wieder unter die Liste.
 */
export function setupOverviewLayout() {
  const tiles = document.getElementById('bento-grid');
  const hoursColumn = document.querySelector('.overview-col-left');
  const days = document.querySelector('.daily-card');
  if (!tiles || !hoursColumn || !days) return;
  const isMedium = window.matchMedia('(min-width: 1024px) and (max-width: 1236px)');
  const place = () => (isMedium.matches ? hoursColumn.append(tiles) : days.after(tiles));
  isMedium.addEventListener('change', place);
  place();
}

const isExpertSectionOpen = () => document.getElementById('expert-details-container')?.classList.contains('is-hidden') === false;

/** Der Modellvergleich lädt nur, solange sein Bereich offen ist. */
export function renderExpertSection() {
  if (!isExpertSectionOpen() || !state.weatherData) return;
  loadModelComparison();
  renderModelCard();
}

/** Bereich mit Messwerten und Modellvergleich; ob er offen ist, merkt sich das Gerät. */
export function setupExpertModeToggle() {
  const btn = document.getElementById('expert-mode-toggle-btn');
  const container = document.getElementById('expert-details-container');
  const shell = document.getElementById('expert-accordion-shell');
  if (!btn || !container) return;

  const syncExpandedUI = (expanded) => {
    container.classList.toggle('is-hidden', !expanded);
    btn.classList.toggle('is-expanded', expanded);
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (shell) shell.classList.toggle('is-expanded', expanded);
  };

  const isEnabled = Boolean(AlpineStorage.safeGetItem('alpine_expert_mode_enabled', false));
  syncExpandedUI(isEnabled);

  btn.addEventListener('click', () => {
    const nextExpanded = container.classList.contains('is-hidden');
    syncExpandedUI(nextExpanded);
    AlpineStorage.safeSetItem('alpine_expert_mode_enabled', nextExpanded);
    renderExpertSection();
  });
}
