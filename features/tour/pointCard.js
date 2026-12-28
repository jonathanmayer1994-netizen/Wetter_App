/** BEST WEATHER — Tour: Wetter an der gewählten Stelle der Strecke */

import { ratingAt } from '../../core/avalancheRegions.js';
import { formatRate } from '../../core/conditions.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { getEawsScaleMeta } from '../../engines/avalancheMeta.js';
import { findHazards, relativeWind } from '../../engines/tour.js';
import { clock, kilometres, metres, temp } from './format.js';
import { positionPoint, setPosition } from './session.js';

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el && el.textContent !== text) el.textContent = text;
};
/** So nah an einer Station trägt die Stelle deren Namen. */
const STOP_REACH_KM = 0.15;

/** Was an dieser Stelle Aufmerksamkeit braucht: Wetter, amtliche Lawinenstufe und Neigung des Hanges. */
function notesAt(point, weather) {
  const { tour, avalanche, terrain } = state.sports;
  const notes = weather ? findHazards({ checks: [{ point, ms: point.arrivalMs, weather }], startMs: point.arrivalMs, endMs: point.arrivalMs }).map((h) => h.title) : [];
  if (tour.sport.category === 'skitour') {
    const level = finite(point.ele) ? ratingAt(avalanche, point.ele, Number(clock(point.arrivalMs).slice(0, 2)) >= 12) : null;
    if (level) notes.push(`Lawinenbericht für diese Höhe: Stufe ${level} (${getEawsScaleMeta(level).label.toLowerCase()})`);
    const slope = terrain?.[point.index]?.slopeDeg;
    if (slope >= 30) notes.push(`Hang etwa ${Math.round(slope)}° steil`);
  }
  return notes;
}

export function renderPoint() {
  const { tour } = state.sports;
  const point = positionPoint();
  if (!point) return;
  const last = tour.points[tour.points.length - 1].distFromStartKm;
  const weather = tour.weatherAt(point);
  const stop = tour.stops.find((s) => s.kind !== 'between' && Math.abs(s.point.distFromStartKm - point.distFromStartKm) <= STOP_REACH_KM);
  setText('cwc-title', stop?.label || 'Unterwegs');
  const place = [`km ${formatNumber(point.distFromStartKm, 1)}`, finite(point.ele) ? metres(point.ele) : ''].filter(Boolean).join(' · ');
  setText('cwc-sub', place);
  setText('cwc-time', `${clock(point.arrivalMs)} Uhr`);
  setText('cwc-cond', weather ? `${weather.icon} ${weather.label}` : '–');
  setText('cwc-temp', temp(weather?.temp));
  setText('cwc-felt', weather ? `gefühlt ${temp(weather.felt)}` : '');
  setText('cwc-wind', weather ? `${formatNumber(Math.round(weather.wind))} km/h` : '–');
  const relative = tour.sport.category === 'bike' ? relativeWind(tour.points, point.index, weather) : null;
  setText('cwc-gusts', weather ? `Böen ${formatNumber(Math.round(weather.gusts))} km/h${relative && weather.wind >= 5 ? `, ${relative.label}` : ''}` : '');
  setText('cwc-precip', weather ? formatRate(weather.rate, { withUnit: true }) : '–');
  setText('cwc-pop', finite(weather?.pop) ? `Risiko ${Math.round(weather.pop)} %` : '');
  const notes = byId('cwc-notes');
  if (notes) {
    notes.textContent = notesAt(point, weather).join(' · ');
    notes.hidden = !notes.textContent;
  }

  const slider = /** @type {HTMLInputElement | null} */ (byId('sports-route-slider'));
  if (slider) {
    slider.max = String(last);
    slider.step = String(last / 500);
    if (document.activeElement !== slider || Math.abs(Number(slider.value) - state.sports.positionKm) > last / 400) slider.value = String(state.sports.positionKm);
    slider.setAttribute('aria-valuetext', `${place}, ${clock(point.arrivalMs)} Uhr${weather ? `, ${weather.label}, ${temp(weather.temp)}` : ''}`);
  }
  setText('cockpit-slider-total', kilometres(last));
  const jumps = { start: 0, top: tour.topIndex > 0 ? tour.points[tour.topIndex].distFromStartKm : -1, finish: last };
  document.querySelectorAll('[data-jump]').forEach((/** @type {HTMLElement} */ button) => {
    const km = jumps[button.dataset.jump];
    button.hidden = button.dataset.jump === 'top' && (km <= 0 || km === last);
    button.dataset.km = String(km);
    button.setAttribute('aria-pressed', String(Math.abs(km - point.distFromStartKm) < STOP_REACH_KM));
  });
}

export function setupPoint() {
  byId('sports-route-slider')?.addEventListener('input', (e) => setPosition(Number(/** @type {HTMLInputElement} */ (e.target).value)));
  document.querySelectorAll('[data-jump]').forEach((/** @type {HTMLElement} */ button) => {
    button.addEventListener('click', () => setPosition(Number(button.dataset.km)));
  });
}
