/** BEST WEATHER — Tour: Name, Eckdaten und Teilen */

import { describeDirection, finite, formatNumber } from '../../core/metrics.js';
import { shareText } from '../../core/share.js';
import { state } from '../../core/state.js';
import { dateKeyOf, dayName, clock, duration, kilometres, metres, temp } from './format.js';

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el) el.textContent = text;
};

const LOAD_TEXT = {
  loading: 'Das Wetter für die Strecke wird geladen …',
  failed: 'Keine Wetterdaten verfügbar. Strecke und Zeiten stimmen, eine Wetterplanung ist gerade nicht möglich.'
};

/** Stand der Vorhersage, nur wenn er für die Planung wichtig ist. */
function describeSource() {
  const { tour, loadState } = state.sports;
  if (!tour.hasWeather) return LOAD_TEXT[loadState] || '';
  if (!tour.isCovered) return 'Die Vorhersage reicht nicht bis zu diesem Zeitpunkt. Wähle einen früheren Tag.';
  if (tour.isStale) return `Der Wetterdienst ist nicht erreichbar. Vorhersage von ${dayName(dateKeyOf(tour.fetchedAt))}, ${clock(tour.fetchedAt)} Uhr.`;
  return '';
}

export function renderHero() {
  const { track, tour, sampleId } = state.sports;
  setText('sports-hero-icon', tour.sport.icon);
  setText('sports-active-tour-title', track.name);
  setText('sports-active-tour-sub', [sampleId ? `Beispieltour, ${track.region}` : 'Eigene Datei', tour.sport.name,
    track.hasHeights ? `höchster Punkt ${metres(track.maxElevationM)}` : 'Datei ohne Höhenangaben'].join(' · '));
  setText('sm-val-dist', kilometres(track.totalDistanceKm));
  setText('sm-val-ascent', track.hasHeights ? `↑ ${metres(track.totalAscentM)}  ↓ ${metres(track.totalDescentM)}` : '–');
  setText('sm-val-dur', duration(tour.movingHours + tour.breakMinutes / 60));
  const isNextDay = dateKeyOf(tour.endMs) !== dateKeyOf(tour.startMs);
  setText('sm-val-finish', `${clock(tour.endMs)} Uhr${isNextDay ? ` (${dayName(dateKeyOf(tour.endMs))})` : ''}`);

  const { sunriseMs, sunsetMs } = tour.daylight;
  setText('tour-extras', [
    tour.breakMinutes ? `davon ${tour.breakMinutes} min Pause` : '',
    finite(sunriseMs) && finite(sunsetMs) ? `Sonne ${clock(sunriseMs)} bis ${clock(sunsetMs)} Uhr` : '',
    finite(tour.uvPeak) ? `UV-Index bis ${formatNumber(Math.round(tour.uvPeak))}` : ''
  ].filter(Boolean).join(' · '));
  const note = byId('tour-source-note');
  if (note) {
    note.textContent = describeSource();
    note.hidden = !note.textContent;
  }
  document.querySelectorAll('.tour-sample-btn').forEach((button) => {
    button.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (button).dataset.tour === sampleId));
  });
}

export function showTourError() {
  const box = byId('tour-error');
  if (!box) return;
  box.textContent = state.sports.error;
  box.hidden = !state.sports.error;
}

/** Kurzfassung der Tour als Text, etwa für die Begleitung oder Angehörige. */
export function describeTour({ track, tour, avalanche }) {
  const summary = tour.summary;
  const lines = [
    `Tour: ${track.name} (${tour.sport.name})`,
    `${dayName(dateKeyOf(tour.startMs))}, Start ${clock(tour.startMs)} Uhr, Ankunft etwa ${clock(tour.endMs)} Uhr (${duration(tour.movingHours + tour.breakMinutes / 60)}${tour.breakMinutes ? `, davon ${tour.breakMinutes} min Pause` : ''})`,
    `${kilometres(track.totalDistanceKm)}${track.hasHeights ? `, ${metres(track.totalAscentM)} Aufstieg, ${metres(track.totalDescentM)} Abstieg, höchster Punkt ${metres(track.maxElevationM)}` : ''}`
  ];
  if (tour.isCovered) {
    lines.push(`Wetter: ${summary.label}, ${temp(summary.temp.min)} bis ${temp(summary.temp.max)}, Böen bis ${formatNumber(Math.round(summary.gusts))} km/h, Niederschlag ${formatNumber(summary.rainMm, 1)} mm`);
    for (const h of tour.hazards) lines.push(`Achtung, ${h.title}: ${h.detail}`);
  } else {
    lines.push('Wetter: keine Vorhersage für diesen Zeitraum');
  }
  if (avalanche && tour.sport.category === 'skitour') {
    lines.push(avalanche.isOfficialBulletin
      ? `Amtliche Lawinengefahr: Stufe ${avalanche.dangerTitle}${avalanche.criticalText ? ` ${avalanche.criticalText}` : ''} (${avalanche.agency})`
      : `Lawinen: kein amtlicher Bericht für diesen Tag, bitte beim Lawinenwarndienst nachsehen (${avalanche.serviceLink.url})`);
  }
  if (tour.sport.category !== 'bike' && finite(summary.gusts)) {
    const direction = describeDirection(tour.stops.find((s) => s.kind === 'top')?.weather?.windDir);
    if (direction) lines.push(`Wind am höchsten Punkt aus ${direction.name}`);
  }
  if (tour.hasWeather) lines.push(`Vorhersage: ${tour.providers.join(', ')}, Stand ${dayName(dateKeyOf(tour.fetchedAt))}, ${clock(tour.fetchedAt)} Uhr`);
  return lines.join('\n');
}

export function setupShareButton() {
  const button = byId('sports-briefing-btn');
  button?.addEventListener('click', async () => {
    const { track, tour } = state.sports;
    if (!tour) return;
    const result = await shareText({ title: track.name, text: describeTour(state.sports) });
    const label = button.querySelector('[data-label]');
    if (!label || !['copied', 'failed'].includes(result)) return;
    label.textContent = result === 'copied' ? 'Kopiert' : 'Nicht möglich';
    setTimeout(() => { label.textContent = 'Tour teilen'; }, 2500);
  });
}
