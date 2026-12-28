/** BEST WEATHER — Bergansicht: Lawinenbericht, Schnee und Webcams */

import { escapeHtml } from '../../core/domUtils.js';
import { parseLocalDateKey, placeOffsetSec } from '../../core/forecastIndex.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { shortWeekday, toLocationDateKey } from '../../core/timeUtils.js';
import { webcamsNear } from '../../data/webcams.js';
import { CHART_COLORS, renderChart } from '../charts.js';
import { avalancheReportHtml, snowStationsHtml } from '../snowAndAvalanche.js';

const byId = (id) => document.getElementById(id);
const cm = (v) => (finite(v) ? `${formatNumber(v, v > 0 && v < 10 ? 1 : 0)} cm` : '–');

/** Ein amtlicher Bericht steht über der Vorhersage, der bloße Hinweis auf den Dienst weiter unten. */
export function renderAvalancheCard() {
  const card = byId('avalanche-danger-card');
  if (!card) return;
  const report = state.microData.avalanche;
  card.hidden = !report;
  if (!report) return;
  const isLoading = !report.isOfficialBulletin && !state.sources.isComplete;
  byId('avalanche-body').innerHTML = isLoading ? '<p class="vfy-note">Der Lawinenbericht wird geladen …</p>' : avalancheReportHtml(report, placeOffsetSec());
  const follower = byId(report.isOfficialBulletin ? 'summit-card' : 'snow-card');
  if (follower && card.nextElementSibling !== follower) follower.before(card);
}

export function renderSnowCard() {
  const card = byId('snow-card');
  if (!card) return;
  const { snow } = state.microData;
  card.hidden = !snow || !(snow.stations.length || snow.past24hCm > 0 || snow.days.some((d) => d.snowCm > 0));
  if (card.hidden) return;
  byId('snow-body').innerHTML = `
    ${state.sources.isComplete ? snowStationsHtml(snow.stations) : '<p class="vfy-note">Schneehöhen werden geladen …</p>'}
    <dl class="fact-grid">
      <div><dt>Neuschnee, letzte 24 Stunden</dt><dd>${cm(snow.past24hCm)}</dd><dd class="fact-sub">laut Wettermodell</dd></div>
      <div><dt>Neuschnee, nächste 24 Stunden</dt><dd>${cm(snow.next24hCm)}</dd><dd class="fact-sub">laut Vorhersage</dd></div>
    </dl>`;
  const today = toLocationDateKey(Date.now(), placeOffsetSec());
  const days = snow.days.filter((d) => d.dateKey >= today);
  renderChart(byId('snow-chart'), {
    kind: 'bars',
    label: 'Neuschnee je Tag laut Vorhersage',
    unit: 'cm',
    digits: 1,
    minSpan: 10,
    points: days.map(({ dateKey }) => {
      const date = parseLocalDateKey(dateKey);
      return {
        name: dateKey === today ? 'Neuschnee heute' : `Neuschnee am ${date.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' })}`,
        tick: shortWeekday(dateKey)
      };
    }),
    series: [{ name: 'Neuschnee', color: CHART_COLORS.blue, values: days.map((d) => d.snowCm) }]
  });
}

export function renderWebcamsCard() {
  const card = byId('mountain-webcams-card');
  if (!card) return;
  const { lat, lon } = state.currentLocation;
  const list = webcamsNear(lat, lon);
  card.hidden = !list.length;
  byId('mountain-webcams-list').innerHTML = list.map((c) => {
    const facts = [c.elevation && `${formatNumber(c.elevation)} m`, c.view && `Blick nach ${c.view}`, `${formatNumber(c.distanceKm, c.distanceKm < 10 ? 1 : 0)} km entfernt`, c.provider];
    return `<li><a class="webcam-link" href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer"><strong>${escapeHtml(c.title)}\u00a0↗</strong><span>${escapeHtml(facts.filter(Boolean).join(' · '))}</span></a></li>`;
  }).join('');
}
