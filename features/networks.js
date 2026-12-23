/**
 * BEST WEATHER — Networks & Data Transparency Feature Module (Task 1a)
 * Station badge and category quick navigation of the data source page.
 */

import { state } from '../core/state.js';
import { getForecastProvider } from './overview.js';

/**
 * Zeigt, ob für den aktuellen Ort eine echte Messstation in die Anzeige einfließt.
 */
export function updateGeoRoutingNetworks() {
  renderCurrentForecastSource();
  const badge = document.getElementById('active-routing-badge');
  if (!badge || !state.currentLocation) return;
  const bias = state.microData?.biasCorrection;
  badge.innerText = (bias?.stationApplied && bias.stationName)
    ? `Messstation: ${bias.stationName} (${bias.stationNetwork})`
    : 'Ohne Messstation: nur Modelle';
}

/** Welcher Dienst die gerade angezeigte Vorhersage liefert und was die App dabei selbst berechnet hat. */
function renderCurrentForecastSource() {
  const el = document.getElementById('sources-current-forecast');
  if (!el || !state.weatherData) return;
  const { name, url, isFallback } = getForecastProvider(state.weatherData);
  const link = document.createElement('a');
  link.className = 'net-source-link';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = `${name} ↗`;
  const estimated = state.weatherData._estimatedFields || [];
  el.replaceChildren('Aktuelle Vorhersage: ', link);
  if (isFallback) el.append(' (Ersatz, weil Open-Meteo gerade nicht erreichbar ist)');
  if (isFallback && estimated.length) el.append(`. Von der App berechnet: ${estimated.join(', ')}`);
}

/**
 * Smooth scrolling and active-highlighting for Tab 5 sources quick navigation
 */
export function setupSourcesQuickNav() {
  document.querySelectorAll('.sources-nav-btn').forEach(btn => {
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = btn.getAttribute('href')?.replace('#', '');
      if (!targetId) return;
      const targetElem = document.getElementById(targetId);
      if (targetElem) {
        document.querySelectorAll('.sources-nav-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        targetElem.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
}
