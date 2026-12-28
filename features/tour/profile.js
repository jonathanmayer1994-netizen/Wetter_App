/** BEST WEATHER — Tour: Höhenprofil, Steigung und gewählte Stelle */

import { escapeHtml } from '../../core/domUtils.js';
import { bindDrag } from '../../core/dragArea.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { niceTicks } from '../charts.js';
import { metres } from './format.js';
import { positionPoint, setPosition } from './session.js';

const byId = (id) => document.getElementById(id);

/** Abschnitte nach Steigung in Prozent, bei Skitouren nach der Neigung des Hanges in Grad. */
const CLASSES = {
  bike: [{ from: -Infinity, color: 'var(--steep-1)', label: 'unter 6 %' }, { from: 6, color: 'var(--steep-2)', label: '6 bis 10 %' }, { from: 10, color: 'var(--steep-3)', label: 'über 10 %' }],
  mountain: [{ from: -Infinity, color: 'var(--steep-1)', label: 'unter 20 %' }, { from: 20, color: 'var(--steep-2)', label: '20 bis 35 %' }, { from: 35, color: 'var(--steep-3)', label: 'über 35 %' }],
  skitour: [{ from: -Infinity, color: 'var(--steep-1)', label: 'Hang unter 30°' }, { from: 30, color: 'var(--steep-2)', label: '30 bis 35°' }, { from: 35, color: 'var(--steep-3)', label: '35 bis 40°' }, { from: 40, color: 'var(--steep-4)', label: 'über 40°' }]
};
/** Steigungen über mindestens 100 m gemessen, sonst springt die Farbe mit jeder Ungenauigkeit der Datei. */
const GRADE_REACH_KM = 0.05;

/** Steigung in Prozent an jedem Punkt, bergab wie bergauf positiv. */
export function gradesAlong(points) {
  let from = 0;
  let to = 0;
  return points.map((p) => {
    while (points[from].distFromStartKm < p.distFromStartKm - GRADE_REACH_KM) from++;
    while (to < points.length - 1 && points[to].distFromStartKm < p.distFromStartKm + GRADE_REACH_KM) to++;
    const [a, b] = [points[from], points[to]];
    const km = b.distFromStartKm - a.distFromStartKm;
    return km > 0 ? Math.abs((b.ele - a.ele) / (km * 10)) : 0;
  });
}

/** Zusammenhängende Linienstücke je Klasse; benachbarte Stücke teilen sich einen Punkt. */
function pathsByClass(points, classOf, x, y) {
  const paths = [];
  points.forEach((p, i) => {
    if (i === 0) return;
    const k = classOf(i);
    const last = paths[paths.length - 1];
    if (last?.k === k) last.d += `L${x(p)} ${y(p)}`;
    else paths.push({ k, d: `M${x(points[i - 1])} ${y(points[i - 1])}L${x(p)} ${y(p)}` });
  });
  return paths;
}

/** Eine Höhenlinie, die für diese Tour zählt: Gefahrenhöhe des Lawinenberichts oder die Nullgradgrenze. */
function referenceLine() {
  const { tour, avalanche } = state.sports;
  if (tour.sport.category === 'skitour' && finite(avalanche?.criticalElevation)) {
    return { ele: avalanche.criticalElevation, label: `Lawinenbericht: Gefahr vor allem über ${metres(avalanche.criticalElevation)}` };
  }
  const freezing = tour.sport.category === 'bike' ? null : tour.stops.find((s) => s.kind === 'top' || s.index === tour.topIndex)?.weather?.freezingLevel;
  return finite(freezing) ? { ele: freezing, label: `Nullgradgrenze ${metres(Math.round(freezing / 50) * 50)}` } : null;
}

/** Beschriftung der Höhenlinie: Breite in Pixeln, Höhe als Anteil des Bildes. */
const LABEL = { widthPx: 150, height: 0.18 };

/**
 * Platz an der Höhenlinie, an dem die Strecke möglichst wenig durch die Beschriftung läuft.
 * @param {number} width Breite der Beschriftung als Anteil des Bildes
 */
export function findLabelSpot(points, ele, span, width) {
  const total = points[points.length - 1].distFromStartKm;
  const spots = [0, 1, 0.5].flatMap((at) => [false, true].map((isBelow) => ({ at, isBelow })));
  const crossings = ({ at, isBelow }) => points.filter((p) => {
    const share = p.distFromStartKm / total;
    const above = (p.ele - ele) / span;
    const start = at * (1 - width);
    return share >= start && share <= start + width && (isBelow ? above <= 0 && above >= -LABEL.height : above >= 0 && above <= LABEL.height);
  }).length;
  return spots.map((spot) => ({ ...spot, hits: crossings(spot) })).reduce((best, spot) => (spot.hits < best.hits ? spot : best));
}

let shown = null;

export function renderProfile() {
  const box = byId('tour-profile');
  if (!box) return;
  const { track, tour, terrain } = state.sports;
  box.hidden = !track.hasHeights;
  shown = null;
  if (!track.hasHeights) return;
  const { points } = track;
  const total = points[points.length - 1].distFromStartKm;
  const ticks = niceTicks(track.minElevationM, Math.max(track.maxElevationM, track.minElevationM + 100), 3);
  const [low, high] = [ticks[0], ticks[ticks.length - 1]];
  const x = (p) => ((p.distFromStartKm / total) * 1000).toFixed(1);
  const y = (p) => (((high - p.ele) / (high - low)) * 100).toFixed(2);
  const { category } = tour.sport;
  const hasSlopes = category === 'skitour' && terrain?.every((t) => finite(t?.slopeDeg));
  const classes = CLASSES[category === 'skitour' && !hasSlopes ? 'mountain' : category];
  const values = hasSlopes ? terrain.map((t) => t.slopeDeg) : gradesAlong(points);
  const classOf = (i) => classes.findLastIndex((c) => values[i] >= c.from);
  const paths = pathsByClass(points, classOf, x, y);
  const outline = points.map((p) => `${x(p)} ${y(p)}`).join('L');
  const reference = referenceLine();
  const spot = reference && reference.ele > low && reference.ele < high ? findLabelSpot(points, reference.ele, high - low, LABEL.widthPx / Math.max(box.clientWidth, 320)) : null;

  box.innerHTML = `
    <div class="tour-profile-legend">${classes.filter((_, k) => paths.some((p) => p.k === k)).map((c) => `<span><i style="--c:${c.color}"></i>${c.label}</span>`).join('')}</div>
    <div class="tour-profile-body">
      <div class="tour-profile-scale" aria-hidden="true">${ticks.map((t) => `<span style="top:${((high - t) / (high - low)) * 100}%">${formatNumber(t)}</span>`).join('')}</div>
      <div class="tour-profile-plot">
        ${ticks.map((t) => `<i class="tour-profile-line" style="top:${((high - t) / (high - low)) * 100}%"></i>`).join('')}
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          <path class="tour-profile-area" d="M0 100L${outline}L1000 100Z"/>
          ${paths.map((p) => `<path d="${p.d}" stroke="${classes[p.k].color}"/>`).join('')}
        </svg>
        ${spot ? `<i class="tour-profile-reference" style="top:${((high - reference.ele) / (high - low)) * 100}%"><b class="${spot.isBelow ? 'is-below' : ''}" style="--at:${spot.at}">${escapeHtml(reference.label)}</b></i>` : ''}
        <i class="tour-profile-cursor"></i><i class="tour-profile-dot"></i>
      </div>
    </div>`;
  shown = { total, low, high };
  bindDrag(/** @type {HTMLElement} */ (box.querySelector('.tour-profile-plot')), { onMove: (share) => setPosition(share * shown.total) });
  renderProfilePosition();
}

export function renderProfilePosition() {
  const point = positionPoint();
  const box = byId('tour-profile');
  if (!shown || !box || !point) return;
  const left = `${(point.distFromStartKm / shown.total) * 100}%`;
  /** @type {HTMLElement} */ (box.querySelector('.tour-profile-cursor')).style.left = left;
  Object.assign(/** @type {HTMLElement} */ (box.querySelector('.tour-profile-dot')).style, { left, top: `${((shown.high - point.ele) / (shown.high - shown.low)) * 100}%` });
}
