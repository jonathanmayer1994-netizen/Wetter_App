/**
 * BEST WEATHER — Zahlen auf der Karte
 * Werte des Wettermodells genau an seinen Gitterpunkten, nichts dazwischen. Zu dicht liegende Punkte fallen weg.
 */

import { convertTemp } from '../../core/forecastIndex.js';
import { describeDirection } from '../../core/metrics.js';
import { describeThunderstorm } from '../../core/nowcastEngine.js';
import { state } from '../../core/state.js';
import { temperatureColor } from './fieldLayers.js';
import { modelField } from './mapWeather.js';
import { windColor } from './windLayer.js';

const MIN_GAP_X = 88;
const MIN_GAP_Y = 72;
/** Der Punkt des gewählten Ortes bleibt frei, seine Werte stehen auf der Ortskarte. */
const HOME_GAP = 46;

const known = (value) => !Number.isNaN(value);

/** Inhalt der Marke je Wetterebene; null lässt den Punkt weg. */
const CONTENT = {
  temp: (p) => (known(p.temp) ? { value: `${Math.round(convertTemp(p.temp))}°`, note: known(p.elevation) ? `${Math.round(p.elevation)} m` : '', color: temperatureColor(p.temp) } : null),
  wind: (p, isDark) => (known(p.speed) ? {
    value: `${Math.round(p.speed)}`, note: known(p.gusts) ? `Böen ${Math.round(p.gusts)}` : '', color: windColor(p.speed, isDark),
    turn: (Math.atan2(p.u, p.v) * 180) / Math.PI, title: describeDirection((Math.atan2(-p.u, -p.v) * 180) / Math.PI)?.name
  } : null),
  clouds: (p) => (known(p.clouds) ? { value: `${Math.round(p.clouds)} %`, note: '', color: '#e2e8f0' } : null),
  pressure: (p) => (known(p.pressure) ? { value: `${Math.round(p.pressure)}`, note: 'hPa', color: '#93c5fd' } : null)
};

/** Gewitter, die das Modell an einem Punkt erwartet; keine Blitzmessung. */
function stormContent(p) {
  const storm = describeThunderstorm({ weatherCode: p.code, cape: p.cape, gusts: p.gusts, rainRate: p.rate });
  return storm.level >= 2 ? { icon: storm.icon, value: '', note: '', color: '#ef4444' } : null;
}

/** @type {Map<string, { marker: any, html: string }>} */
const shown = new Map();
let shownOn = null;

function htmlOf({ value, note, color, turn, icon }) {
  if (icon) return `<span class="map-value is-storm">${icon}</span>`;
  const arrow = turn === undefined ? '' : `<i style="transform:rotate(${Math.round(turn)}deg)">↑</i>`;
  return `<span class="map-value" style="--mark:${color}"><b>${arrow}${value}</b>${note ? `<small>${note}</small>` : ''}</span>`;
}

export function clearMapLabels() {
  for (const { marker } of shown.values()) marker.remove();
  shown.clear();
}

/** Zeichnet die Marken der gewählten Ebene zum Zeitpunkt neu und behält, was gleich bleibt. */
export function updateMapLabels(overlay, ms, isDark) {
  const map = state.map.instance;
  if (!map) return;
  if (shownOn !== overlay) {
    clearMapLabels();
    shownOn = overlay;
  }
  const hasStorms = overlay === 'lightning' || (overlay === 'precip' && state.map.showLightningOverlay);
  const contentOf = hasStorms ? stormContent : CONTENT[overlay];
  const field = contentOf ? modelField(ms) : null;
  if (!field) {
    clearMapLabels();
    return;
  }

  const { x: width, y: height } = map.getSize();
  const home = state.currentLocation && !hasStorms ? map.latLngToContainerPoint([state.currentLocation.lat, state.currentLocation.lon]) : null;
  const { rows, cols, row0, col0, step, lonStep } = field.lattice;
  // Jeder zweite oder dritte Gitterpunkt genügt, wenn sie auf dem Bildschirm zu dicht liegen
  const at = (r, c) => map.latLngToContainerPoint([(row0 + r) * step, (col0 + c) * lonStep]);
  const [origin, right, up] = [at(0, 0), at(0, 1), at(1, 0)];
  const everyCol = Math.max(1, Math.ceil(MIN_GAP_X / Math.max(1, right.x - origin.x)));
  const everyRow = Math.max(1, Math.ceil(MIN_GAP_Y / Math.max(1, origin.y - up.y)));

  const wanted = new Map();
  for (let r = 0; r < rows; r++) {
    if ((row0 + r) % everyRow !== 0) continue;
    for (let c = 0; c < cols; c++) {
      const point = field.points[r * cols + c];
      if ((col0 + c) % everyCol !== 0 || !point) continue;
      const { x, y } = at(r, c);
      if (x < 18 || y < 18 || x > width - 18 || y > height - 18 || (home && Math.hypot(x - home.x, y - home.y) < HOME_GAP)) continue;
      const content = contentOf(point, isDark);
      if (content) wanted.set(`${step}:${row0 + r}:${col0 + c}`, { lat: point.lat, lon: point.lon, html: htmlOf(content) });
    }
  }
  for (const [key, entry] of shown) {
    if (wanted.has(key)) continue;
    entry.marker.remove();
    shown.delete(key);
  }
  for (const [key, { lat, lon, html }] of wanted) {
    const entry = shown.get(key);
    if (entry?.html === html) continue;
    if (entry) {
      entry.html = html;
      const el = entry.marker.getElement();
      if (el) el.innerHTML = html;
      continue;
    }
    // Nicht anklickbar: Ein Tippen darauf wählt die Stelle der Karte darunter
    const marker = L.marker([lat, lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'map-value-anchor', html, iconSize: [0, 0] }) });
    marker.addTo(map);
    shown.set(key, { marker, html });
  }
}
