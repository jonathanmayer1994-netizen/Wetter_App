/**
 * BEST WEATHER — Zehn-Tage-Liste
 * Jede Zeile ist ein Knopf und klappt den Tag mit Verlauf und Kennzahlen auf.
 */

import { state } from '../core/state.js';
import { escapeHtml, formatTemp, formatTempDelta, softHyphens } from '../core/domUtils.js';
import { describeDay, getDayHours, getDaySunshine, glazeByHour } from '../core/dayData.js';
import { convertTemp, getTodayDailyIndex, parseLocalDateKey } from '../core/forecastIndex.js';
import { describeUv, finite, formatNumber } from '../core/metrics.js';
import { agreementForDay } from '../core/modelComparison.js';
import { shortWeekday } from '../core/timeUtils.js';
import { FREEZING_RAIN_SVG } from '../core/uiIcons.js';
import { getEawsScaleMeta } from '../engines/avalancheMeta.js';
import { renderDayChart } from './dayChart.js';
import { openDayDetailModal } from './dayModal.js';
import { describeDayWarnings, renderDayWarningLine, renderDayWarningSteps } from './dayWarnings.js';
import { loadModelComparison } from './modelCard.js';

const MAX_DAYS = 10;
/** Ohne Aufklappen sichtbar; auf breiten Fenstern zeigt das Stylesheet gleich alle Tage. */
const PREVIEW_DAYS = 3;
/** Die kleinen Sonnenbalken reichen von 6 bis 19 Uhr (nur auf größeren Bildschirmen sichtbar). */
const SUN_BAR_HOURS = Array.from({ length: 13 }, (_, i) => i + 6);

/** Aufgeklappte Tage bleiben offen, wenn neue Werte eintreffen. */
const openDays = new Set();
/** Gezeichnete Tage. Warnungen treffen später ein als die Vorhersage und werden dann nur ergänzt, damit der Fokus bleibt.
 * @type {Array<{ item: HTMLElement, dateKey: string, spoken: string }>} */
let shownDays = [];

const dateText = (dateKey, options) => parseLocalDateKey(dateKey).toLocaleDateString('de-DE', options);
const quantity = (value) => formatNumber(value, value >= 10 ? 0 : 1);
const degrees = (celsius) => (finite(celsius) ? `${Math.round(convertTemp(celsius))}°` : '–');

/** Amtliche Lawinenstufe eines Tages; null, wenn für diesen Tag kein Bericht gilt. */
function avalancheOfDay(dateKey) {
  const official = state.currentLocation?.isMountain ? state.microData?.snow?.days?.find((day) => day.dateKey === dateKey)?.official : null;
  if (!official) return null;
  const { level, morningLevel, afternoonLevel } = official;
  const { label, color, textColor } = getEawsScaleMeta(level);
  const changes = morningLevel !== null && afternoonLevel !== null && morningLevel !== afternoonLevel;
  return {
    level, style: `background:${color};color:${textColor}`,
    text: changes ? `vormittags Stufe ${morningLevel}, nachmittags Stufe ${afternoonLevel} von 5` : `Stufe ${level} von 5 (${label})`
  };
}

/** Alles, was Zeile und aufgeklappter Bereich eines Tages zeigen. */
function describeDayRow(daily, hourly, index, isToday) {
  const dateKey = String(daily.time[index]).slice(0, 10);
  const day = getDayHours(daily, hourly, index);
  const summary = describeDay(daily, hourly, index);
  const temps = day.temps.filter(finite);
  const sunshine = getDaySunshine(daily, day, index);
  // Fehlt ein Teil des Tages, etwa beim Ersatzdienst die Stunden vor jetzt, zählt wie in describeDay, was bekannt ist
  const known = (amounts) => amounts.filter(finite).reduce((sum, v) => sum + v, 0);
  const rain = daily.precipitation_sum?.[index] ?? known(day.precip);
  const snow = daily.snowfall_sum?.[index] ?? known(day.snow);
  return {
    index, dateKey, day, summary, isToday, rain, snow,
    low: Math.min(...[daily.temperature_2m_min?.[index], ...temps].filter(finite)),
    high: Math.max(...[daily.temperature_2m_max?.[index], ...temps].filter(finite)),
    midnightTemp: hourly.temperature_2m?.[day.start + 24] ?? null,
    // Der Ersatzdienst nennt für spätere Tage keine Wahrscheinlichkeit
    chance: daily.precipitation_probability_max?.[index] ?? null,
    sunText: sunshine.hours === null ? '–' : `${sunshine.hours < 0.05 ? 0 : quantity(sunshine.hours)} h`,
    sunShare: sunshine.ratio === null ? null : Math.round(sunshine.ratio * 100),
    isIcy: glazeByHour(day).includes(2),
    // 1 mm Wasser sind bei Open-Meteo 0,7 cm Schnee
    isSnowOnly: snow > 0.05 && rain <= snow * 1.6,
    avalanche: avalancheOfDay(dateKey)
  };
}

function precipChip({ day, rain, snow, chance, isSnowOnly }) {
  if (!day.precip.some(finite)) return '<span class="daily-precip-dry">–</span>';
  const share = chance === null ? '' : `${Math.round(chance)} %`;
  const amounts = [
    rain > 0.05 && !isSnowOnly && `💧 ${quantity(rain)} mm`,
    // Ein Hauch Schnee im Regen macht die Zeile nur länger
    (snow >= 0.5 || (snow > 0.05 && isSnowOnly)) && `❄️ ${quantity(snow)} cm`
  ].filter(Boolean);
  if (!amounts.length) return `<span class="daily-precip-dry">${share ? `💧 ${share}` : 'trocken'}</span>`;
  return `<span class="daily-precip-chip${rain >= 5 || snow >= 5 ? ' is-heavy' : ''}">${[...amounts, share].filter(Boolean).join(' · ')}</span>`;
}

function sunBars({ day }) {
  return SUN_BAR_HOURS.map((h) => {
    const minutes = Math.round((day.sunSec[h] ?? 0) / 60);
    const kind = minutes >= 45 ? 'full' : (minutes >= 20 ? 'mid' : (minutes >= 5 ? 'low' : (day.isDay[h] ? 'overcast' : 'night')));
    return `<i class="msb-bar msb-${kind}"></i>`;
  }).join('');
}

const describeSpoken = (row) => {
  const { dateKey, summary, isToday, avalanche } = row;
  return [
    `${isToday ? 'Heute, ' : ''}${dateText(dateKey, { weekday: 'long', day: 'numeric', month: 'long' })}`,
    `${summary.label}, ${degrees(row.low)} bis ${degrees(row.high)}`,
    row.rain > 0.05 ? `${quantity(row.rain)} mm Niederschlag` : 'kein Niederschlag',
    row.sunText === '–' ? '' : `${row.sunText} Sonne`,
    avalanche ? `Lawinenbericht ${avalanche.text}` : ''
  ].filter(Boolean).join('. ');
};

function rowHtml(row) {
  const { index, dateKey, day, summary, isToday, avalanche } = row;
  const isFreezingDay = summary.label.startsWith('Gefrierender');
  const dayIconHtml = isFreezingDay ? `<span class="bw-i2-ic" aria-hidden="true">${FREEZING_RAIN_SVG}</span>` : summary.icon;
  const freezingHint = isFreezingDay ? '<small class="daily-freezing-hint">Glätte möglich</small>' : '';
  return `
    <button type="button" class="daily-interactive-row" aria-expanded="false" aria-controls="inline-accordion-${index}">
      <span class="daily-date-cell"><strong>${isToday ? 'Heute' : `<span class="day-full">${dateText(dateKey, { weekday: 'long' })}</span><span class="day-short">${shortWeekday(dateKey)}</span>`}</strong><small>${dateText(dateKey, { day: 'numeric', month: 'short' })}</small></span>
      <span class="daily-condition-cell"><span class="daily-icon-box">${dayIconHtml}</span><span class="daily-cond-text">${escapeHtml(softHyphens(summary.label))}${freezingHint}</span></span>
      <span class="daily-temp-cell"><span class="dt-min">${degrees(row.low)}</span><span class="dt-sep">/</span><strong class="dt-max">${degrees(row.high)}</strong></span>
      <span class="daily-expand-chevron">›</span>
      <span class="daily-sun-cell"><span class="dsm-hours">☀️ ${row.sunText}</span><span class="dsm-chart">${sunBars(row)}</span><span class="daily-astro-pill">🌅 ${day.sunriseText} 🌇 ${day.sunsetText}</span></span>
      <span class="daily-precip-cell">${avalanche ? `<span class="daily-llb-pill" style="${avalanche.style}">Lawinen ${avalanche.level}/5</span>` : ''}${precipChip(row)}</span>
      <span class="daily-warning-line" hidden></span>
    </button>
    <div class="daily-inline-accordion" id="inline-accordion-${index}" hidden></div>`;
}

/** Wie einig sich die Modelle an diesem Tag sind. */
async function showAgreement(element, dateKey) {
  const agreement = agreementForDay(await loadModelComparison(), dateKey);
  if (!agreement) return;
  element.textContent = `${agreement.label} (im Mittel ${formatTempDelta(agreement.tempGap, { decimals: 1, unit: state.unit })} Unterschied)`;
  element.hidden = false;
}

/** Füllt den aufgeklappten Bereich; er entsteht erst beim Öffnen. */
function renderDetails(panel, row, daily, hourly) {
  const { index, day, rain, snow, chance, avalanche } = row;
  const wind = daily.wind_speed_10m_max?.[index];
  const gusts = daily.wind_gusts_10m_max?.[index];
  const uv = describeUv(daily.uv_index_max?.[index]);
  const felt = (key) => formatTemp(daily[key]?.[index], { unit: state.unit, withUnit: false });
  const speed = (v) => (finite(v) ? `${Math.round(v)} km/h` : '–');
  const fact = (icon, label, value, sub) => `<div class="isg-card"><dt>${icon} ${label}</dt><dd>${value}</dd>${sub ? `<dd class="fact-sub">${sub}</dd>` : ''}</div>`;
  panel.innerHTML = `
    <section class="day-warnings" aria-label="Amtliche Warnungen" hidden></section>
    <div class="inline-day-chart-card"></div>
    <div class="inline-day-facts">
      <dl class="fact-grid inline-stats-grid">
        ${fact('💨', 'Wind', speed(wind), `Böen ${speed(gusts)}`)}
        ${fact(row.isSnowOnly ? '❄️' : '💧', 'Niederschlag', `${quantity(rain)} mm`, [snow > 0.05 ? `${quantity(snow)} cm Schnee` : '', chance === null ? '' : `Risiko ${Math.round(chance)} %`].filter(Boolean).join(' · '))}
        ${fact('☀️', 'Höchster UV-Index', uv ? String(uv.uv) : '–', uv ? uv.label.toLowerCase() : '')}
        ${fact('🌡️', 'Gefühlt', `${felt('apparent_temperature_min')} bis ${felt('apparent_temperature_max')}`, '')}
      </dl>
      <ul class="inline-day-notes">
        ${avalanche ? `<li><span class="daily-llb-pill" style="${avalanche.style}">${avalanche.level}/5</span> Amtlicher Lawinenbericht: ${avalanche.text}</li>` : ''}
        ${row.sunShare === null ? '' : `<li>${row.sunShare ? `${row.sunText} Sonne, ${row.sunShare} % der möglichen Zeit` : 'Kein Sonnenschein'}</li>`}
        <li class="ish-agreement" hidden></li>
      </ul>
      <div class="inline-footer-actions"><button type="button" class="action-btn inline-modal-launch-btn">Alle Werte dieses Tages</button></div>
    </div>`;
  renderDayChart(/** @type {HTMLElement} */ (panel.querySelector('.inline-day-chart-card')), {
    day, midnightTemp: row.midnightTemp, isToday: row.isToday, low: row.low, high: row.high
  });
  panel.querySelector('.inline-modal-launch-btn').addEventListener('click', () => openDayDetailModal(index, daily, hourly));
  showAgreement(panel.querySelector('.ish-agreement'), row.dateKey);
}

/** Setzt die amtlichen Warnungen in alle gezeichneten Tage ein, auch in aufgeklappte. */
export function updateDailyWarnings() {
  for (const { item, dateKey, spoken } of shownDays) {
    const info = describeDayWarnings(dateKey);
    item.querySelector('.daily-interactive-row').setAttribute('aria-label', [spoken, info?.spoken].filter(Boolean).join('. '));
    renderDayWarningLine(item.querySelector('.daily-warning-line'), info);
    const steps = item.querySelector('.day-warnings');
    if (steps) renderDayWarningSteps(steps, info, dateKey);
  }
}

/** Die Vorhersage ist älter als heute: keine alten Tage zeigen, sondern neue Werte anbieten. */
function renderOutdated(container, daily) {
  const last = String(daily.time[daily.time.length - 1]).slice(0, 10);
  container.innerHTML = `<div class="daily-stale-notice">
    <p>Die gespeicherte Vorhersage endet am ${escapeHtml(dateText(last, { weekday: 'long', day: 'numeric', month: 'long' }))}. Für heute sind keine Werte gespeichert.</p>
    <button type="button" class="action-btn daily-retry-fresh-btn">Neu laden</button></div>`;
  container.querySelector('.daily-retry-fresh-btn').addEventListener('click', () => window.loadLocation?.(state.currentLocation, { forceRefresh: true }));
}

function createExpandButton(container, count) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'daily-expand-toggle-btn';
  button.className = 'daily-expand-toggle-btn';
  const sync = () => {
    const isExpanded = Boolean(state.daily10DayExpanded);
    button.setAttribute('aria-expanded', String(isExpanded));
    button.innerHTML = `<span class="det-text">${isExpanded ? 'Weniger Tage anzeigen' : `Alle ${count} Tage anzeigen`}</span><span class="det-arrow" aria-hidden="true">▾</span>`;
    container.querySelectorAll('.daily-extended-item').forEach((el) => el.classList.toggle('is-collapsed', !isExpanded));
  };
  button.addEventListener('click', () => {
    state.daily10DayExpanded = !state.daily10DayExpanded;
    sync();
    // Beim Einklappen fehlt der Seite plötzlich viel Höhe: zurück zum Anfang der Vorhersage
    if (!state.daily10DayExpanded) document.querySelector('.daily-card')?.scrollIntoView({ behavior: 'instant', block: 'start' });
  });
  return { button, sync };
}

export function renderDailyList(daily, hourly) {
  const container = document.getElementById('daily-forecast-list');
  if (!container || !daily?.time?.length || !hourly?.time) return;
  const { todayKey } = getTodayDailyIndex(daily);
  const indices = daily.time.map((t, i) => (String(t).slice(0, 10) >= todayKey ? i : -1)).filter((i) => i >= 0).slice(0, MAX_DAYS);
  shownDays = [];
  if (!indices.length) {
    renderOutdated(container, daily);
    return;
  }

  const items = indices.map((index, position) => {
    const row = describeDayRow(daily, hourly, index, String(daily.time[index]).slice(0, 10) === todayKey);
    const item = document.createElement('div');
    item.id = `daily-item-${index}`;
    item.className = `daily-item-wrapper${position >= PREVIEW_DAYS ? ' daily-extended-item' : ''}`;
    item.innerHTML = rowHtml(row);
    const button = item.querySelector('.daily-interactive-row');
    const panel = /** @type {HTMLElement} */ (item.querySelector('.daily-inline-accordion'));
    const setOpen = (isOpen) => {
      if (isOpen) {
        openDays.add(row.dateKey);
        renderDetails(panel, row, daily, hourly);
        renderDayWarningSteps(panel.querySelector('.day-warnings'), describeDayWarnings(row.dateKey), row.dateKey);
      } else openDays.delete(row.dateKey);
      panel.hidden = !isOpen;
      item.classList.toggle('expanded', isOpen);
      button.setAttribute('aria-expanded', String(isOpen));
    };
    button.addEventListener('click', () => setOpen(panel.hidden));
    if (openDays.has(row.dateKey)) setOpen(true);
    shownDays.push({ item, dateKey: row.dateKey, spoken: describeSpoken(row) });
    return item;
  });
  updateDailyWarnings();
  container.replaceChildren(...items);
  if (items.length <= PREVIEW_DAYS) return;
  const { button, sync } = createExpandButton(container, items.length);
  container.append(button);
  sync();
}
