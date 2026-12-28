/**
 * BEST WEATHER — Karte „Drei Wettermodelle im Vergleich“
 *
 * Stellt ein hochauflösendes regionales Modell zwei weltweiten gegenüber. Liegen sie nah beieinander,
 * ist die Vorhersage sicherer. Der Vergleich verändert keinen angezeigten Wert.
 */

import { isSamePlace } from '../core/contracts.js';
import { state } from '../core/state.js';
import { escapeHtml, formatTemp, formatTempDelta, getTempUnitSymbol } from '../core/domUtils.js';
import { convertTemp } from '../core/forecastIndex.js';
import { finite, formatNumber } from '../core/metrics.js';
import { fetchModelComparison } from '../core/modelComparison.js';
import { shortWeekday } from '../core/timeUtils.js';
import { CHART_COLORS, renderChart } from './charts.js';

const COLORS = [CHART_COLORS.blue, CHART_COLORS.orange, CHART_COLORS.aqua];
const METRICS = { temp: 'Temperatur', precip: 'Niederschlag', wind: 'Wind' };
/** Danach wird der Vergleich auf die neue Uhrzeit bezogen; die Antwort des Dienstes selbst gilt drei Stunden. */
const MAX_AGE_MS = 60 * 60 * 1000;
let activeMetric = 'temp';
/** @type {{ place: any, promise: Promise<any> } | null} */
let loading = null;

/** Tagessummen je Modell; ein Tag zählt nur, wenn das Modell ihn (fast) ganz abdeckt. */
export function dailySums(comparison) {
  const keys = [...new Set(comparison.times.map((t) => String(t).slice(0, 10)))];
  return keys.map((key) => {
    const indices = comparison.times.map((t, i) => (String(t).startsWith(key) ? i : -1)).filter((i) => i >= 0);
    return {
      dateKey: key,
      sums: comparison.models.map((m) => {
        const values = indices.map((i) => m.precip[i]).filter(finite);
        return values.length >= indices.length * 0.8 ? Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10 : null;
      })
    };
  });
}

/** @returns {Parameters<typeof renderChart>[1]} */
function chartOptions(comparison, metric) {
  const { models, times } = comparison;
  if (metric === 'precip') {
    const days = dailySums(comparison);
    return {
      kind: 'bars', label: 'Niederschlag je Tag nach drei Wettermodellen', unit: 'mm', digits: 1, minSpan: 5,
      points: days.map((d, i) => ({ name: i === 0 ? 'Rest von heute' : shortWeekday(d.dateKey), tick: shortWeekday(d.dateKey) })),
      series: models.map((m, k) => ({ name: m.name, color: COLORS[k], values: days.map((d) => d.sums[k]) }))
    };
  }
  const isTemp = metric === 'temp';
  return {
    kind: 'lines', label: `${METRICS[metric]} der nächsten zehn Tage nach drei Wettermodellen`,
    unit: isTemp ? getTempUnitSymbol(state.unit) : 'km/h', minSpan: isTemp ? 8 : 20,
    points: times.map((t) => {
      const hour = Number(String(t).slice(11, 13));
      return { name: `${shortWeekday(t)} ${hour} Uhr`, tick: hour === 12 ? shortWeekday(t) : '' };
    }),
    series: models.map((m, k) => ({ name: m.name, color: COLORS[k], values: (isTemp ? m.temp : m.wind).map((v) => (v !== null && isTemp ? convertTemp(v) : v)) }))
  };
}

const span = (range, unit, digits = 0) => {
  if (!range) return '–';
  const [low, high] = [formatNumber(range.min, digits), formatNumber(range.max, digits)];
  return low === high ? `${low} ${unit}` : `${low} bis ${high} ${unit}`;
};

/**
 * Der Vergleich fragt drei weitere Modelle ab und lädt deshalb erst, wenn ihn jemand ansieht.
 * @returns {Promise<any>} der Vergleich oder null, wenn er nicht zu haben ist
 */
export function loadModelComparison() {
  const place = state.currentLocation;
  if (state.multiModel && Date.now() - state.multiModel.parsedAtMs < MAX_AGE_MS) return Promise.resolve(state.multiModel);
  if (!loading || !isSamePlace(loading.place, place)) {
    const request = { place, promise: null };
    request.promise = fetchModelComparison(place).catch((err) => {
      console.warn('Modellvergleich nicht geladen:', err?.message || err);
      return null;
    }).then((comparison) => {
      if (loading === request) loading = null;
      if (!isSamePlace(place, state.currentLocation)) return null;
      state.multiModel = comparison || state.multiModel;
      renderModelCard();
      return state.multiModel;
    });
    loading = request;
  }
  return loading.promise;
}

const TITLE = '<h2 class="card-title"><span class="card-icon" aria-hidden="true">🌐</span><span>Drei Wettermodelle im Vergleich</span></h2>';

export function renderModelCard() {
  const card = document.getElementById('multi-model-card');
  if (!card) return;
  const comparison = state.multiModel;
  if (!comparison) {
    card.innerHTML = `${TITLE}<p class="vfy-note">${loading ? 'Wird geladen …' : 'Der Vergleich ist gerade nicht verfügbar.'}</p>`;
    return;
  }
  const { models, day, spread, agreement } = comparison;
  const temp = (v) => (finite(v) ? formatTemp(v, { unit: state.unit, withUnit: true }) : '–');

  card.innerHTML = `
    ${TITLE}
    ${agreement ? `<p class="model-agreement is-${agreement.level}"><strong>${escapeHtml(agreement.label)}</strong> ${escapeHtml(agreement.level === 'high'
    ? 'Die Vorhersage für die nächsten 24 Stunden ist recht sicher.'
    : 'Plane für die nächsten 24 Stunden mit beiden Möglichkeiten.')}</p>` : ''}
    <div class="model-table-wrap"><table class="model-table">
      <thead><tr><th scope="col">Nächste 24 Stunden</th><th scope="col">Jetzt</th><th scope="col">Niederschlag</th><th scope="col">Wind bis</th></tr></thead>
      <tbody>${models.map((m, i) => `<tr>
        <th scope="row"><i class="model-key" style="--c:${COLORS[i]}"></i>${escapeHtml(m.name)}</th>
        <td>${temp(day[i].temp)}</td><td>${day[i].precip24h === null ? '–' : `${formatNumber(day[i].precip24h, 1)} mm`}</td><td>${day[i].wind24h === null ? '–' : `${day[i].wind24h} km/h`}</td></tr>
        <tr class="model-origin"><td colspan="4">${escapeHtml(m.origin)}, ${escapeHtml(m.resolution)}</td></tr>`).join('')}
      </tbody>
    </table></div>
    <p class="vfy-note">Unterschied der Modelle: ${finite(spread.temp) ? `im Mittel ${formatTempDelta(spread.temp, { unit: state.unit })}` : 'keine Angabe'}, Niederschlag ${span(spread.precip, 'mm', 1)}, Wind ${span(spread.wind, 'km/h')}.</p>
    <div class="metric-tabs" role="group" aria-label="Größe im Diagramm">
      ${Object.entries(METRICS).map(([id, name]) => `<button type="button" class="met-btn${id === activeMetric ? ' active' : ''}" data-metric="${id}" aria-pressed="${id === activeMetric}">${name}</button>`).join('')}
    </div>
    <div id="model-chart"></div>`;
  card.querySelectorAll('.met-btn').forEach((button) => button.addEventListener('click', () => {
    activeMetric = /** @type {HTMLElement} */ (button).dataset.metric;
    card.querySelectorAll('.met-btn').forEach((b) => {
      b.classList.toggle('active', b === button);
      b.setAttribute('aria-pressed', String(b === button));
    });
    renderChart(document.getElementById('model-chart'), chartOptions(state.multiModel, activeMetric));
  }));
  renderChart(document.getElementById('model-chart'), chartOptions(comparison, activeMetric));
}
