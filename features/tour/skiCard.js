/** BEST WEATHER — Skitour: amtlicher Lawinenbericht, Schnee und Hangneigung am Weg */

import { escapeHtml } from '../../core/domUtils.js';
import { sumPast24h } from '../../core/forecast.js';
import { describeDirection, finite, formatNumber, sumNextHours } from '../../core/metrics.js';
import { currentHourIndex } from '../../core/nowcastEngine.js';
import { state } from '../../core/state.js';
import { avalancheReportHtml, snowStationsHtml } from '../snowAndAvalanche.js';
import { metres } from './format.js';
import { showSlopes } from './routeMap.js';

const byId = (id) => document.getElementById(id);
const SLOPE_SHARES = [
  { key: 'under30', label: 'unter 30°', color: 'var(--steep-1)' },
  { key: 'from30', label: '30 bis 35°', color: 'var(--steep-2)' },
  { key: 'from35', label: '35 bis 40°', color: 'var(--steep-3)' },
  { key: 'from40', label: 'über 40°', color: 'var(--steep-4)' }
];

function slopesHtml() {
  const { tour, loadState } = state.sports;
  const { slopes } = tour;
  if (!slopes) return `<p class="vfy-note">${loadState === 'loading' ? 'Die Hangneigung wird berechnet …' : 'Für diese Strecke ist keine Hangneigung verfügbar.'}</p>`;
  const shares = SLOPE_SHARES.map((s) => ({ ...s, value: slopes.share[s.key] }));
  const aspect = describeDirection(slopes.steepestAspectDeg);
  return `
    <div class="slope-bar" aria-hidden="true">${shares.filter((s) => s.value > 0).map((s) => `<i style="flex-grow:${s.value};background:${s.color}"></i>`).join('')}</div>
    <ul class="slope-shares">${shares.map((s) => `<li><i style="background:${s.color}"></i>${s.label}: <strong>${formatNumber(s.value)} %</strong></li>`).join('')}</ul>
    <p>Steilster Hang am Weg: etwa ${slopes.maxDeg}°${aspect ? ` nach ${escapeHtml(aspect.name)}` : ''}, bei km ${formatNumber(slopes.steepestPoint.distFromStartKm, 1)} auf ${metres(slopes.steepestPoint.ele)}.</p>
    <button type="button" class="tour-link" id="ski-show-slopes">Steile Hänge auf der Karte zeigen</button>
    <p class="vfy-note">Berechnet aus einem Geländemodell mit etwa 25 m Raster. Kleine Steilstufen fehlen darin. Auch flache Wege können unter Steilhängen liegen.</p>`;
}

/** Neuschnee laut Wettermodell am höchsten Vorhersagepunkt. */
function modelSnowHtml() {
  const { places, tour } = state.sports;
  const top = places.filter((p) => p.forecast).sort((a, b) => (b.elevation ?? 0) - (a.elevation ?? 0))[0];
  if (!top) return '';
  const hour = currentHourIndex(top.forecast);
  const next = hour < 0 ? null : sumNextHours(top.forecast.hourly.snowfall, hour, 24);
  const cm = (v) => (finite(v) ? `${formatNumber(v, v > 0 && v < 10 ? 1 : 0)} cm` : '–');
  return `
    <dl class="fact-grid">
      <div><dt>Neuschnee in den letzten 24 Stunden</dt><dd>${cm(sumPast24h(top.forecast, 'snowfall'))}</dd></div>
      <div><dt>Neuschnee in den nächsten 24 Stunden</dt><dd>${cm(next)}</dd></div>
      <div><dt>Schneehöhe zum Start der Tour</dt><dd>${cm(tour.snowDepthCm)}</dd></div>
    </dl>
    <p class="vfy-note">Laut Wettermodell für ${metres(top.elevation)}. Verwehungen und Schatten kennt das Modell nicht.</p>`;
}

export function renderSkiCard() {
  const card = byId('skitour-dashboard-card');
  if (!card) return;
  const { tour, avalanche, snowStations, loadState } = state.sports;
  card.hidden = tour.sport.category !== 'skitour';
  if (card.hidden) return;
  byId('ski-avalanche').innerHTML = avalanche && loadState !== 'loading'
    ? avalancheReportHtml(avalanche, tour.utcOffsetSeconds)
    : `<p class="vfy-note">${loadState === 'loading' ? 'Der Lawinenbericht wird geladen …' : 'Für diese Höhe gibt es keinen Lawinenbericht.'}</p>`;
  byId('ski-snow').innerHTML = loadState === 'loading' ? '<p class="vfy-note">Schneehöhen werden geladen …</p>' : snowStationsHtml(snowStations?.stations || []) + modelSnowHtml();
  byId('ski-slopes').innerHTML = slopesHtml();
  byId('ski-show-slopes')?.addEventListener('click', () => {
    showSlopes(true);
    byId('sports-map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
