/** BEST WEATHER — Tour: Fahrplan mit Wetter zur Ankunftszeit */

import { formatRate } from '../../core/conditions.js';
import { escapeHtml } from '../../core/domUtils.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { levelBadge } from '../snowAndAvalanche.js';
import { clock, metres, temp } from './format.js';
import { positionPoint, setPosition } from './session.js';

const byId = (id) => document.getElementById(id);

function stopHtml(stop, isBike) {
  const { point, weather, wind } = stop;
  const place = [`km ${formatNumber(point.distFromStartKm, 1)}`, finite(point.ele) ? metres(point.ele) : ''].filter(Boolean).join(' · ');
  const windText = weather ? `${formatNumber(Math.round(weather.wind))} km/h${isBike && wind && weather.wind >= 5 ? ` ${wind.label}` : `, Böen ${formatNumber(Math.round(weather.gusts))}`}` : '–';
  return `
    <li><button type="button" class="tour-stop" data-km="${point.distFromStartKm}">
      <span class="tour-stop-time">${clock(stop.ms)}</span>
      <span class="tour-stop-place"><strong>${escapeHtml(stop.label)}</strong><small>${place}</small></span>
      <span class="tour-stop-weather">${weather ? `${weather.icon} ${escapeHtml(weather.label)}` : '–'}</span>
      <span class="tour-stop-temp"><strong>${temp(weather?.temp)}</strong><small>${weather ? `gefühlt ${temp(weather.felt)}` : ''}</small></span>
      <span class="tour-stop-wind">💨 ${windText}</span>
      <span class="tour-stop-rain">💧 ${formatRate(weather?.rate)}${finite(weather?.pop) ? ` (${Math.round(weather.pop)} %)` : ''}</span>
      ${stop.avalancheLevel ? `<span class="tour-stop-danger">Lawinenbericht ${levelBadge(stop.avalancheLevel, { isSmall: true })}</span>` : ''}
    </button></li>`;
}

export function renderStops() {
  const list = byId('sports-waypoints-list');
  if (!list) return;
  const { tour } = state.sports;
  list.innerHTML = tour.stops.map((stop) => stopHtml(stop, tour.sport.category === 'bike')).join('');
  markCurrentStop();
}

export function markCurrentStop() {
  const point = positionPoint();
  byId('sports-waypoints-list')?.querySelectorAll('.tour-stop').forEach((/** @type {HTMLElement} */ row) => {
    if (point && Math.abs(Number(row.dataset.km) - point.distFromStartKm) < 0.05) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  });
}

export function setupStops() {
  byId('sports-waypoints-list')?.addEventListener('click', (e) => {
    const row = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.tour-stop'));
    if (!row) return;
    setPosition(Number(row.dataset.km));
    byId('sports-map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
