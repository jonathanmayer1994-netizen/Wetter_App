/** BEST WEATHER — Tour: Sportart, Tempo, Start und Pause */

import { escapeHtml } from '../../core/domUtils.js';
import { formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { addCalendarDays } from '../../core/timeUtils.js';
import { paceFor, SPORTS } from '../../engines/tour.js';
import { clock, dateKeyOf, dayName, duration, todayKey } from './format.js';
import { currentPace, currentSport, setPace, updateTour } from './session.js';

const CATEGORIES = { mountain: 'Zu Fuß', bike: 'Rad', skitour: 'Skitour' };

/** Regler je Größe; `key` ist der Name in SPORTS[…].pace. */
const CONTROLS = {
  bikeKmh: { label: 'Tempo in der Ebene', unit: 'km/h', min: 10, max: 45, step: 0.5 },
  walkKmh: { label: 'Gehtempo in der Ebene', unit: 'km/h', min: 1.5, max: 14, step: 0.5 },
  ascentMh: { label: 'Höhenmeter im Aufstieg', unit: 'm/h', min: 150, max: 1500, step: 25 },
  skiAscentMh: { label: 'Höhenmeter im Aufstieg', unit: 'm/h', min: 150, max: 1500, step: 25 },
  skiDescentKmh: { label: 'Tempo in der Abfahrt', unit: 'km/h', min: 8, max: 50, step: 1 }
};

const PACE_NOTES = {
  bike: 'Steigungen und Abfahrten rechnet die App aus dem Höhenprofil dazu.',
  mountain: 'Gerechnet nach DIN 33466, der Norm für Gehzeiten auf Wanderwegen: 4 km, 300 m Aufstieg oder 500 m Abstieg pro Stunde. Änderst du den Aufstieg, ändert sich der Abstieg im gleichen Verhältnis.',
  skitour: 'Im Aufstieg gerechnet wie eine Wanderung nach DIN 33466. Am höchsten Punkt kommen 10 Minuten zum Abfellen dazu.'
};

const byId = (id) => document.getElementById(id);
const body = () => byId('sports-setup-body');
/** Zeigt, welcher der Knöpfe mit `data-<name>` gerade gilt. */
const markChosen = (name, value) => body().querySelectorAll(`.tour-chip[data-${name}]`).forEach((/** @type {HTMLElement} */ chip) => {
  chip.setAttribute('aria-pressed', String(chip.dataset[name] === value));
});
const decimals = (control) => (control.step < 1 ? 1 : 0);
const press = (isActive) => `aria-pressed="${isActive}"`;

function paceHtml(key) {
  const c = CONTROLS[key];
  const usual = paceFor(state.sports.sportType)[key];
  return `
    <div class="tour-pace" data-pace="${key}">
      <div class="tour-pace-head"><label for="tour-pace-${key}">${c.label}</label><output data-value></output></div>
      <div class="tour-pace-row">
        <button type="button" class="tour-step" data-step="-1" aria-label="${c.label} verringern">−</button>
        <input type="range" id="tour-pace-${key}" min="${c.min}" max="${c.max}" step="${c.step}">
        <button type="button" class="tour-step" data-step="1" aria-label="${c.label} erhöhen">+</button>
      </div>
      <button type="button" class="tour-link" data-usual>Üblich: ${formatNumber(usual, usual % 1 ? 1 : 0)} ${c.unit}</button>
    </div>`;
}

let shownSport = '';

/** Baut die Karte neu auf, wenn die Sportart wechselt; sonst ändern sich nur Werte, damit kein Regler unter dem Finger verschwindet. */
function buildForm() {
  const sport = currentSport();
  const sameKind = Object.entries(SPORTS).filter(([, s]) => s.category === sport.category);
  body().innerHTML = `
    <fieldset class="tour-field"><legend>Sportart</legend>
      <div class="tour-segments">${Object.entries(CATEGORIES).map(([id, label]) => `<button type="button" data-category="${id}" ${press(id === sport.category)}>${label}</button>`).join('')}</div>
      ${sameKind.length > 1 ? `<div class="tour-chips">${sameKind.map(([id, s]) => `<button type="button" class="tour-chip" data-sport="${id}" ${press(id === state.sports.sportType)}>${s.icon} ${s.name}</button>`).join('')}</div>` : ''}
    </fieldset>
    <fieldset class="tour-field"><legend>Start</legend>
      <div class="tour-start-row">
        <label class="tour-input"><span>Tag</span><input type="date" id="sports-date-input"></label>
        <label class="tour-input"><span>Uhrzeit</span><input type="time" id="sports-time-input"></label>
      </div>
      <div class="tour-chips" id="sports-date-presets"></div>
      <div class="tour-chips"><button type="button" class="tour-chip" data-now>Jetzt</button>${['06:00', '08:00', '10:00', '13:00'].map((t) => `<button type="button" class="tour-chip" data-clock="${t}">${t}</button>`).join('')}</div>
      <button type="button" class="tour-suggestion" id="sports-opt-start-btn" hidden></button>
    </fieldset>
    <fieldset class="tour-field"><legend>Pause am höchsten Punkt</legend>
      <div class="tour-chips">${[0, 15, 30, 45, 60].map((min) => `<button type="button" class="tour-chip" data-pause="${min}">${min ? `${min} min` : 'keine'}</button>`).join('')}</div>
    </fieldset>
    <fieldset class="tour-field"><legend>Tempo</legend>
      ${Object.keys(sport.pace).map(paceHtml).join('')}
      <p class="tour-note">${PACE_NOTES[sport.category]}</p>
    </fieldset>
    <p class="tour-result" id="tour-setup-result" aria-live="polite"></p>`;
  shownSport = state.sports.sportType;
}

export function renderSettings() {
  if (!body()) return;
  if (shownSport !== state.sports.sportType) buildForm();
  const { tour, startDate, startClock, pauseMinutes } = state.sports;
  const pace = currentPace();
  const today = todayKey();

  const summary = byId('tour-setup-summary');
  if (summary) summary.textContent = `${currentSport().name} · ${dayName(startDate)}, ${startClock} Uhr`;

  const dateInput = /** @type {HTMLInputElement} */ (byId('sports-date-input'));
  const last = tour?.days[tour.days.length - 1]?.dateKey;
  dateInput.min = today;
  dateInput.max = last || '';
  if (dateInput.value !== startDate) dateInput.value = startDate;
  const timeInput = /** @type {HTMLInputElement} */ (byId('sports-time-input'));
  if (timeInput.value !== startClock) timeInput.value = startClock;
  const dates = byId('sports-date-presets');
  if (dates.dataset.today !== today) {
    dates.dataset.today = today;
    dates.innerHTML = [0, 1, 2].map((n) => addCalendarDays(today, n)).map((key) => `<button type="button" class="tour-chip" data-date="${key}">${dayName(key)}</button>`).join('');
  }
  markChosen('date', startDate);
  markChosen('clock', startClock);
  markChosen('pause', String(pauseMinutes));

  body().querySelectorAll('[data-pace]').forEach((/** @type {HTMLElement} */ row) => {
    const control = CONTROLS[row.dataset.pace];
    const value = pace[row.dataset.pace];
    const text = `${formatNumber(value, decimals(control))} ${control.unit}`;
    const input = row.querySelector('input');
    if (Number(input.value) !== value) input.value = String(value);
    input.setAttribute('aria-valuetext', text);
    row.querySelector('[data-value]').textContent = text;
    /** @type {HTMLElement} */ (row.querySelector('[data-usual]')).hidden = value === paceFor(state.sports.sportType)[row.dataset.pace];
  });

  const suggestion = byId('sports-opt-start-btn');
  suggestion.hidden = !tour?.suggestion;
  if (tour?.suggestion) {
    suggestion.dataset.clock = tour.suggestion.clock;
    suggestion.innerHTML = `<strong>Start um ${escapeHtml(tour.suggestion.clock)} Uhr</strong> ${escapeHtml(tour.suggestion.reason)}`;
  }
  if (tour) {
    const km = state.sports.track.totalDistanceKm;
    byId('tour-setup-result').textContent = `Unterwegs ${duration(tour.movingHours)}, im Schnitt ${formatNumber(km / tour.movingHours, 1)} km/h. Ankunft um ${clock(tour.endMs)} Uhr.`;
  }
}

/** Zuletzt gewählte Sportart je Gruppe, damit der Wechsel zurück nicht wieder bei der ersten beginnt. */
const lastSport = {};

export function setupSettings() {
  const card = body();
  if (!card) return;
  renderSettings();
  card.addEventListener('click', (e) => {
    const button = /** @type {HTMLElement} */ (e.target).closest('button');
    if (!button) return;
    const { category, sport, date, clock: time, pause, step } = button.dataset;
    const { sportType } = state.sports;
    if (category && category !== currentSport().category) {
      lastSport[currentSport().category] = sportType;
      updateTour({ sportType: lastSport[category] || Object.keys(SPORTS).find((id) => SPORTS[id].category === category) });
      renderSettings();
      /** @type {HTMLElement | null} */ (card.querySelector(`[data-category="${category}"]`))?.focus();
    } else if (sport && sport !== sportType) {
      updateTour({ sportType: sport });
      renderSettings();
      /** @type {HTMLElement | null} */ (card.querySelector(`[data-sport="${sport}"]`))?.focus();
    } else if (date) updateTour({ startDate: date });
    else if (time) updateTour({ startClock: time });
    else if ('now' in button.dataset) updateTour({ startDate: dateKeyOf(Date.now()), startClock: clock(Date.now()) });
    else if (pause) updateTour({ pauseMinutes: Number(pause) });
    else if (step || 'usual' in button.dataset) {
      const key = /** @type {HTMLElement} */ (button.closest('[data-pace]')).dataset.pace;
      const control = CONTROLS[key];
      const value = step ? Math.round((currentPace()[key] + Number(step) * control.step) * 10) / 10 : paceFor(sportType)[key];
      setPace({ [key]: Math.max(control.min, Math.min(control.max, value)) });
    }
  });
  card.addEventListener('input', (e) => {
    const input = /** @type {HTMLInputElement} */ (e.target);
    if (input.type === 'range') setPace({ [/** @type {HTMLElement} */ (input.closest('[data-pace]')).dataset.pace]: Number(input.value) });
  });
  card.addEventListener('change', (e) => {
    const input = /** @type {HTMLInputElement} */ (e.target);
    if (input.id === 'sports-date-input') updateTour({ startDate: input.value >= todayKey() ? input.value : todayKey() });
    if (input.id === 'sports-time-input' && input.value) updateTour({ startClock: input.value });
  });
}
