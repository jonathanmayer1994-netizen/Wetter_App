/**
 * BEST WEATHER — Kleines Balkendiagramm des Regenverlaufs
 *
 * Eine schmale Zeile mit den Regenraten der nächsten zwei Stunden. Zeiger, Finger und Pfeiltasten öffnen
 * darüber ein Feld mit Uhrzeit, Niederschlag und Herkunft des Abschnitts. Das Feld liegt über dem Text,
 * damit die Karte klein bleibt und nichts springt.
 */

import { describeConditions, formatRate, WET_RATE, weatherAt } from '../core/conditions.js';
import { escapeHtml } from '../core/domUtils.js';
import { finite } from '../core/metrics.js';
import { toLocationClockHM } from '../core/timeUtils.js';
import { bindPointPicker } from './charts.js';

const MINUTE = 60 * 1000;
/** Halbe Länge eines Abschnitts im 15-Minuten-Raster des Modells; `ms` ist dort die Mitte. */
const HALF_QUARTER_MS = 7.5 * MINUTE;
/** So viel mm/h zeigt die Achse mindestens, damit schwacher Regen auch schwach aussieht. */
const MIN_AXIS_RATE = 2.5;
/** Kleinste Balkenhöhe in Prozent: Auch 0,1 mm/h bleibt in der schmalen Zeile sichtbar. */
const MIN_BAR_HEIGHT = 15;

/** Zeitpunkt des offenen Feldes */
let openMs = /** @type {number | null} */ (null);
let closeOpen = () => {};

/**
 * @typedef {{ ms: number, rate: number | null, isForecast?: boolean }} RainStep
 * @typedef {{ steps: RainStep[], source: string, weather: any, nowMs: number, offset: number }} RainChartData
 *   source: 'radar' oder 'model'; offset: Abstand der Ortszeit zu UTC in Sekunden
 */

function describeDistance(ms, nowMs) {
  const minutes = Math.round((ms - nowMs) / MINUTE);
  if (Math.abs(minutes) < 3) return 'jetzt';
  const total = Math.abs(minutes);
  const span = [total >= 60 ? `${Math.floor(total / 60)} h` : '', total % 60 ? `${total % 60} min` : ''].filter(Boolean).join(' ');
  return minutes > 0 ? `in ${span}` : `vor ${span}`;
}

/**
 * Alle Angaben zu einem Abschnitt als Text.
 * @param {RainStep} step
 * @param {Omit<RainChartData, 'steps'>} data
 */
export function describeRainStep(step, { source, weather, nowMs, offset }) {
  const clock = (ms) => toLocationClockHM(ms, offset);
  const isRadar = source === 'radar';
  const startMs = isRadar ? step.ms : step.ms - HALF_QUARTER_MS;
  const time = isRadar ? `${clock(startMs)} Uhr` : `${clock(startMs)} bis ${clock(step.ms + HALF_QUARTER_MS)} Uhr`;
  const distance = describeDistance(isRadar ? startMs : Math.max(startMs, nowMs), nowMs);
  const origin = isRadar ? (step.isForecast ? 'Radar-Vorhersage' : 'Radar-Messung') : 'Wettermodell';
  if (!finite(step.rate)) return { time, distance, origin, icon: '', label: 'Keine Angabe', rate: '–' };
  if (step.rate < WET_RATE) return { time, distance, origin, icon: '', label: 'Kein Niederschlag', rate: formatRate(0) };
  const { icon, label } = describeConditions(weatherAt(weather, step.ms, step.rate, nowMs) || { code: null, rate: step.rate });
  return { time, distance, origin, icon, label, rate: formatRate(step.rate) };
}

function bars(steps) {
  const top = Math.max(MIN_AXIS_RATE, ...steps.map((s) => s.rate || 0));
  const width = 100 / steps.length;
  return steps.map((s, i) => {
    if (!(s.rate >= WET_RATE)) return '';
    const height = Math.max(MIN_BAR_HEIGHT, (s.rate / top) * 100);
    return `<rect x="${((i + 0.1) * width).toFixed(2)}" y="${(100 - height).toFixed(1)}" width="${(width * 0.8).toFixed(2)}" height="${height.toFixed(1)}"/>`;
  }).join('');
}

/** Auswahl und Fokus vor dem Neuzeichnen merken: Frische Radarwerte sollen das offene Feld nicht schließen. */
export const rememberRainChart = () => ({ ms: openMs, hasFocus: Boolean(document.activeElement?.matches('.rain-chart-plot')) });

/**
 * Zeichnet das Diagramm in `container`.
 * @param {HTMLElement} container
 * @param {RainChartData & { endLabel: string, kept: ReturnType<typeof rememberRainChart> }} data
 */
export function renderRainChart(container, { steps, endLabel, kept, ...data }) {
  const texts = steps.map((s) => describeRainStep(s, data));
  container.innerHTML = `
    <span aria-hidden="true">jetzt</span>
    <div class="rain-chart-plot" role="slider" tabindex="0" aria-label="Regenverlauf der nächsten zwei Stunden" aria-valuemin="0" aria-valuemax="${steps.length - 1}">
      <i class="rain-chart-cursor" style="width:${100 / steps.length}%" hidden></i>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${bars(steps)}</svg>
    </div>
    <span aria-hidden="true">${endLabel}</span>
    <div class="rain-chart-tip" aria-hidden="true" hidden></div>
    <div class="visually-hidden"><table>
      <thead><tr><th scope="col">Zeit</th><th scope="col">Wetter</th><th scope="col">Menge</th></tr></thead>
      <tbody>${texts.map((t) => `<tr><th scope="row">${t.time}</th><td>${escapeHtml(t.label)}</td><td>${t.rate}</td></tr>`).join('')}</tbody>
    </table></div>`;

  const [plot, cursor, tip] = ['.rain-chart-plot', '.rain-chart-cursor', '.rain-chart-tip']
    .map((s) => /** @type {HTMLElement} */ (container.querySelector(s)));

  const describe = (i) => {
    const t = texts[i];
    plot.setAttribute('aria-valuenow', String(i));
    plot.setAttribute('aria-valuetext', `${t.time}, ${t.distance}: ${t.label}, ${t.rate}, ${t.origin}`);
    return t;
  };
  const show = (i) => {
    const t = describe(i);
    openMs = steps[i].ms;
    tip.innerHTML = `<span><strong>${t.time}</strong> · ${t.distance}</span>
      <span class="rain-chart-tip-value">${t.icon ? `<span>${t.icon}</span>` : ''}<span>${escapeHtml(t.label)}</span> <strong>${t.rate}</strong></span>
      <small>${t.origin}</small>`;
    cursor.style.left = `${(i / steps.length) * 100}%`;
    cursor.hidden = tip.hidden = false;
    // Mittig über dem Balken, am Rand aber nie über die Karte hinaus
    const [box, area] = [container.getBoundingClientRect(), plot.getBoundingClientRect()];
    const center = area.left - box.left + ((i + 0.5) / steps.length) * area.width;
    tip.style.left = `${Math.max(0, Math.min(box.width - tip.offsetWidth, center - tip.offsetWidth / 2))}px`;
  };
  const hide = () => {
    openMs = null;
    cursor.hidden = tip.hidden = true;
  };
  closeOpen = hide;

  const keptIndex = steps.findIndex((s) => s.ms === kept.ms);
  const start = Math.max(0, keptIndex);
  bindPointPicker(plot, steps.length, { start, onPick: show, onLeave: hide });
  plot.addEventListener('focus', () => { if (tip.hidden && plot.matches(':focus-visible')) show(start); });
  plot.addEventListener('blur', hide);
  // Wird aus der Berührung ein Scrollen, soll das Feld nicht stehen bleiben
  plot.addEventListener('pointercancel', hide);
  plot.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  hide();
  describe(start);
  if (kept.hasFocus) plot.focus({ preventScroll: true });
  if (keptIndex >= 0) show(keptIndex);
}

/** Nach einer Berührung bleibt das Feld offen, bis daneben getippt wird, mit der Maus, bis sie woanders ist. */
export function setupRainChart() {
  const closeOutside = (e) => {
    if (openMs !== null && !/** @type {Element} */ (e.target).closest?.('.rain-chart-plot')) closeOpen();
  };
  document.addEventListener('pointerdown', closeOutside);
  // Wird das Diagramm unter dem Zeiger neu gezeichnet, meldet Safari sein Verlassen nicht
  document.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') closeOutside(e); });
}
