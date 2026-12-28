/** BEST WEATHER — Bergansicht: Höhenstufen vom Gipfel abwärts, Stunde für Stunde */

import { describeConditions, describeNow, hourAt } from '../../core/conditions.js';
import { escapeHtml, formatTemp } from '../../core/domUtils.js';
import { forecastClock, parseLocalDateKey } from '../../core/forecastIndex.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { stormInHour } from '../../core/nowcastEngine.js';
import { describePhase } from '../../core/physics/precipAndComfort.js';
import { radarRateAt } from '../../core/rainRadar.js';
import { state } from '../../core/state.js';
import { shortWeekday } from '../../core/timeUtils.js';
import { CHART_COLORS, renderChart } from '../charts.js';

const byId = (id) => document.getElementById(id);
const CHARTS = { limits: 'Schnee- und Nullgradgrenze', wind: 'Wind am Gipfel' };
/** Gewählte Stunde als Zeit der Vorhersage; leer für „Jetzt“ */
let selectedTime = '';
let activeChart = 'limits';

const profiles = () => state.microData?.altitudeProfile || [];
const selectedProfile = () => profiles().find((p) => p.time === selectedTime) || profiles()[0];
const temp = (v, options = {}) => (finite(v) ? formatTemp(v, { unit: state.unit, ...options }) : '–');
const metres = (v) => `${formatNumber(Math.round(v))} m`;

/** „Jetzt“, „14 Uhr“, nach Mitternacht mit Wochentag */
function hourName(profile, { isLong = false } = {}) {
  if (profile.offset === 0) return isLong ? 'jetzt' : 'Jetzt';
  const hour = Number(forecastClock(profile.time).slice(0, 2));
  if (!isLong && hour !== 0) return `${hour} Uhr`;
  const isToday = profile.time.slice(0, 10) === profiles()[0].time.slice(0, 10);
  const day = isLong ? parseLocalDateKey(profile.time).toLocaleDateString('de-DE', { weekday: 'long' }) : shortWeekday(profile.time);
  return isToday ? `${hour} Uhr` : `${day}${isLong ? ',' : ''} ${hour} Uhr`;
}

function hourIcon({ rawIndex: i, offset }) {
  const { hourly } = state.weatherData;
  const storm = stormInHour(hourly, i);
  if (storm.level) return { icon: storm.icon, label: storm.label };
  return offset === 0 ? describeNow(state.weatherData, radarRateAt(state.rainRadar, Date.now())) : describeConditions(hourAt(hourly, i));
}

function renderHours() {
  const list = byId('altitude-hours');
  const selected = selectedProfile();
  list.innerHTML = profiles().map((p) => {
    const { icon, label } = hourIcon(p);
    return `<button type="button" class="hour-pill" data-time="${escapeHtml(p.time)}" aria-pressed="${p === selected}">
      <span>${escapeHtml(hourName(p))}</span><span role="img" aria-label="${escapeHtml(label)}">${icon}</span><strong>${temp(p.levels[0].temp, { withUnit: false })}</strong></button>`;
  }).join('');
}

function windText({ wind, gusts, windDirText }) {
  if (!finite(wind)) return '–';
  return `<span class="value-unit">${formatNumber(wind)} <span>km/h</span></span>${windDirText ? ` ${windDirText}` : ''}${finite(gusts) ? `<small>Böen ${formatNumber(gusts)}</small>` : ''}`;
}

function levelRow(level, place) {
  const phase = level.phase === 'dry' ? '–' : `${describePhase(level.phase).icon} ${escapeHtml(describePhase(level.phase).label)}`;
  return `<tr${level.isPlace ? ' class="is-place"' : ''}>
    <th scope="row">${metres(level.z)}${level.isPlace ? `<small>${escapeHtml(place.name)}</small>` : ''}</th>
    <td><strong>${temp(level.temp)}</strong>${finite(level.feltTemp) ? `<small>gefühlt ${temp(level.feltTemp)}</small>` : ''}</td>
    <td>${windText(level)}</td>
    <td>${phase}</td></tr>`;
}

/** Stufen von oben nach unten; Schneefall- und Nullgradgrenze stehen als Linie an ihrer Höhe. */
function renderLevels() {
  const slot = byId('altitude-levels');
  const profile = selectedProfile();
  const lines = [
    finite(profile.freezingLevel) && { z: profile.freezingLevel, name: 'Nullgradgrenze' },
    finite(profile.snowLevel) && { z: profile.snowLevel, name: 'Schneefallgrenze' }
  ].filter(Boolean).map((line) => ({ z: line.z, html: `<tr class="altitude-line"><td colspan="4">${line.name} ${metres(Math.round(line.z / 10) * 10)}</td></tr>` }));
  const rows = [...profile.levels.map((level) => ({ z: level.z, html: levelRow(level, state.currentLocation) })), ...lines].sort((a, b) => b.z - a.z);
  const amount = finite(profile.precip) && profile.precip > 0 ? ` (${formatNumber(profile.precip, 1)} mm)` : '';
  slot.innerHTML = `<table class="altitude-table">
    <caption class="visually-hidden">Wetter nach Höhe, ${escapeHtml(hourName(profile, { isLong: true }))}</caption>
    <thead><tr><th scope="col">Höhe</th><th scope="col">Tempe&shy;ratur</th><th scope="col">Wind</th><th scope="col">Nieder&shy;schlag${amount}</th></tr></thead>
    <tbody>${rows.map((r) => r.html).join('')}</tbody></table>`;
  const label = byId('altitude-time');
  if (label) label.textContent = hourName(profile, { isLong: true });
}

function renderCourse() {
  const list = profiles();
  const points = list.map((p) => {
    const hour = Number(forecastClock(p.time).slice(0, 2));
    return { name: hourName(p, { isLong: true }), tick: hour % 6 === 0 ? String(hour) : '' };
  });
  const place = state.currentLocation;
  const limits = [
    { name: 'Nullgradgrenze', color: CHART_COLORS.orange, values: list.map((p) => p.freezingLevel) },
    { name: 'Schneefallgrenze', color: CHART_COLORS.blue, values: list.map((p) => p.snowLevel) }
  ].filter((s) => s.values.some(finite));
  const known = limits.flatMap((s) => s.values).filter(finite);
  const isInRange = finite(place.elevation) && known.length > 0 && place.elevation >= Math.min(...known) - 800 && place.elevation <= Math.max(...known) + 800;
  renderChart(byId('altitude-chart'), activeChart === 'limits'
    ? { kind: 'lines', label: 'Nullgradgrenze und Schneefallgrenze der nächsten 24 Stunden', unit: 'm', points, minSpan: 600, series: limits, reference: isInRange ? { value: place.elevation, label: place.name } : null }
    : {
      kind: 'lines', label: 'Wind und Böen am Gipfel in den nächsten 24 Stunden', unit: 'km/h', points, minSpan: 20,
      series: [{ name: 'Wind', color: CHART_COLORS.blue, values: list.map((p) => p.levels[0].wind) }, { name: 'Böen', color: CHART_COLORS.orange, values: list.map((p) => p.levels[0].gusts) }]
    });
  document.querySelectorAll('#altitude-chart-tabs .met-btn').forEach((/** @type {HTMLElement} */ button) => {
    const isActive = button.dataset.chart === activeChart;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
}

export function renderAltitudeCard() {
  const card = byId('altitude-card');
  if (!card) return;
  card.hidden = !profiles().length;
  if (card.hidden) return;
  renderHours();
  renderLevels();
  renderCourse();
}

export function setupAltitudeCard() {
  byId('altitude-hours')?.addEventListener('click', (e) => {
    const pill = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.hour-pill'));
    if (!pill) return;
    selectedTime = pill.dataset.time === profiles()[0].time ? '' : pill.dataset.time;
    byId('altitude-hours').querySelectorAll('.hour-pill').forEach((b) => b.setAttribute('aria-pressed', String(b === pill)));
    renderLevels();
  });
  const tabs = byId('altitude-chart-tabs');
  if (!tabs) return;
  tabs.innerHTML = Object.entries(CHARTS).map(([id, name]) => `<button type="button" class="met-btn" data-chart="${id}">${name}</button>`).join('');
  tabs.addEventListener('click', (e) => {
    const button = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-chart]'));
    if (!button) return;
    activeChart = button.dataset.chart;
    renderCourse();
  });
}
