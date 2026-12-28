/**
 * BEST WEATHER — Eigene Strecke auf der Wetterkarte
 *
 * Eine im Sport-Bereich geöffnete eigene GPX-Datei erscheint auch hier, und die Karte zeigt sie zuerst ganz. Beispieltouren
 * dienen nur zum Ausprobieren und bleiben weg. Ohne eigene Strecke steht der gewählte Ort in der Mitte.
 */

import { formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';

/** Zoomstufe rund um den gewählten Ort */
export const START_ZOOM = 9;
/** Näher geht die Karte an kurze Strecken nicht heran, sonst fehlt das Wetter ringsum. */
const MAX_ROUTE_ZOOM = 14;
/** Abstand der Strecke zu den Anzeigen am Rand in Bildpunkten */
const MARGIN = 24;
/** So viel Platz in Bildpunkten braucht die Strecke mindestens; sonst liegt sie teils unter der Ortskarte. */
const MIN_SPACE = 140;

const byId = (id) => document.getElementById(id);

let shownTrack = null;
let layer = null;
/** Tour, die mit ✕ ausgeblendet wurde, und Tour, auf die die Karte zuletzt gerichtet war; null steht für den Ort */
let hiddenTourId = null;
let focusedTourId = null;

function visibleTrack() {
  const { track, sampleId, tourId } = state.sports;
  return track && !sampleId && tourId !== hiddenTourId ? track : null;
}

export const isRouteShown = () => Boolean(shownTrack);

/** Zeichnet die eigene Strecke oder nimmt sie weg. */
export function syncRoute() {
  const map = state.map.instance;
  const track = visibleTrack();
  if (!map || track === shownTrack) return;
  shownTrack = track;
  layer?.remove();
  layer = null;
  byId('gpx-active-tour-banner')?.style.setProperty('display', track ? 'flex' : 'none');
  if (!track) return;
  const line = track.points.map((p) => [p.lat, p.lon]);
  layer = L.layerGroup([
    L.polyline(line, { color: '#020617', weight: 6, opacity: 0.75, interactive: false }),
    L.polyline(line, { color: '#00e5ff', weight: 3.5, opacity: 0.95, interactive: false })
  ]).addTo(map);
  byId('gatb-name').textContent = track.name;
  byId('gatb-stats').textContent = [`${formatNumber(track.totalDistanceKm, 1)} km`, track.hasHeights ? `${formatNumber(track.totalAscentM)} Hm` : ''].filter(Boolean).join(', ');
}

/** Rand der Karte, den Menü, Ortskarte und Zeitleiste verdecken. */
function coveredEdges(map) {
  const frame = map.getContainer().getBoundingClientRect();
  const [top, card, dock] = ['.map-top', '.map-left', '.map-dock'].map((s) => document.querySelector(s).getBoundingClientRect());
  const edges = { left: MARGIN, top: top.bottom - frame.top + MARGIN, bottom: frame.bottom - dock.top + MARGIN };
  if (!card.height) return edges;
  // Auf breiten Karten steht die Ortskarte links, auf schmalen unten über der Zeitleiste
  const beside = card.right - frame.left + MARGIN;
  if (frame.width - beside >= frame.width / 2) return { ...edges, left: beside };
  const below = frame.bottom - card.top + MARGIN;
  return frame.height - edges.top - below >= MIN_SPACE ? { ...edges, bottom: below } : edges;
}

/**
 * Richtet die Karte auf eine neu geöffnete Strecke und ohne Strecke wieder auf den Ort. Danach bleibt der Ausschnitt,
 * den jemand selbst gewählt hat. Die Karte muss dafür sichtbar sein und ihre Größe kennen.
 */
export function focusRoute() {
  const map = state.map.instance;
  const tourId = shownTrack ? state.sports.tourId : null;
  if (!map || tourId === focusedTourId) return;
  focusedTourId = tourId;
  if (!shownTrack) {
    map.setView([state.currentLocation.lat, state.currentLocation.lon], START_ZOOM, { animate: false });
    return;
  }
  const { left, top, bottom } = coveredEdges(map);
  map.fitBounds(L.latLngBounds(shownTrack.points.map((p) => [p.lat, p.lon])), {
    paddingTopLeft: [left, top], paddingBottomRight: [MARGIN, bottom], maxZoom: MAX_ROUTE_ZOOM, animate: false
  });
}

export function hideRoute() {
  hiddenTourId = state.sports.tourId;
  syncRoute();
  focusRoute();
}
