/**
 * BEST WEATHER — Detailfenster der Kacheln
 * Jedes Fenster zeigt die Werte für jetzt, den Verlauf der nächsten 24 Stunden und was sie bedeuten.
 */

import { state } from '../core/state.js';
import { snowLineWhenWet } from '../core/alpinePhysics.js';
import { formatRate } from '../core/conditions.js';
import { escapeHtml, formatTemp, formatTempDelta, getTempUnitSymbol } from '../core/domUtils.js';
import { convertTemp, forecastClock, getClosestHourlyIndex, getTodayDailyIndex, placeOffsetSec } from '../core/forecastIndex.js';
import { sumPast24h } from '../core/forecast.js';
import {
  describeBeaufort, describeDirection, describeHumidity, describeMoon, describePressureTrend, describeSun, describeUv, finite, formatDuration,
  formatHeight, formatNumber, formatPressure, getCivilTwilight, placeWithHeight, sumNextHours
} from '../core/metrics.js';
import { ModalManager } from '../core/modalManager.js';
import { peakOfToday } from './bentoTiles.js';
import { CHART_COLORS, renderChart } from './charts.js';

const HOURS = 24;
const byId = (id) => document.getElementById(id);

// --- Bausteine ------------------------------------------------------------------------------------

const card = (title, content) => `<section class="modal-section"><h3 class="modal-section-title">${escapeHtml(title)}</h3>${content}</section>`;
const text = (value) => (value ? `<p>${escapeHtml(value)}</p>` : '');
/** Kleine Karten mit Namen und Wert; leere Werte fallen weg. */
const facts = (list) => `<dl class="fact-grid">${list.filter(([, value]) => value).map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>`;
/** Die wichtigsten Werte des Fensters: große Zahl, kleine Einheit. */
const headline = (list) => `<dl class="fact-grid is-large">${list.map(([label, value, unit]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}${unit && value !== '–' ? ` <small>${escapeHtml(unit)}</small>` : ''}</dd></div>`).join('')}</dl>`;
const chartSlot = (id) => `<div data-chart="${id}"></div>`;

/** Achse der nächsten 24 Stunden; `isSum` für Mengen, die eine ganze Stunde beschreiben. */
function nextHours(hourly, from, { isSum = false, count = HOURS } = {}) {
  const first = isSum ? from + 1 : from;
  const indices = Array.from({ length: count }, (_, i) => first + i).filter((i) => i < hourly.time.length);
  const points = indices.map((i) => {
    const end = Number(forecastClock(hourly.time[i]).slice(0, 2));
    const begin = isSum ? (end + 23) % 24 : end;
    return { name: isSum ? `${begin} bis ${end || 24} Uhr` : `${end} Uhr`, tick: begin % 6 === 0 ? `${begin}` : '' };
  });
  // Böen stempelt der Dienst mit dem Ende der Stunde: `shift` 1 holt den Wert der Stunde, die gerade beginnt
  return { points, pick: (key, shift = 0) => indices.map((i) => (finite(hourly[key]?.[i + shift]) ? hourly[key][i + shift] : null)) };
}

// --- Wind -------------------------------------------------------------------------------------------

function windSheet({ cur, hourly, now, place }) {
  const direction = describeDirection(cur.wind_direction_10m);
  const force = describeBeaufort(cur.wind_speed_10m);
  const axis = nextHours(hourly, now);
  const gusts = axis.pick('wind_gusts_10m', 1);
  const peak = gusts.reduce((best, v, i) => (finite(v) && (best < 0 || v > gusts[best]) ? i : best), -1);
  const freeAir = place.isMountain ? state.microData?.conditions?.freeAirWindKmH : null;
  return {
    title: '💨 Wind und Böen',
    subtitle: 'Mittlerer Wind und Böen in 10 m Höhe über dem Boden',
    html: `
      <div class="sheet-hero">
        <div class="compass-dial is-large" aria-hidden="true">
          <span class="compass-n">N</span><span class="compass-e">O</span><span class="compass-s">S</span><span class="compass-w">W</span>
          ${direction ? `<div class="compass-arrow" style="transform:rotate(${direction.deg}deg)"></div>` : ''}
        </div>
        <div>
          <div class="sheet-value">${formatNumber(cur.wind_speed_10m)} <small>km/h</small></div>
          <p>${direction ? `aus ${escapeHtml(direction.name)}` : 'Richtung unbekannt'}, Böen ${formatNumber(cur.wind_gusts_10m)} km/h</p>
        </div>
      </div>
      ${force ? card(`Windstärke ${force.force}: ${force.label}`, text(force.effect)) : ''}
      ${card('Nächste 24 Stunden', `${peak >= 0 ? text(`Stärkste Böen: ${Math.round(gusts[peak])} km/h ab ${axis.points[peak].name}.`) : ''}${chartSlot('wind')}`)}
      ${place.isMountain ? card('Am Berg', `${finite(freeAir) ? text(`In freier Luft auf Gipfelhöhe rechnet das Modell mit ${Math.round(freeAir)} km/h.`) : ''}${text('Auf Graten und in Sätteln ist es oft deutlich windiger als hier angegeben, im Lee ruhiger, aber böig.')}`) : ''}`,
    charts: {
      wind: {
        kind: 'lines', label: 'Wind und Böen der nächsten 24 Stunden', unit: 'km/h', points: axis.points, minSpan: 20,
        series: [{ name: 'Wind', color: CHART_COLORS.blue, values: axis.pick('wind_speed_10m') }, { name: 'Böen', color: CHART_COLORS.orange, values: gusts }]
      }
    }
  };
}

// --- Sonne ------------------------------------------------------------------------------------------

function sunSheet({ daily, place }) {
  const offset = placeOffsetSec();
  const today = getTodayDailyIndex(daily).idx;
  const sun = describeSun(daily, today, offset);
  const tomorrow = describeSun(daily, today + 1, offset);
  const dateKey = String(daily.time[today]).slice(0, 10);
  const twilight = getCivilTwilight(dateKey, place.lat, place.lon, offset);
  const moon = describeMoon(Date.now());
  const sunshine = daily.sunshine_duration?.[today];
  const change = sun && tomorrow ? Math.round((tomorrow.daylightHours - sun.daylightHours) * 60) : null;
  const progress = sun?.isUp ? sun.progress : 0;
  return {
    title: '🌅 Sonne und Mond',
    subtitle: 'Zeiten für einen freien Horizont; Berge verkürzen den Sonnenschein',
    html: `
      <div class="sheet-sun">
        <svg viewBox="0 8 300 96" fill="none" aria-hidden="true">
          <path class="sun-arc-track" d="M10 100H290M20 100Q150 -60 280 100" stroke-width="3"/>
          <path class="sun-arc-done" d="M20 100Q150 -60 280 100" stroke-width="3.5" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${100 * (1 - progress)}"/>
          ${sun?.isUp ? `<circle class="sun-arc-point" cx="${20 + 260 * progress}" cy="${100 - 320 * progress * (1 - progress)}" r="9"/>` : ''}
        </svg>
        <dl>
          <div><dt>Aufgang</dt><dd>${sun?.sunrise ? `${sun.sunrise} Uhr` : '–'}</dd></div>
          <div><dt>Tageslicht</dt><dd>${formatDuration(sun?.daylightHours)}</dd></div>
          <div><dt>Untergang</dt><dd>${sun?.sunset ? `${sun.sunset} Uhr` : '–'}</dd></div>
        </dl>
      </div>
      ${card('Heute', facts([
        ['Hell genug ohne Licht', twilight.dawn === '–' ? '' : `${twilight.dawn} bis ${twilight.dusk} Uhr`],
        ['Sonnenschein laut Vorhersage', finite(sunshine) ? (sunshine < 180 ? 'keiner' : `${formatNumber(sunshine / 3600, 1)} Stunden`) : ''],
        ['Morgen', change === null ? '' : (change === 0 ? 'gleich lang hell' : `${Math.abs(change)} min ${change > 0 ? 'länger' : 'kürzer'} hell`)]
      ]) + text('Hell genug heißt: bürgerliche Dämmerung, die Sonne steht höchstens 6° unter dem Horizont. Danach gehört auf Tour eine Stirnlampe dazu.'))}
      ${card(`${moon.icon} ${moon.name}`, text(`${moon.illumination} % des Mondes sind beleuchtet.`))}`
  };
}

// --- UV -----------------------------------------------------------------------------------------------

function uvSheet({ cur, daily, hourly, now, place }) {
  const uv = describeUv(cur.uv_index);
  const today = getTodayDailyIndex(daily).idx;
  const highest = describeUv(daily.uv_index_max?.[today]);
  const peak = peakOfToday(hourly, 'uv_index', now);
  const isDaylight = nextHours(hourly, now);
  const strongest = describeUv(Math.max(uv?.uv ?? 0, peak ? peak.value : 0));
  return {
    title: '☀️ UV-Index',
    subtitle: 'Stärke der sonnenbrandwirksamen Strahlung bei der vorhergesagten Bewölkung',
    html: `
      <div class="sheet-hero">
        <div class="uv-circle" style="--c:${uv?.color || 'var(--line-strong)'}"><strong>${uv ? uv.uv : '–'}</strong><span>jetzt</span></div>
        <div>
          <h3 class="modal-section-title">${escapeHtml(uv?.label || 'Keine Angabe')}</h3>
          <p>${escapeHtml(highest ? `Tageshöchstwert ${highest.uv} (${highest.label.toLowerCase()})${peak && Math.round(peak.value) > 0 ? `, von jetzt an höchstens ${Math.round(peak.value)} um ${Number(peak.clock.slice(0, 2))} Uhr` : ''}.` : '')}</p>
        </div>
      </div>
      ${card('Schutz für den Rest des Tages', text(strongest?.advice.long) + (place.isMountain ? text('Über Schnee und in der Höhe ist die Strahlung stärker als im Tal. Auch dünne Wolken halten sie kaum auf.') : text('Wasser, Sand und Schnee verstärken die Strahlung. Dünne Wolken halten sie kaum auf.')))}
      ${card('Nächste 24 Stunden', chartSlot('uv'))}
      <p class="sheet-source">Stufen nach der Weltgesundheitsorganisation, Hinweise nach dem Bundesamt für Strahlenschutz.</p>`,
    charts: {
      uv: { kind: 'bars', label: 'UV-Index der nächsten 24 Stunden', unit: '', digits: 0, points: isDaylight.points, minSpan: 6, series: [{ name: 'UV-Index', color: CHART_COLORS.orange, values: isDaylight.pick('uv_index') }] }
    }
  };
}

// --- Niederschlag --------------------------------------------------------------------------------------

function precipSheet({ weather, cur, hourly, now, place }) {
  const axis = nextHours(hourly, now, { isSum: true });
  const next = sumNextHours(hourly.precipitation, now);
  const snow = sumNextHours(hourly.snowfall, now);
  const past = sumPast24h(weather, 'precipitation');
  const pastSnow = sumPast24h(weather, 'snowfall');
  const chances = axis.pick('precipitation_probability').filter(finite);
  const { freezingLevelMeters } = state.microData?.atmosphere || {};
  const snowLine = snowLineWhenWet(hourly, now, now + HOURS);
  const freezing = nextHours(hourly, now);
  const rounded = (v) => Math.round(v / 50) * 50;
  const meters = (v) => (finite(v) ? formatHeight(rounded(v)) : '');
  const heightRange = ({ min, max }) => (rounded(min) === rounded(max) ? meters(max) : `${formatNumber(rounded(min))} bis ${meters(max)}`);
  const heights = freezing.pick('freezing_level_height');
  return {
    title: '🌧️ Niederschlag',
    subtitle: 'Regen und geschmolzener Schnee, in Millimetern (1 mm = 1 Liter pro m²)',
    html: `
      ${headline([['nächste 24 Stunden', formatNumber(next, next >= 10 ? 0 : 1), 'mm'], ['letzte 24 Stunden', formatNumber(past, past >= 10 ? 0 : 1), 'mm']])}
      ${card('Nächste 24 Stunden', chartSlot('rain') + facts([
        ['Höchste Regenwahrscheinlichkeit', chances.length ? `${Math.round(Math.max(...chances))} %` : ''],
        ['Jetzt', finite(cur.precip_rate) ? (cur.precip_rate > 0 ? formatRate(cur.precip_rate) : 'trocken') : ''],
        ['Neuschnee', snow >= 0.5 ? `${formatNumber(snow)} cm` : ''],
        ['Neuschnee der letzten 24 h', pastSnow >= 0.5 ? `${formatNumber(pastSnow)} cm laut Modell` : ''],
        ['Schnee ab', snowLine ? heightRange(snowLine) : ''],
        ['Nullgradgrenze', meters(freezingLevelMeters)]
      ]))}
      ${heights.some(finite) && (place.isMountain || Math.min(...heights.filter(finite)) < 2500) ? card('Nullgradgrenze', text('Höhe, ab der die Luft unter 0 °C kalt ist. Schnee fällt meist noch 200 bis 400 m darunter.') + chartSlot('freezing')) : ''}`,
    charts: {
      rain: { kind: 'bars', label: 'Niederschlag je Stunde in den nächsten 24 Stunden', unit: 'mm', digits: 1, points: axis.points, minSpan: 2, series: [{ name: 'Niederschlag', color: CHART_COLORS.blue, values: axis.pick('precipitation') }] },
      freezing: {
        kind: 'lines', label: 'Nullgradgrenze der nächsten 24 Stunden', unit: 'm', points: freezing.points, minSpan: 500,
        series: [{ name: 'Nullgradgrenze', color: CHART_COLORS.aqua, values: heights }],
        reference: place.isMountain ? { value: place.elevation, label: place.name } : null
      }
    }
  };
}

// --- Feuchte --------------------------------------------------------------------------------------------

function humiditySheet({ cur, hourly, now }) {
  const dewPoint = hourly.dew_point_2m?.[now] ?? null;
  const h = describeHumidity({ temperature: cur.temperature_2m, humidity: cur.relative_humidity_2m, dewPoint });
  const axis = nextHours(hourly, now);
  const inUnit = (values) => values.map((v) => (v === null ? null : Math.round(convertTemp(v) * 10) / 10));
  const [temps, dews] = [axis.pick('temperature_2m'), axis.pick('dew_point_2m')];
  const foggy = temps.findIndex((t, i) => finite(t) && finite(dews[i]) && t - dews[i] <= 1);
  return {
    title: '💧 Feuchte und Taupunkt',
    subtitle: 'Am Taupunkt ist die Luft gesättigt, dann bilden sich Tau, Reif oder Nebel',
    html: `
      ${headline([['relative Feuchte', h.rh === null ? '–' : `${h.rh} %`], ['Taupunkt', h.dewPoint === null ? '–' : formatTemp(h.dewPoint, { unit: state.unit, withUnit: true })]])}
      ${h.text ? card(h.text, text(h.spread > 1 ? `Kühlt die Luft um ${formatTempDelta(h.spread, { unit: state.unit, decimals: 1 })} ab, ist sie gesättigt.` : '')) : ''}
      ${card('Nächste 24 Stunden', text(foggy > 0 ? `Um ${axis.points[foggy].name} kommen sich beide Linien nahe: Dann sind Nebel, Tau oder Reif möglich.` : 'Je näher sich die Linien kommen, desto eher gibt es Nebel, Tau oder Reif.') + chartSlot('dew'))}`,
    charts: {
      dew: {
        kind: 'lines', label: 'Temperatur und Taupunkt der nächsten 24 Stunden', unit: getTempUnitSymbol(state.unit), digits: 1, points: axis.points, minSpan: 6,
        series: [{ name: 'Temperatur', color: CHART_COLORS.orange, values: inUnit(temps) }, { name: 'Taupunkt', color: CHART_COLORS.blue, values: inUnit(dews) }]
      }
    }
  };
}

// --- Luftdruck --------------------------------------------------------------------------------------------

function pressureSheet({ weather, cur, hourly, now, place }) {
  const trend = describePressureTrend(weather);
  const past = weather._past;
  const from = String(hourly.time[now]);
  const before = (past?.time || []).map((t, i) => ({ t: String(t), v: past.pressure_msl?.[i] })).filter(({ t }) => t < from).slice(-HOURS);
  const ahead = nextHours(hourly, now);
  const height = formatHeight(place.elevation);
  const points = [
    ...before.map(({ t }) => ({ name: `${t.slice(0, 10) < from.slice(0, 10) ? 'gestern ' : ''}${Number(t.slice(11, 13))} Uhr`, tick: Number(t.slice(11, 13)) % 12 === 0 ? `${Number(t.slice(11, 13))}` : '' })),
    ...ahead.points.map((p) => ({ ...p, tick: Number(p.tick) % 12 === 0 && p.tick ? p.tick : '' }))
  ];
  return {
    title: '⏲️ Luftdruck',
    subtitle: 'Auf Meereshöhe umgerechnet, damit Orte vergleichbar sind',
    html: `
      ${headline([['auf Meereshöhe', formatPressure(cur.pressure_msl), 'hPa'], [height ? `am Ort (${height})` : 'am Ort', formatPressure(cur.surface_pressure), 'hPa']])}
      ${trend ? card(`${trend.arrow} Luftdruck ${trend.label}`, text(`${trend.delta > 0 ? '+' : ''}${formatNumber(trend.delta, 1)} hPa in den letzten 3 Stunden. ${trend.text}`)) : ''}
      ${card('Gestern bis morgen', chartSlot('pressure'))}
      <p class="sheet-source">Für den Höhenmesser: Luftdruck auf Meereshöhe einstellen, dann zeigt er die Höhe über dem Meer.</p>`,
    charts: {
      pressure: {
        kind: 'lines', label: 'Luftdruck auf Meereshöhe, letzte und nächste 24 Stunden', unit: 'hPa', digits: 1, points, minSpan: 8, start: before.length,
        series: [{ name: 'Luftdruck', color: CHART_COLORS.blue, values: [...before.map(({ v }) => (finite(v) ? v : null)), ...ahead.pick('pressure_msl')] }]
      }
    }
  };
}

// --- Fenster ------------------------------------------------------------------------------------------------

const SHEETS = { wind: windSheet, sun: sunSheet, uv: uvSheet, precip: precipSheet, humidity: humiditySheet, pressure: pressureSheet };

function openBentoSheet(type) {
  const modal = byId('bento-detail-modal');
  const body = byId('bdm-body');
  const weather = state.weatherData;
  if (!modal || !body || !SHEETS[type] || !weather?.current) return;
  const place = state.currentLocation;
  const sheet = SHEETS[type]({
    weather, place, cur: weather.current, daily: weather.daily, hourly: weather.hourly, now: getClosestHourlyIndex(weather.hourly)
  });
  byId('bdm-location-badge').textContent = `📍 ${placeWithHeight(place)}`;
  byId('bdm-title').textContent = sheet.title;
  byId('bdm-subtitle').textContent = sheet.subtitle;
  body.innerHTML = sheet.html;
  for (const [id, options] of Object.entries(sheet.charts || {})) renderChart(body.querySelector(`[data-chart="${id}"]`), options);
  modal.style.display = 'flex';
  ModalManager.open(modal, { onClose: closeBentoSheet, initialFocus: byId('bento-modal-close') });
}

function closeBentoSheet() {
  const modal = byId('bento-detail-modal');
  if (!modal) return;
  modal.style.display = 'none';
  ModalManager.close(modal);
}

let isInitialized = false;

export function initBentoSheets() {
  const grid = document.querySelector('.bento-grid');
  const modal = byId('bento-detail-modal');
  if (isInitialized || !grid || !modal) return;
  isInitialized = true;

  const openFrom = (e) => {
    const tile = /** @type {HTMLElement | null} */ (e.target.closest('.bento-item[data-bento]'));
    if (tile) openBentoSheet(tile.dataset.bento);
    return Boolean(tile);
  };
  grid.addEventListener('click', openFrom);
  grid.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if ((e.key === 'Enter' || e.key === ' ') && openFrom(e)) e.preventDefault();
  });
  byId('bento-modal-close')?.addEventListener('click', closeBentoSheet);
  byId('bento-modal-close-btn')?.addEventListener('click', closeBentoSheet);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeBentoSheet(); });

  // Nach unten wischen schließt nur, wenn das Fenster ganz oben steht; sonst wird gescrollt
  const sheet = /** @type {HTMLElement} */ (modal.querySelector('.modal-card'));
  let startY = null;
  sheet.addEventListener('touchstart', (e) => { startY = sheet.scrollTop <= 0 && !(/** @type {Element} */ (e.target).closest('.chart')) ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchend', (e) => { if (startY !== null && e.changedTouches[0].clientY - startY > 90) closeBentoSheet(); }, { passive: true });
}
