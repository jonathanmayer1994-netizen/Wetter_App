/**
 * BEST WEATHER — Stundenleiste, Regenverlauf und bestes Zeitfenster
 *
 * Bis zwei Stunden voraus kommt der Regen aus dem DWD-Radar, soweit der Ort abgedeckt ist, sonst aus
 * dem 15-Minuten-Raster des Modells. Alle Mengen stehen in mm pro Stunde.
 */

import { state } from '../core/state.js';
import { describeConditions, formatRate, hourAt, staysDry, weatherAt } from '../core/conditions.js';
import { convertTemp, forecastClock, getRunningHourIndex, placeOffsetSec } from '../core/forecastIndex.js';
import { describeRainCourse, describeThunderstorm, rainStepsFromModel, roundTo5 } from '../core/nowcastEngine.js';
import { describePhase } from '../core/physics/precipAndComfort.js';
import { radarRateAt } from '../core/rainRadar.js';
import { describeSpan, locationTimeMs, toLocationClockHM } from '../core/timeUtils.js';
import { bulletinForSpan, ratingAt } from '../core/avalancheRegions.js';
import { getEawsScaleMeta } from '../engines/avalancheMeta.js';
import { escapeHtml } from '../core/domUtils.js';
import { FREEZING_RAIN_SVG } from '../core/uiIcons.js';
import { isNativeIosApp } from '../core/nativeBridge.js';
import { buildWindowSpecFromHours, pinRainActivity, pinWindowActivity, rememberWindowCandidate } from './liveActivities.js';
import { rememberRainChart, renderRainChart } from './rainChart.js';

const MINUTE = 60 * 1000;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Werte eines Zeitpunkts; der Regen kommt bevorzugt aus dem Radar. */
const pointAt = (weather, ms) => weatherAt(weather, ms, radarRateAt(state.rainRadar, ms));

/** Amtliche Lawinenstufe zu einer Stunde, nur im Gültigkeitszeitraum des Berichts. */
function avalancheBadge(ms) {
  if (!state.currentLocation?.isMountain) return '';
  const report = bulletinForSpan(state.microData?.bulletin, ms, ms + 1);
  const isAfternoon = Number(toLocationClockHM(ms, placeOffsetSec()).slice(0, 2)) >= 12;
  const level = ratingAt(report, state.currentLocation.elevation, isAfternoon);
  if (!level) return '';
  const meta = getEawsScaleMeta(level);
  return `<div class="hourly-llb-pill" style="background:${meta.color};color:${meta.textColor};" title="Amtlicher Lawinenbericht (${escapeHtml(report.agency)}): Stufe ${meta.level} von 5">Lawine ${meta.level}/5</div>`;
}

function tile(point, { label, clock = '', kind = '' }) {
  const state_ = describeConditions(point);
  const isWet = state_.isWet || (finite(point.rate) && point.rate >= 0.1);
  let metric = '';
  if (isWet && finite(point.rate)) {
    const meta = describePhase(state_.phase === 'dry' ? 'rain' : state_.phase);
    metric = `<span class="hourly-metric" style="color:${meta.color}" title="${meta.longLabel} in mm pro Stunde">${formatRate(point.rate, { withUnit: false })} <small>mm/h</small></span>`;
  // Zeigt das Radar, ob es regnet, wäre die Wahrscheinlichkeit aus dem Modell ein Widerspruch dazu
  } else if (point.pop > 15 && !point.fromRadar) metric = `<span class="hourly-metric is-pop" title="Regenwahrscheinlichkeit">${Math.round(point.pop)} %</span>`;
  // Nur an ganzen Stunden: Neben „+5 min“ läse sich „36 min“ falsch
  else if (!clock && state_.sunMin >= 15) metric = `<span class="hourly-metric is-sun" title="Sonnenminuten in dieser Stunde">${state_.sunMin} min</span>`;

  const isFreezing = state_.phase === 'freezing_rain';
  const iconHtml = isFreezing
    ? `<span class="bw-i2-ic" aria-hidden="true">${FREEZING_RAIN_SVG}</span>`
    : state_.icon;
  const phaseHint = isFreezing
    ? '<span class="hourly-phase-hint">gefr. Regen</span>'
    : '';
  const ariaLabel = isFreezing ? `${state_.label} – Glätte auf Wegen möglich` : state_.label;

  const el = document.createElement('div');
  el.className = `hourly-item ${kind}${isFreezing ? ' is-freezing' : ''}`.trim();
  el.innerHTML = `
    <div class="hourly-time"><span class="ht-label">${label}</span>${clock ? `<small class="ht-clock">${clock}</small>` : ''}</div>
    <div class="hourly-icon" role="img" aria-label="${escapeHtml(ariaLabel)}" title="${escapeHtml(ariaLabel)}">${iconHtml}</div>
    <div class="hourly-pop">${metric}${phaseHint}</div>
    <div class="hourly-temp">${finite(point.temp) ? `${Math.round(convertTemp(point.temp))}°` : '–'}</div>
    ${avalancheBadge(point.ms)}
    <div class="hourly-wind" title="Wind">💨 ${finite(point.wind) ? Math.round(point.wind) : '–'} <small>km/h</small></div>`;
  return el;
}

/** Kacheln des feinen Rasters: die letzte Stunde, 5-Minuten-Schritte nur mit Radar, danach 15 Minuten. */
function fineTiles(weather, nowMs) {
  const offset = placeOffsetSec();
  const tiles = [];
  const push = (minutes, label, kind) => {
    const point = pointAt(weather, nowMs + minutes * MINUTE);
    if (point) tiles.push(tile(point, { label, clock: toLocationClockHM(point.ms, offset), kind }));
  };
  for (const m of [-60, -45, -30, -15]) push(m, `Vor ${-m} min`, 'past');
  const now = pointAt(weather, nowMs);
  if (now) tiles.push(tile(now, { label: 'Jetzt', clock: toLocationClockHM(nowMs, offset), kind: 'current-now' }));
  const step = state.rainRadar ? 5 : 15;
  for (let m = step; m <= 60; m += step) push(m, `+${m} min`, 'next5m');
  for (let m = 75; m <= 180; m += 15) push(m, `+${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`, 'future15m');
  return tiles;
}

/** Ganze Stunden: „14:00“ beschreibt die Zeit von 14 bis 15 Uhr. An die Stelle der laufenden Stunde tritt „Jetzt“. */
function hourTiles(weather, from, to, nowIdx) {
  const { hourly, utc_offset_seconds: offset } = weather;
  const tiles = [];
  for (let i = Math.max(0, from); i < Math.min(hourly.time.length - 1, to); i++) {
    const isNow = i === nowIdx;
    const point = isNow ? pointAt(weather, Date.now()) : { ...hourAt(hourly, i), ms: locationTimeMs(hourly.time[i], offset) };
    if (point) tiles.push(tile(point, { label: isNow ? 'Jetzt' : forecastClock(hourly.time[i]), kind: isNow ? 'current-now' : '' }));
  }
  return tiles;
}

let _hourlyScrollBound = false;

function updateHourlyScrollButtons() {
  const list = document.getElementById('hourly-forecast-list');
  const prev = /** @type {HTMLButtonElement | null} */ (document.getElementById('hourly-scroll-prev'));
  const next = /** @type {HTMLButtonElement | null} */ (document.getElementById('hourly-scroll-next'));
  if (!list || !prev || !next) return;
  const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
  const hasOverflow = maxScroll > 4;
  prev.hidden = !hasOverflow || list.scrollLeft <= 2;
  next.hidden = !hasOverflow || list.scrollLeft >= maxScroll - 2;
  list.classList.toggle('is-scrolled-start', hasOverflow && list.scrollLeft > 2);
  list.classList.toggle('is-scrolled-end', hasOverflow && list.scrollLeft < maxScroll - 2);
}

function setupHourlyScrollButtons() {
  if (_hourlyScrollBound) return;
  const list = document.getElementById('hourly-forecast-list');
  const prev = document.getElementById('hourly-scroll-prev');
  const next = document.getElementById('hourly-scroll-next');
  if (!list || !prev || !next) return;
  _hourlyScrollBound = true;
  const step = (dir) => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const distance = Math.max(220, Math.round(list.clientWidth * 0.72));
    list.scrollBy({ left: dir * distance, behavior: reduced ? 'auto' : 'smooth' });
  };
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  list.addEventListener('scroll', updateHourlyScrollButtons, { passive: true });
  window.addEventListener('resize', updateHourlyScrollButtons, { passive: true });
}

export function renderHourlySlider() {
  const container = document.getElementById('hourly-forecast-list');
  const weather = state.weatherData;
  if (!container || !weather?.hourly?.time?.length) return;
  setupHourlyScrollButtons();
  const nowMs = Date.now();
  const nowIdx = getRunningHourIndex(weather.hourly, nowMs);
  const isFine = state.overviewHourlyMode !== 'hourly';
  const wasScrolled = container.childElementCount > 0;
  const scrollLeft = container.scrollLeft;
  const tiles = isFine
    ? [...fineTiles(weather, nowMs), ...hourTiles(weather, nowIdx + 4, nowIdx + 49, -1)]
    : hourTiles(weather, nowIdx - 6, nowIdx + 25, nowIdx);
  container.replaceChildren(...tiles);
  container.dataset.mode = isFine ? 'fine' : 'hourly';

  renderRainCourse(weather, nowMs, nowIdx);
  renderBestWindow(weather, nowIdx);

  // Beim ersten Anzeigen steht „Jetzt“ in der Mitte (Desktop: leicht links davon, damit mehr Zukunft sichtbar ist)
  if (wasScrolled) {
    container.scrollLeft = scrollLeft;
    updateHourlyScrollButtons();
    return;
  }
  const nowTile = /** @type {HTMLElement | null} */ (container.querySelector('.current-now'));
  if (nowTile) {
    const isFinePointer = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    const anchor = isFinePointer ? Math.min(nowTile.offsetWidth * 1.4, container.clientWidth * 0.2) : container.clientWidth / 2 - nowTile.offsetWidth / 2;
    container.scrollLeft = Math.max(0, nowTile.offsetLeft - anchor);
  }
  requestAnimationFrame(updateHourlyScrollButtons);
}

export function setupHourlyGranularityToggle() {
  const buttons = [...document.querySelectorAll('#hourly-granularity-toggle .hgt-btn')];
  const select = (active) => {
    for (const b of buttons) {
      b.classList.toggle('active', b === active);
      b.setAttribute('aria-pressed', String(b === active));
    }
  };
  buttons.forEach((button) => button.addEventListener('click', () => {
    select(button);
    state.overviewHourlyMode = /** @type {HTMLElement} */ (button).dataset.res || 'highres';
    document.getElementById('hourly-forecast-list')?.replaceChildren();
    renderHourlySlider();
  }));
  select(buttons.find((b) => b.classList.contains('active')));
}

// --- Regenverlauf -------------------------------------------------------------------------------

/** Regenraten der nächsten zwei Stunden: Radar, sonst 15-Minuten-Raster des Modells. */
function getRainSteps(weather = state.weatherData, nowMs = Date.now()) {
  if (state.rainRadar) return { source: 'radar', steps: state.rainRadar.steps.filter((s) => s.ms > nowMs - 5 * MINUTE) };
  return { source: 'model', steps: rainStepsFromModel(weather, nowMs) };
}

function renderRainCourse(weather, nowMs, nowIdx) {
  const el = document.getElementById('hourly-nowcast-banner');
  if (!el) return;
  const kept = rememberRainChart();
  el.style.display = 'none';
  const { source, steps } = getRainSteps(weather, nowMs);
  const offset = placeOffsetSec();
  const course = describeRainCourse(steps, nowMs, { weather, clock: (ms) => toLocationClockHM(ms, offset) });

  const h = weather.hourly;
  const storm = describeThunderstorm({
    weatherCode: weather.current?.weather_code, cape: h.cape?.[nowIdx], gusts: h.wind_gusts_10m?.[nowIdx + 1], rainRate: course?.peak ?? null
  });
  if (storm.level >= 2) {
    el.className = `hourly-nowcast-banner is-${storm.level === 3 ? 'severe' : 'warning'}`;
    el.innerHTML = `<strong>${storm.icon} ${escapeHtml(storm.label)} laut Vorhersage</strong> ${escapeHtml(storm.details.join(' · '))}`;
    el.style.display = 'block';
    return;
  }
  if (!course || (course.status === 'dry' && source !== 'radar')) return;
  const stamp = source === 'radar' ? `DWD-Radar, Stand ${toLocationClockHM(state.rainRadar.runMs, offset)} Uhr` : 'Wettermodell';
  el.className = `hourly-nowcast-banner is-${course.status === 'dry' ? 'dry' : 'rain'}`;
  const liveBtn = isNativeIosApp() && course.status !== 'dry'
    ? ' <button type="button" class="live-pin-btn" id="rain-live-pin-btn">Live verfolgen</button>'
    : '';
  el.innerHTML = `<div class="rain-course-head"><strong class="rain-course-text">${escapeHtml(course.text)}</strong>${liveBtn}</div>
    ${course.status === 'dry' ? '' : '<div class="rain-chart"></div>'}
    <small class="rain-course-source">${escapeHtml(stamp)}${course.peak >= 0.1 ? ` · bis ${formatRate(course.peak)}` : ''}</small>`;
  el.querySelector('#rain-live-pin-btn')?.addEventListener('click', pinRainActivity);
  el.style.display = 'block';
  const chart = /** @type {HTMLElement | null} */ (el.querySelector('.rain-chart'));
  if (!chart) return;
  const endLabel = toLocationClockHM(roundTo5(steps[steps.length - 1].ms), offset);
  renderRainChart(chart, { steps, source, weather, nowMs, offset, endLabel, kept });
}

// --- Bestes Zeitfenster ------------------------------------------------------------------------------

/**
 * Trockene, helle, windarme Stunden der nächsten 18 Stunden; mindestens zwei am Stück. Regen und
 * Sonnenschein einer Stunde stehen im folgenden Eintrag. Fehlt dort ein Wert, endet das Fenster.
 */
export function findBestWindow(hourly, startIdx) {
  let best = null;
  const end = Math.min(hourly.time.length - 1, startIdx + 18);
  for (let i = Math.max(0, startIdx); i < end; i++) {
    let score = 0;
    let j = i;
    for (; j < Math.min(end, i + 3); j++) {
      const rain = hourly.precipitation?.[j + 1];
      const wind = hourly.wind_speed_10m?.[j];
      if (!staysDry(hourly, j + 1) || !finite(wind) || hourly.is_day?.[j] === 0 || wind >= 32 || hourly.wind_gusts_10m?.[j + 1] >= 40) break;
      score += ((hourly.sunshine_duration?.[j + 1] ?? 0) / 3600) * 25 - wind * 0.6 - rain * 30 + 15;
    }
    const length = j - i;
    if (length >= 2 && (!best || score / length > best.score)) best = { start: i, end: j, score: score / length };
  }
  return best;
}

function renderBestWindow(weather, nowIdx) {
  const el = document.getElementById('hourly-best-window');
  if (!el) return;
  const h = weather.hourly;
  const best = findBestWindow(h, nowIdx);
  el.style.display = best ? 'flex' : 'none';
  if (!best) return;
  const offset = weather.utc_offset_seconds;
  const [startMs, endMs] = [best.start, best.end].map((i) => locationTimeMs(h.time[i], offset));
  const wind = Math.round(h.wind_speed_10m?.[best.start] ?? 0);
  const pollen = state.pollenProfile.enabled && state.airQuality?.pollen?.personalMaxLevel >= 2 ? state.airQuality.pollen.selectedItems?.[0] : null;
  rememberWindowCandidate(buildWindowSpecFromHours(h, best));
  const summary = [
    `💡 Beste Zeit draußen: ${describeSpan(startMs, endMs, offset)}, trocken`,
    `${Math.round(convertTemp(h.temperature_2m[best.start]))}°`,
    wind <= 15 ? 'wenig Wind' : `Wind ${wind} km/h`,
    pollen ? `🌿 ${pollen.name}: ${pollen.label}` : ''
  ].filter(Boolean).join(' · ');
  if (!isNativeIosApp()) {
    el.textContent = summary;
    return;
  }
  el.innerHTML = `<span class="best-window-text">${escapeHtml(summary)}</span><button type="button" class="live-pin-btn" id="window-live-pin-btn">Pin</button>`;
  el.querySelector('#window-live-pin-btn')?.addEventListener('click', pinWindowActivity);
}
