/** BEST WEATHER — Landansicht: Regen, trockene Zeiten und Boden für Garten, Feld und Hof */

import { isSamePlace } from '../../core/contracts.js';
import { convertTempValue, escapeHtml, formatTemp, getTempUnitSymbol } from '../../core/domUtils.js';
import { forecastClock, parseLocalDateKey, placeOffsetSec } from '../../core/forecastIndex.js';
import { sumPast24h } from '../../core/forecast.js';
import { describeLand, fetchLandData, findCalmWindows, findDryWindows } from '../../core/landData.js';
import { finite, formatNumber, sumNextHours } from '../../core/metrics.js';
import { currentHourIndex } from '../../core/nowcastEngine.js';
import { state } from '../../core/state.js';
import { describeMoment, describeSpan, shortWeekday, toLocationDateKey } from '../../core/timeUtils.js';
import { AlpineStorage } from '../../storage.js';
import { CHART_COLORS, renderChart } from '../charts.js';

const byId = (id) => document.getElementById(id);
const HOUR = 60 * 60 * 1000;
const RENEW_AFTER_MS = 3 * HOUR;
/** Ab dem fünften Tag taugt die Vorhersage nur noch für einen Trend. */
const TREND_AFTER_MS = 5 * 24 * HOUR;
const DRY_CHOICES = [6, 12, 24, 48];
const DRY_KEY = 'best_weather_dry_hours';

let minHours = DRY_CHOICES.includes(AlpineStorage.safeGetItem(DRY_KEY, 0)) ? AlpineStorage.safeGetItem(DRY_KEY, 0) : 6;
/** Bodenwerte des Ortes, für den sie geladen wurden. */
let soil = { place: null, data: null, status: 'idle' };
/** @type {AbortController | null} */
let request = null;

const mm = (v) => (finite(v) ? `${formatNumber(v, v > 0 && v < 10 ? 1 : 0)} mm` : '–');
const temp = (v) => (finite(v) ? formatTemp(v, { unit: state.unit }) : '–');
const moment = (ms) => describeMoment(ms, placeOffsetSec());
const span = (w) => describeSpan(w.startMs, w.endMs, placeOffsetSec());
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const temperatures = (r) => (r && Math.round(r.min) !== Math.round(r.max) ? `${formatTemp(r.min, { unit: state.unit, withUnit: false })} bis ${temp(r.max)}` : temp(r?.max));
const facts = (list) => `<dl class="fact-grid">${list.map(([label, value, sub]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd>${sub ? `<dd class="fact-sub">${escapeHtml(sub)}</dd>` : ''}</div>`).join('')}</dl>`;

// --- Regen ------------------------------------------------------------------------------------

function balanceText(balance, evaporation) {
  if (!finite(balance)) return ['–', ''];
  return [`${balance > 0 ? '+' : ''}${formatNumber(balance)} mm`, `${mm(evaporation)} verdunsten`];
}

function renderRain(land) {
  const { hourly } = state.weatherData;
  const hour = currentHourIndex(state.weatherData);
  const list = [
    ['Letzte 24 Stunden', mm(sumPast24h(state.weatherData, 'precipitation')), 'laut Modell'],
    ['Letzte 7 Tage', mm(land?.rain.past7d), land ? 'laut Modell' : (soil.status === 'loading' ? 'wird geladen …' : '')],
    ['Nächste 24 Stunden', mm(hour < 0 ? null : sumNextHours(hourly.precipitation, hour, 24)), 'Vorhersage'],
    ['Nächste 7 Tage', mm(hour < 0 ? null : sumNextHours(hourly.precipitation, hour, 168)), 'Vorhersage']
  ];
  if (land) {
    list.push(['Wasserbilanz, letzte 7 Tage', ...balanceText(land.balance.past7d, land.evaporation.past7d)]);
    list.push(['Wasserbilanz, nächste 7 Tage', ...balanceText(land.balance.next7d, land.evaporation.next7d)]);
  }
  byId('land-rain-body').innerHTML = facts(list) + (soil.status === 'error' ? '<p class="vfy-note">Regen der letzten Tage und Bodenwerte ließen sich nicht laden.</p>' : '');
  const chart = byId('land-rain-chart');
  chart.hidden = !land;
  byId('land-rain-note').hidden = !land;
  if (!land) return;
  const { days } = land.rain;
  const today = days.findIndex((d) => d.dateKey === toLocationDateKey(Date.now(), placeOffsetSec()));
  renderChart(chart, {
    kind: 'bars',
    label: 'Regen je Tag, sieben Tage zurück und sieben Tage voraus',
    unit: 'mm',
    digits: 1,
    minSpan: 5,
    start: today,
    points: days.map(({ dateKey, isPast }, i) => {
      const date = parseLocalDateKey(dateKey);
      if (i === today) return { name: 'Heute, ganzer Tag', tick: 'heute', isKey: true };
      return {
        name: `${date.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' })}${isPast ? ' (laut Modell gefallen)' : ''}`,
        // Neben „heute“ ist kein Platz für den Wochentag
        tick: Math.abs(i - today) >= 2 ? shortWeekday(dateKey) : ''
      };
    }),
    series: [{ name: 'Regen', color: CHART_COLORS.blue, values: days.map((d) => d.mm) }]
  });
}

// --- Trockene Zeiten ------------------------------------------------------------------------------

function dryHtml(w) {
  const when = w.isOpenEnd ? `${moment(w.startMs)} bis mindestens ${moment(w.endMs)}` : span(w);
  const isTrend = w.startMs - Date.now() > TREND_AFTER_MS;
  const values = [
    `${formatNumber(w.hours)} Stunden`,
    temperatures(w.temp),
    w.gusts && `Böen bis ${formatNumber(w.gusts.max)} km/h`,
    w.humidity && `Luftfeuchte im Mittel ${formatNumber(w.humidity.mean)} %`
  ].filter(Boolean).join(' · ');
  return `<li><strong>${escapeHtml(sentence(when))}</strong><span>${escapeHtml(values)}</span>
    <span class="fact-sub">${escapeHtml(`${w.risk ? `Regenrisiko bis ${formatNumber(w.risk.max)} %` : 'Regenrisiko unbekannt'}${isTrend ? ' · nur ein Trend, noch unsicher' : ''}`)}</span></li>`;
}

function renderDryWindows() {
  byId('land-dry-choices').innerHTML = DRY_CHOICES.map((h) => `<button type="button" class="met-btn${h === minHours ? ' active' : ''}" data-hours="${h}" aria-pressed="${h === minHours}">${h} Std.</button>`).join('');
  const windows = findDryWindows(state.weatherData, { minHours }).slice(0, 3);
  byId('land-dry-list').innerHTML = windows.length
    ? windows.map(dryHtml).join('')
    : `<li>In den nächsten zehn Tagen bleibt es laut Vorhersage nie ${minHours} Stunden am Stück trocken.</li>`;
  const calm = findCalmWindows(state.weatherData).slice(0, 3);
  byId('land-calm-list').innerHTML = calm.length
    ? calm.map((w) => `<li><strong>${escapeHtml(sentence(span(w)))}</strong></li>`).join('')
    : '<li>Bis morgen Abend ist keine längere Zeit zugleich windarm und trocken.</li>';
}

// --- Boden --------------------------------------------------------------------------------------

function frostFact(frost) {
  if (!frost) return ['Bodenfrost', 'keiner', 'in den nächsten 48 Stunden'];
  return ['Bodenfrost', frost.isNow ? `bis ${moment(frost.endMs)}` : span(frost), `Oberfläche bis ${temp(frost.lowest)}`];
}

function renderSoil(land) {
  const card = byId('land-soil-card');
  card.hidden = !land;
  if (!land) return;
  const { soil: s, fetchedAtMs } = land;
  const change = finite(s.moistureChangePct) && s.moistureChangePct !== 0 ? `${s.moistureChangePct > 0 ? '+' : ''}${s.moistureChangePct} Punkte in 7 Tagen` : 'unverändert seit 7 Tagen';
  byId('land-soil-body').innerHTML = facts([
    ['Oberfläche', temp(s.surface), ''],
    ['In 6 cm Tiefe', temp(s.depth6cm), ''],
    ['Bodenfeuchte', finite(s.moisturePct) ? `${s.moisturePct} %` : '–', finite(s.moistureChangePct) ? change : ''],
    frostFact(s.frost)
  ]);
  const convert = (v) => (finite(v) ? convertTempValue(v, state.unit) : null);
  renderChart(byId('land-soil-chart'), {
    kind: 'lines',
    label: 'Bodentemperatur in den nächsten 48 Stunden',
    unit: getTempUnitSymbol(state.unit),
    digits: 1,
    minSpan: 6,
    reference: { value: convertTempValue(0, state.unit), label: 'Frost' },
    points: s.hours.map(({ time }) => {
      const hour = Number(forecastClock(time).slice(0, 2));
      const day = shortWeekday(time);
      return { name: `${day} ${hour} Uhr`, tick: hour === 0 ? day : (hour === 12 ? '12' : '') };
    }),
    series: [
      { name: 'Oberfläche', color: CHART_COLORS.orange, values: s.hours.map((h) => convert(h.surface)) },
      { name: '6 cm Tiefe', color: CHART_COLORS.blue, values: s.hours.map((h) => convert(h.depth6cm)) }
    ]
  });
  byId('land-soil-note').textContent = `Werte des Wettermodells für das Umland, nicht für dein Beet. Abgerufen ${moment(fetchedAtMs)}.`;
}

// --- Laden und Anzeigen --------------------------------------------------------------------------

export function renderLandView() {
  if (!byId('land-view-panel')) return;
  const isOwn = soil.data && isSamePlace(soil.place, state.currentLocation);
  const land = isOwn ? describeLand({ land: soil.data, forecast: state.weatherData }) : null;
  renderRain(land);
  renderDryWindows();
  renderSoil(land);
}

/** Bodenwerte zählen als eigener Abruf und werden deshalb erst geladen, wenn die Ansicht offen ist. */
export async function loadLandValues() {
  const place = state.currentLocation;
  const isSame = isSamePlace(soil.place, place);
  if (isSame && (soil.status === 'loading' || (soil.data && Date.now() - soil.data.fetchedAtMs < RENEW_AFTER_MS))) return;
  request?.abort();
  const own = new AbortController();
  request = own;
  soil = { place, data: isSame ? soil.data : null, status: 'loading' };
  if (state.weatherData) renderLandView();
  const data = await fetchLandData(place, { signal: own.signal }).catch(() => null);
  if (request !== own) return;
  soil = { place, data: data || soil.data, status: data ? 'ready' : 'error' };
  if (state.weatherData && isSamePlace(place, state.currentLocation)) renderLandView();
}

export function setupLandView() {
  byId('land-dry-choices')?.addEventListener('click', (e) => {
    const button = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-hours]'));
    if (!button) return;
    minHours = Number(button.dataset.hours);
    AlpineStorage.safeSetItem(DRY_KEY, minHours);
    renderDryWindows();
    /** @type {HTMLElement | null} */ (byId('land-dry-choices').querySelector(`[data-hours="${minHours}"]`))?.focus();
  });
}
