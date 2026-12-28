/** BEST WEATHER — Tour: Gefahren, bester Tag, Anstiege und Hinweise zum Boden */

import { escapeHtml } from '../../core/domUtils.js';
import { formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { officialDays } from '../../engines/avalanche.js';
import { describeGround } from '../../engines/tour.js';
import { levelBadge } from '../snowAndAvalanche.js';
import { clock, dayName, metres, temp } from './format.js';
import { setPosition, updateTour } from './session.js';

const byId = (id) => document.getElementById(id);
const LEVEL_NAMES = { red: 'ernste Gefahr', yellow: 'erhöhte Vorsicht', none: 'nichts Auffälliges' };

export function renderHazards() {
  const list = byId('hazard-alerts-list');
  if (!list) return;
  const { tour, loadState } = state.sports;
  if (!tour.isCovered) {
    list.innerHTML = `<li class="tour-hazard"><div><strong>${loadState === 'loading' ? 'Wird geprüft …' : 'Keine Bewertung möglich'}</strong>${loadState === 'loading' ? '' : '<p>Ohne Wetterdaten für den ganzen Zeitraum kann die App keine Gefahren erkennen.</p>'}</div></li>`;
    return;
  }
  list.innerHTML = tour.hazards.length
    ? tour.hazards.map((h) => `<li class="tour-hazard" data-level="${h.level}"><span class="level-mark" data-level="${h.level}" role="img" aria-label="${LEVEL_NAMES[h.level]}"></span><div><strong>${escapeHtml(h.title)}</strong><p>${escapeHtml(h.detail)}</p></div></li>`).join('')
    : `<li class="tour-hazard" data-level="none"><span class="level-mark" data-level="none"></span><div><strong>Im Wettermodell nichts Auffälliges</strong><p>Geprüft von ${clock(tour.startMs)} bis ${clock(tour.endMs)} Uhr: Gewitter, Böen, Niederschlag, Glätte, Kälte, Hitze, Sicht und Tageslicht.</p></div></li>`;
}

function dayHtml(day, official) {
  const isSelected = day.dateKey === state.sports.startDate;
  const name = `<span class="tour-day-name">${dayName(day.dateKey)}</span>`;
  const danger = official ? `<span class="tour-day-danger">Lawinen ${levelBadge(official.level, { isSmall: true })}</span>` : '';
  if (!day.isCovered) return `<li><button type="button" class="tour-day" data-date="${day.dateKey}" aria-pressed="${isSelected}">${name}<span class="tour-day-reason">keine Vorhersage</span></button></li>`;
  const reason = day.hazards[0]?.title || (day.rainMm >= 0.2 ? 'etwas Niederschlag' : 'nichts Auffälliges');
  return `
    <li><button type="button" class="tour-day" data-date="${day.dateKey}" aria-pressed="${isSelected}">
      ${name}
      <span class="tour-day-icon" role="img" aria-label="${escapeHtml(day.label)}">${day.icon}</span>
      <span class="tour-day-temp">${temp(day.temp.min, { withUnit: false })} bis ${temp(day.temp.max)}</span>
      <span class="tour-day-rain">💧 ${formatNumber(day.rainMm, 1)} mm</span>
      <span class="tour-day-wind">💨 ${formatNumber(Math.round(day.gusts))} km/h</span>
      <span class="tour-day-reason"><span class="level-mark" data-level="${day.level}" role="img" aria-label="${LEVEL_NAMES[day.level]}"></span>${escapeHtml(reason)}</span>
      ${danger}
    </button></li>`;
}

export function renderPlanner() {
  const card = byId('sports-pro-planner-card');
  if (!card) return;
  const { tour, bulletin, startClock, places } = state.sports;
  card.hidden = !tour.days.length;
  if (card.hidden) return;
  const intro = byId('sp-10day-hint');
  if (intro) intro.textContent = `Dieselbe Tour mit Start um ${startClock} Uhr. Tippe auf einen Tag, um ihn zu übernehmen.`;
  const official = tour.sport.category === 'skitour' ? officialDays(bulletin, tour.days.map((d) => d.dateKey), tour.utcOffsetSeconds) : [];
  const list = byId('sp-10day-list');
  const focused = list.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.date : null;
  list.innerHTML = tour.days.map((day) => dayHtml(day, official.find((o) => o.dateKey === day.dateKey))).join('');
  if (focused) /** @type {HTMLElement | null} */ (list.querySelector(`[data-date="${focused}"]`))?.focus({ preventScroll: true });

  const ground = byId('sp-ground-notes');
  ground.innerHTML = describeGround(tour, places).map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  byId('sp-ground-section').hidden = !ground.childElementCount;
  const climbs = [...tour.climbs].sort((a, b) => b.gainM - a.gainM).slice(0, 5).sort((a, b) => a.startKm - b.startKm);
  byId('sp-climbs-section').hidden = !climbs.length;
  byId('sp-climbs-list').innerHTML = climbs.map((c) => `
    <li><button type="button" class="tour-climb" data-km="${c.startKm}"><strong>${metres(c.gainM)} bis auf ${metres(c.topEle)}</strong>
      <span>ab km ${formatNumber(c.startKm, 1)}, ${formatNumber(c.lengthKm, 1)} km lang, im Schnitt ${formatNumber(c.gradePct, 1)} %</span></button></li>`).join('');
}

export function setupPlanner() {
  byId('sp-10day-list')?.addEventListener('click', (e) => {
    const row = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-date]'));
    if (row) updateTour({ startDate: row.dataset.date });
  });
  byId('sp-climbs-list')?.addEventListener('click', (e) => {
    const row = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-km]'));
    if (!row) return;
    setPosition(Number(row.dataset.km));
    byId('sports-map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
