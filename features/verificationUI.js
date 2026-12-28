/**
 * BEST WEATHER — Karte „Vorhersage und Messung“
 *
 * Zeigt den gemessenen Wert der nächsten vergleichbaren Station neben der Vorhersage, dazu die
 * letzten Stunden mit beiden Werten. Fehlt eine Station, steht genau das da.
 */

import { state } from '../core/state.js';
import { escapeHtml, formatTemp, formatTempDelta, softHyphens } from '../core/domUtils.js';
import { WMO_CODES } from '../core/constants.js';
import { placeOffsetSec } from '../core/forecastIndex.js';
import { MEASUREMENT_LIMITS, isMeasurementFresh } from '../core/measurements.js';
import { toLocationClockHM } from '../core/timeUtils.js';
import {
  OBSERVATIONS, clearObservation, compareWithMeasurement, getObservation, getVerificationHistory, saveObservation
} from '../core/verification.js';

/** Uhrzeit am gewählten Ort */
const clock = (ms) => toLocationClockHM(ms, placeOffsetSec());
/** Eigenes Element, damit die Einheit in engen Spalten unter die Zahl rutschen kann */
const withUnit = (number, unit) => `${number} <span>${unit}</span>`;
const formatValue = (row, value) => (row.id === 'temperature'
  ? formatTemp(value, { decimals: 1, unit: state.unit })
  : withUnit(Math.round(value), row.unit));
const formatDiff = (row, value) => (row.id === 'temperature'
  ? formatTempDelta(value, { decimals: 1, unit: state.unit, signed: true })
  : withUnit(`${value > 0 ? '+' : ''}${Math.round(value)}`, row.unit));

/** Kurzer Satz zur Messung für Kopfbereich und Karte; null, wenn es keine frische gibt. */
export function describeMeasurement(measurement, { withValue = true } = {}) {
  if (!isMeasurementFresh(measurement)) return null;
  const parts = [`${measurement.stationName} (${measurement.stationElevation.toLocaleString('de-DE')} m)`];
  if (measurement.distanceKm >= 1) parts.push(`${measurement.distanceKm.toLocaleString('de-DE')} km entfernt`);
  parts.push(`${clock(measurement.timeMs)} Uhr`);
  const value = measurement.temperature !== null
    ? formatTemp(measurement.temperature, { decimals: 1, unit: state.unit })
    : `Wind ${Math.round(measurement.windKmh)} km/h`;
  return { place: parts.join(' · '), value: withValue ? value : null };
}

function renderComparison(measurement) {
  const rows = compareWithMeasurement(state.weatherData, measurement);
  if (!rows.length) return '';
  const local = state.weatherData?._local;
  const degrees = (value) => formatTempDelta(value, { decimals: 1, unit: state.unit });
  const skill = local?.skill ? ` Für den nächsten Tag lag der Dienst an dieser Station zuletzt im Mittel ${degrees(local.skill.service)} daneben, mit Anpassung ${degrees(local.skill.app)}.` : '';
  const note = local
    ? `Aus diesem Unterschied und den Messungen der letzten zwei Wochen lernt die App. Jetzt zeigt sie ${formatTemp(state.weatherData.current.temperature_2m, { decimals: 1, unit: state.unit })}.${skill} Regen, Wind und Warnungen bleiben unverändert.`
    : 'Der Unterschied verändert die Vorhersage nicht. Eine Station misst an einem Punkt, das Modell rechnet für eine Fläche.';
  return `
    <div class="vfy-table-box"><table class="vfy-table">
      <thead><tr><th scope="col"><span class="visually-hidden">Größe</span></th><th scope="col">Ge&shy;messen</th><th scope="col">${local ? 'Wetter&shy;dienst' : 'Vorher&shy;sage'}</th><th scope="col">Unter&shy;schied</th></tr></thead>
      <tbody>${rows.map((row) => `
        <tr><th scope="row">${softHyphens(row.label)}</th><td>${formatValue(row, row.measured)}</td><td>${formatValue(row, row.forecast)}</td><td>${formatDiff(row, row.diff)}</td></tr>`).join('')}
      </tbody>
    </table></div>
    <p class="vfy-note">${escapeHtml(note)}</p>`;
}

function renderHistory(place) {
  const { pairs, meanError } = getVerificationHistory(place);
  if (!pairs.length) return '';
  const summary = meanError === null
    ? 'Für einen Mittelwert braucht die App mindestens drei Stunden mit beiden Werten.'
    : `Mittlere Abweichung: ${formatTempDelta(meanError, { decimals: 1, unit: state.unit })} aus ${pairs.length} Stunden.`;
  return `
    <h3 class="vfy-subtitle">Letzte 24 Stunden</h3>
    <div class="vfy-table-box"><table class="vfy-table">
      <thead><tr><th scope="col">Uhrzeit</th><th scope="col">Ge&shy;messen</th><th scope="col">Vorher&shy;gesagt</th><th scope="col">Unter&shy;schied</th></tr></thead>
      <tbody>${pairs.slice(0, 8).map((p) => `
        <tr><th scope="row">${clock(p.ms)}</th><td>${formatTemp(p.measured, { decimals: 1, unit: state.unit })}</td><td>${formatTemp(p.forecast, { decimals: 1, unit: state.unit })} <small>(${p.leadHours} h vorher)</small></td><td>${formatTempDelta(p.diff, { decimals: 1, unit: state.unit, signed: true })}</td></tr>`).join('')}
      </tbody>
    </table></div>
    <p class="vfy-note">${summary}</p>`;
}

function renderObservation(place) {
  const observation = getObservation(place);
  const buttons = Object.entries(OBSERVATIONS).map(([key, { label, icon }]) => {
    const selected = observation?.condition === key;
    return `<button type="button" class="vcb-btn${selected ? ' is-selected' : ''}" data-condition="${key}" aria-pressed="${selected}"><span class="vcb-icon" aria-hidden="true">${icon}</span><span class="vcb-label">${label}</span></button>`;
  }).join('');
  let result = '';
  if (observation) {
    const forecast = WMO_CODES[observation.code]?.label;
    const verdict = observation.matches === null || !forecast ? 'Dazu lag keine Vorhersage vor.'
      : (observation.matches ? `Das passt zur Vorhersage: ${escapeHtml(forecast)}.` : `Die Vorhersage sagte dagegen: ${escapeHtml(forecast)}.`);
    result = `<p class="vfy-note" role="status">Deine Meldung um ${clock(observation.ms)} Uhr: ${OBSERVATIONS[observation.condition].label}. ${verdict}
      <button type="button" class="vfy-link-btn" id="vfy-observation-reset">Meldung löschen</button></p>`;
  }
  return `
    <h3 class="vfy-subtitle">Wie ist das Wetter bei dir?</h3>
    <div class="vcb-buttons-row">${buttons}</div>
    ${result || '<p class="vfy-note">Deine Meldung bleibt auf diesem Gerät. Sie zeigt dir, ob die Vorhersage stimmt, und ändert sie nicht.</p>'}`;
}

export function renderVerificationDashboard() {
  const container = document.getElementById('verification-dashboard-section');
  const place = state.currentLocation;
  if (!container || !place || !state.weatherData) return;

  const measurement = isMeasurementFresh(state.measurement) ? state.measurement : null;
  const info = measurement && describeMeasurement(measurement);
  const limits = MEASUREMENT_LIMITS;

  container.innerHTML = `
    <h2 class="card-title"><span class="card-icon" aria-hidden="true">🌡️</span><span>Vorhersage und Messung</span></h2>
    ${info
    ? `<p class="vfy-station">${escapeHtml(info.place)} · <a href="${escapeHtml(measurement.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(measurement.network)}\u00a0↗</a></p>${renderComparison(measurement)}`
    : `<p class="vfy-note">Im Umkreis von ${limits.maxDistanceKm} km misst gerade keine frei zugängliche amtliche Station auf ähnlicher Höhe (höchstens ${limits.maxHeightDiffM} m Unterschied). Die App zeigt hier deshalb nur die Vorhersage.</p>`}
    ${renderHistory(place)}
    ${renderObservation(place)}`;
}

export function setupVerificationUI() {
  const container = document.getElementById('verification-dashboard-section');
  if (!container || container.dataset.bound) return;
  container.dataset.bound = '1';
  container.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const place = state.currentLocation;
    const button = /** @type {HTMLElement | null} */ (target.closest('.vcb-btn'));
    if (button) saveObservation(place, button.dataset.condition, state.weatherData?.current?.weather_code);
    else if (target.closest('#vfy-observation-reset')) clearObservation(place);
    else return;
    renderVerificationDashboard();
  });
}
