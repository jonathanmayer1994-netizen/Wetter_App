/**
 * BEST WEATHER — Kleine Verlaufsdiagramme ohne Bibliothek
 *
 * Balken für Mengen, Linien für Verläufe. Alle Beschriftungen sind normaler Text und bleiben auf jedem
 * Gerät lesbar. Die Zeile darüber nennt Werte und Farben der Reihen; Finger, Maus und Pfeiltasten wählen
 * die Stunde, eine Tabelle nennt alle Werte.
 */

import { escapeHtml } from '../core/domUtils.js';
import { finite, formatNumber, formatPressure } from '../core/metrics.js';

/** Geprüfte Farben aus styles/tokens.css, auch bei Farbfehlsichtigkeit unterscheidbar. */
export const CHART_COLORS = { blue: 'var(--chart-blue)', orange: 'var(--chart-orange)', aqua: 'var(--chart-aqua)' };

/**
 * @typedef {{ name: string, color: string, values: Array<number | null> }} ChartSeries
 * @typedef {object} ChartOptions
 * @property {'bars' | 'lines'} kind
 * @property {string} label Beschreibung für Vorlesehilfen
 * @property {string} unit
 * @property {number} [digits]
 * @property {Array<{ name: string, tick?: string, isKey?: boolean }>} points `name` steht bei der Ablesung, `tick` an der Achse; `isKey` bleibt auch bei Platzmangel stehen
 * @property {ChartSeries[]} series
 * @property {number} [minSpan] kleinster Bereich der Achse, damit kleine Mengen auch klein aussehen
 * @property {number} [start] Punkt, dessen Wert ohne Berührung angezeigt wird
 * @property {{ value: number, label: string } | null} [reference] waagrechte Vergleichslinie
 */

/** Runde Achsenwerte, die den ganzen Bereich abdecken. */
export function niceTicks(min, max, count = 3) {
  const raw = Math.max(max - min, 1e-6) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * power).find((s) => s >= raw * 0.999);
  const first = Math.floor(min / step + 1e-9);
  const last = Math.ceil(max / step - 1e-9);
  return Array.from({ length: Math.max(1, last - first) + 1 }, (_, i) => Math.round((first + i) * step * 1e6) / 1e6);
}

/** Zusammenhängende Linienstücke; fehlende Werte bleiben eine Lücke. */
function linePath(values, x, y) {
  let path = '';
  let isOpen = false;
  values.forEach((v, i) => {
    if (finite(v)) path += `${isOpen ? 'L' : 'M'}${x(i).toFixed(2)} ${y(v).toFixed(2)}`;
    isOpen = finite(v);
  });
  return path;
}

/** Blendet Achsenbeschriftungen aus, die sich auf schmalen Geräten berühren würden. */
function thinLabels(axis) {
  const labels = /** @type {HTMLElement[]} */ ([...axis.children]);
  for (const label of labels) label.style.visibility = '';
  /** @type {DOMRect[]} */
  const taken = [];
  for (const label of [...labels.filter((l) => l.dataset.key), ...labels.filter((l) => !l.dataset.key)]) {
    const box = label.getBoundingClientRect();
    if (taken.some((t) => box.left < t.right + 4 && box.right > t.left - 4)) label.style.visibility = 'hidden';
    else taken.push(box);
  }
}
const axisSize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) if (contentRect.width) thinLabels(target);
});

/**
 * Wählt einen Punkt mit Finger, Maus oder Pfeiltasten. Nach einer Berührung bleibt die Auswahl stehen, mit der Maus endet sie.
 * @param {HTMLElement} plot
 * @param {number} count Zahl der Punkte
 * @param {{ start: number, onPick: (index: number) => void, onLeave: () => void }} options start: Punkt, von dem die Pfeiltasten ausgehen
 */
export function bindPointPicker(plot, count, { start, onPick, onLeave }) {
  let selected = start;
  const pick = (i) => {
    selected = Math.max(0, Math.min(count - 1, i));
    onPick(selected);
  };
  const pickAt = (/** @type {PointerEvent} */ e) => {
    const box = plot.getBoundingClientRect();
    pick(Math.floor(((e.clientX - box.left) / box.width) * count));
  };
  plot.addEventListener('pointerdown', pickAt);
  plot.addEventListener('pointermove', pickAt);
  plot.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return;
    selected = start;
    onLeave();
  });
  plot.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -count, End: count }[e.key];
    if (!step) return;
    e.preventDefault();
    pick(selected + step);
  });
}

/**
 * Zeichnet ein Diagramm in `container`.
 * @param {HTMLElement | null} container
 * @param {ChartOptions} options
 */
export function renderChart(container, { kind, label, unit, digits = 0, points, series, minSpan = 0, start = 0, reference = null }) {
  if (!container) return;
  const known = series.flatMap((s) => s.values).filter(finite);
  if (!known.length) {
    container.innerHTML = '<p class="chart-empty">Dafür liegen keine Werte vor.</p>';
    return;
  }
  const all = reference ? [...known, reference.value] : known;
  const lowest = kind === 'bars' ? 0 : Math.min(...all);
  const ticks = niceTicks(lowest, Math.max(...all, lowest + minSpan));
  const [low, high] = [ticks[0], ticks[ticks.length - 1]];
  const x = (i) => ((i + 0.5) / points.length) * 100;
  const y = (v) => ((high - v) / (high - low)) * 100;
  const number = unit === 'hPa' ? formatPressure : formatNumber;
  const text = (v) => (finite(v) && unit ? `${number(v, digits)} ${unit}` : number(v, digits));
  const tickDigits = ticks.some((t) => !Number.isInteger(t)) ? 1 : 0;

  const marks = kind === 'bars'
    ? points.map((_, i) => `<span class="chart-group">${series.map((s) => `<i class="${s.values[i] > 0 ? 'is-filled' : ''}" style="height:${finite(s.values[i]) ? 100 - y(s.values[i]) : 0}%;--c:${s.color}"></i>`).join('')}</span>`).join('')
    : `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${series.map((s) => `<path d="${linePath(s.values, x, y)}" stroke="${s.color}"/>`).join('')}</svg>`;

  container.innerHTML = `
    <div class="chart is-${kind}">
      <p class="chart-readout"></p>
      <div class="chart-body">
        <div class="chart-scale" aria-hidden="true">${ticks.map((t) => `<span style="top:${y(t)}%">${number(t, tickDigits)}</span>`).join('')}</div>
        <div class="chart-plot" role="slider" tabindex="0" aria-label="${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="${points.length - 1}">
          ${ticks.map((t) => `<i class="chart-gridline" style="top:${y(t)}%"></i>`).join('')}
          ${reference ? `<i class="chart-reference" style="top:${y(reference.value)}%"><b>${escapeHtml(reference.label)}</b></i>` : ''}
          <i class="chart-cursor" hidden></i>
          <div class="chart-marks">${marks}</div>
        </div>
      </div>
      <div class="chart-axis" aria-hidden="true">${points.map((p, i) => (p.tick ? `<span style="left:${x(i)}%"${p.isKey ? ' data-key="1"' : ''}>${escapeHtml(p.tick)}</span>` : '')).join('')}</div>
      <details class="chart-table"><summary>Als Tabelle</summary><div class="chart-table-scroll"></div></details>
    </div>`;

  axisSize?.observe(container.querySelector('.chart-axis'));

  // Die Tabelle entsteht erst beim Aufklappen, bei zehn Tagen hat sie Hunderte Zeilen
  container.querySelector('.chart-table').addEventListener('toggle', (e) => {
    const slot = /** @type {HTMLElement} */ (e.currentTarget).querySelector('.chart-table-scroll');
    if (slot.childElementCount) return;
    slot.innerHTML = `<table>
      <thead><tr><th scope="col">Zeit</th>${series.map((s) => `<th scope="col">${escapeHtml(s.name)}</th>`).join('')}</tr></thead>
      <tbody>${points.map((p, i) => `<tr><th scope="row">${escapeHtml(p.name)}</th>${series.map((s) => `<td>${escapeHtml(text(s.values[i]))}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;
  });

  const plot = /** @type {HTMLElement} */ (container.querySelector('.chart-plot'));
  const cursor = /** @type {HTMLElement} */ (container.querySelector('.chart-cursor'));
  const readout = /** @type {HTMLElement} */ (container.querySelector('.chart-readout'));
  const show = (i, isActive) => {
    const values = series.map((s) => (series.length > 1 ? `${s.name} ${text(s.values[i])}` : text(s.values[i])));
    readout.innerHTML = `<span>${escapeHtml(points[i].name)}</span> ${values.map((v, k) => `<strong>${series.length > 1 ? `<i style="--c:${series[k].color}"></i>` : ''}${escapeHtml(v)}</strong>`).join(' ')}`;
    plot.setAttribute('aria-valuenow', String(i));
    plot.setAttribute('aria-valuetext', `${points[i].name}: ${values.join(', ')}`);
    cursor.style.left = `${x(i)}%`;
    cursor.hidden = !isActive;
  };
  const first = Math.max(0, Math.min(points.length - 1, start));
  bindPointPicker(plot, points.length, { start: first, onPick: (i) => show(i, true), onLeave: () => show(first, false) });
  show(first, false);
}
