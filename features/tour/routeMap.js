/**
 * BEST WEATHER — Tour: Strecke auf der Karte mit Wetter an den Stationen
 *
 * Die Karte zeichnet die App selbst: Flächen (topoStyle.js), Gelände (terrainLayer.js), dann Wege und Namen. So bleibt sie in jeder
 * Stufe scharf. Angesehene Kacheln liegen auf dem Gerät (tileBytes.js) und sind auch ohne Empfang da.
 */

import '../../vendor/leaflet/leaflet.js';
import { escapeHtml } from '../../core/domUtils.js';
import { createSlopeLayer, SLOPE_CLASSES } from '../../core/geo/terrainTiles.js';
import { state } from '../../core/state.js';
import { createVectorLayer } from '../map/baseMap.js';
import { clock, temp } from './format.js';
import { currentSport, positionPoint, setPosition } from './session.js';
import { createTopoTerrainLayer } from './terrainLayer.js';
import { topoAreaStyle, topoLineStyle } from './topoStyle.js';

const byId = (id) => document.getElementById(id);
const MAX_ZOOM = 18;
/** Ebenen unter der Strecke, von unten nach oben */
const PANES = { terrain: 210, slopes: 220, lines: 230 };
const LABEL_SIZE = { width: 96, height: 30 };
const isFullscreen = () => Boolean(byId('sports-map-wrapper')?.classList.contains('sports-map-fullscreen'));
const PRIORITY = { start: 0, finish: 1, top: 2, waypoint: 3, pass: 4, between: 5 };

/** Welche Beschriftungen Platz haben: Die wichtigere bleibt, wenn sich zwei überdecken würden. */
function visibleLabels(labels, { width, height } = LABEL_SIZE) {
  const kept = [];
  [...labels].sort((a, b) => a.priority - b.priority).forEach((label) => {
    if (kept.every((k) => Math.abs(k.x - label.x) >= width || Math.abs(k.y - label.y) >= height)) kept.push(label);
  });
  return new Set(kept.map((k) => k.id));
}

/** @type {any[]} */
let labels = [];
let line = null;
let outline = null;
let marker = null;
let slopeLayer = null;

function createMap() {
  const container = byId('sports-map-container');
  if (!container) return null;
  const map = L.map(container, { zoomControl: false, attributionControl: false, minZoom: 4, maxZoom: MAX_ZOOM });
  for (const [name, zIndex] of Object.entries(PANES)) Object.assign(map.createPane(name).style, { zIndex: String(zIndex), pointerEvents: 'none' });
  const onError = (err) => console.warn('[Tour] Karte nicht verfügbar:', err.message);
  createVectorLayer(topoAreaStyle, { pane: 'tilePane', maxZoom: MAX_ZOOM, onError }).addTo(map);
  createTopoTerrainLayer({ pane: 'terrain', maxZoom: MAX_ZOOM }).addTo(map);
  createVectorLayer(topoLineStyle, { pane: 'lines', maxZoom: MAX_ZOOM }).addTo(map);
  map.on('zoomend moveend', arrangeLabels);
  new ResizeObserver(() => requestAnimationFrame(() => map.invalidateSize({ animate: false, pan: false }))).observe(container);
  state.sports.map = map;
  return map;
}

function arrangeLabels() {
  const { map } = state.sports;
  if (!map) return;
  const visible = visibleLabels(labels.map((l, id) => ({ id, priority: l.priority, ...map.latLngToContainerPoint(l.marker.getLatLng()) })));
  labels.forEach((l, id) => { l.marker.getElement()?.classList.toggle('is-hidden', !visible.has(id)); });
}

/** Zeichnet eine neue Strecke und zeigt sie ganz. */
export function renderRoute() {
  const map = state.sports.map || createMap();
  if (!map) return;
  const path = state.sports.track.points.map((p) => [p.lat, p.lon]);
  outline?.remove();
  line?.remove();
  outline = L.polyline(path, { color: '#fff', weight: 7, opacity: 0.95, interactive: false }).addTo(map);
  line = L.polyline(path, { color: '#0b5cff', weight: 4, interactive: false }).addTo(map);
  state.sports.routeLine = line;
  fitRoute();
}

export function fitRoute() {
  const { map } = state.sports;
  if (!map || !line) return;
  map.invalidateSize({ animate: false, pan: false });
  map.fitBounds(line.getBounds(), { padding: [44, 44], animate: false });
}

/** Schilder mit Wetter und Ankunftszeit an den Stationen. */
export function renderStopLabels() {
  const { map, tour } = state.sports;
  if (!map) return;
  labels.forEach((l) => l.marker.remove());
  labels = tour.stops.map((stop) => {
    const { weather, point } = stop;
    const text = weather ? `${weather.icon} ${temp(weather.temp, { withUnit: false })}` : { start: '🟢', finish: '🏁', top: '▲' }[stop.kind] || '•';
    const icon = L.divIcon({
      className: 'tour-label-anchor',
      html: `<span class="tour-label is-${stop.kind}">${escapeHtml(text)} <small>${clock(stop.ms)}</small></span>`,
      iconSize: [0, 0]
    });
    const title = `${stop.label}, ${clock(stop.ms)} Uhr${weather ? `, ${weather.label}, ${temp(weather.temp)}` : ''}`;
    const label = L.marker([point.lat, point.lon], { icon, title, alt: title, zIndexOffset: 1000 - PRIORITY[stop.kind] * 100 }).addTo(map);
    label.on('click', () => setPosition(point.distFromStartKm));
    return { marker: label, priority: PRIORITY[stop.kind] };
  });
  arrangeLabels();
  syncSlopeButton();
}

export function renderMapPosition() {
  const { map } = state.sports;
  const point = positionPoint();
  if (!map || !point) return;
  if (!marker) {
    marker = L.marker([point.lat, point.lon], { icon: L.divIcon({ className: 'tour-position-anchor', html: '<span class="tour-position"></span>', iconSize: [0, 0] }), interactive: false, keyboard: false, zIndexOffset: 2000 });
  }
  marker.setLatLng([point.lat, point.lon]).addTo(map);
  // Beim Ziehen am Profil bleibt die Stelle im Bild
  if (isFullscreen() && !map.getBounds().pad(-0.1).contains([point.lat, point.lon])) map.panTo([point.lat, point.lon], { animate: false });
}

// --- Steile Hänge -------------------------------------------------------------------------------------------

function syncSlopeButton() {
  const button = byId('sports-slope-overlay-btn');
  if (!button) return;
  button.hidden = currentSport().category === 'bike';
  if (button.hidden && slopeLayer) showSlopes(false);
}

export function showSlopes(isOn) {
  const { map } = state.sports;
  if (!map) return;
  slopeLayer?.remove();
  slopeLayer = isOn ? createSlopeLayer(L, { pane: 'slopes' }).addTo(map) : null;
  byId('sports-slope-overlay-btn')?.setAttribute('aria-pressed', String(isOn));
  const legend = byId('sports-slope-legend');
  if (!legend) return;
  legend.hidden = !isOn;
  legend.innerHTML = `${[...SLOPE_CLASSES].reverse().map((c) => `<span><i style="background:rgb(${c.rgb.join(' ')})"></i>${c.label}</span>`).join('')}
    <p>Berechnet aus einem Geländemodell mit etwa 25 m Raster. Kleine Steilstufen fehlen darin. Auch flache Wege können unter Steilhängen liegen.</p>`;
  // Bei weitem Ausschnitt wäre die Neigung zu ungenau, deshalb erscheint sie erst ab Stufe 11
  if (isOn && map.getZoom() < 11) map.setZoom(11);
}

// --- Vollbild ------------------------------------------------------------------------------------------------

let scrollBefore = 0;

function setFullscreen(isOn) {
  const wrapper = byId('sports-map-wrapper');
  if (!wrapper || isFullscreen() === isOn) return;
  if (isOn) scrollBefore = window.scrollY;
  wrapper.classList.toggle('sports-map-fullscreen', isOn);
  document.body.classList.toggle('sports-map-fullscreen-active', isOn);
  if (!isOn) window.scrollTo({ top: scrollBefore, behavior: 'instant' });
  requestAnimationFrame(() => {
    fitRoute();
    (isOn ? byId('sports-map-close-btn') : byId('sports-map-fullscreen-btn'))?.focus({ preventScroll: true });
  });
}

export function setupRouteMap() {
  byId('sports-map-fullscreen-btn')?.addEventListener('click', () => setFullscreen(true));
  byId('sports-map-close-btn')?.addEventListener('click', () => setFullscreen(false));
  byId('sports-slope-overlay-btn')?.addEventListener('click', () => showSlopes(!slopeLayer));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setFullscreen(false); });
}
