/**
 * BEST WEATHER — Anzeigen auf der Karte
 * Ortskarte, antippbarer Punkt, Gewitterhinweis, Menü und Quellenangaben.
 */

import { formatRate } from '../../core/conditions.js';
import { BASE_LAYERS } from '../../core/constants.js';
import { RADAR_ATTRIBUTION } from '../../core/dwdRadar.js';
import { placeOffsetSec } from '../../core/forecastIndex.js';
import { heightFromLoadedTiles, terrainAlong } from '../../core/geo/terrainTiles.js';
import { describeDirection, finite, formatHeight, formatNumber } from '../../core/metrics.js';
import { describeThunderstorm, findThunderstorms } from '../../core/nowcastEngine.js';
import { state } from '../../core/state.js';
import { parseOpenMeteoTimeMs, runningTimeIndex, toLocationClockHM } from '../../core/timeUtils.js';
import { setIconText } from '../../core/uiIcons.js';
import { escapeHtml } from '../../core/domUtils.js';
import { selectExactLocation } from '../search.js';
import { OVERLAYS } from './mapLegend.js';
import { describeFrameTime, formatMapTemp, getActiveInterpolatedRadarSpec } from './mapTimeline.js';
import { mapBounds, modelField, pointWeather } from './mapWeather.js';
import { ModelGrid, usesOwnFiles } from './modelGrid.js';
import { nearestPoint } from './pointGrid.js';
import { PollenGrid, pollenAt } from './pollenGrid.js';
import { ENSEMBLE_RUNS, RainChance } from './rainChance.js';
import { RainField } from './rainField.js';
import { surfaceHeight } from './terrainView.js';

/** Ab dieser Höhe heißt ein angetippter Punkt „Bergpunkt“. */
const MOUNTAIN_FROM_M = 1100;
/** So weit voraus ist die Lage einzelner Schauer nur noch ein Beispiel. Am Radar traf sie ab sechs Stunden kaum noch auf 20 km genau. */
const VAGUE_FROM_MIN = 6 * 60;

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el && el.textContent !== text) el.textContent = text;
};
const setDisplay = (id, display) => byId(id)?.style.setProperty('display', display);
const kmh = (value) => (finite(value) ? `${Math.round(value)} km/h` : '–');

/** „Mein Standort (Kempten)“ wird zu „Kempten“. */
function formatCleanLocationName(loc) {
  const name = String(loc?.name || 'Standort').trim();
  const inner = /^Mein Standort\s*\(([^)]+)\)$/i.exec(name)?.[1];
  return inner ? inner.trim() : (/^Mein Standort$/i.test(name) ? 'Standort' : name);
}

const markIcon = (className, title, size) => L.divIcon({
  className: 'map-mark-anchor', html: `<span class="${className}" title="${escapeHtml(title)}"></span>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2]
});

export const createUserLocationBeaconIcon = (loc) => markIcon(
  'user-location-beacon', formatCleanLocationName(loc) + (finite(loc?.elevation) ? ` (${formatHeight(loc.elevation)})` : ''), 44
);
const createInspectorPinIcon = () => markIcon('map-crosshair', 'Zum Verschieben ziehen', 44);

// --- Menü und Quellen --------------------------------------------------------------------------------------

/** Pflichtangaben der Datenquellen als Links. */
function renderAttributionLinks(el, entries) {
  el.replaceChildren(...entries.flatMap(({ text, url }, i) => {
    const link = Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: text });
    return i ? [document.createTextNode(' · '), link] : [link];
  }));
}

function updateMapAttribution() {
  const el = byId('ms-map-attribution');
  if (!el) return;
  const base = BASE_LAYERS[state.map.activeBase] || BASE_LAYERS['osm-dark'];
  const overlay = state.map.activeOverlay || 'precip';
  const rainSources = overlay === 'precip' ? RainField.sourcesFor(mapBounds()) : [];
  renderAttributionLinks(el, [
    ...base.attribution,
    // Gilt für das Radar und alle Raster des DWD
    ...(overlay === 'precip' || usesOwnFiles(mapBounds()) ? [{ text: RADAR_ATTRIBUTION, url: 'https://www.dwd.de/copyright' }] : []),
    ...(rainSources.includes('geosphere') ? [{ text: 'GeoSphere Austria', url: 'https://data.hub.geosphere.at/dataset/nwp-v2-1h-1km' }] : []),
    { text: 'Open-Meteo', url: 'https://open-meteo.com/' },
    ...(overlay === 'pollen' ? [{ text: 'Pollen: Copernicus CAMS', url: 'https://atmosphere.copernicus.eu/' }] : []),
    { text: 'Terrain Tiles', url: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md' }
  ]);
}

// Die Zahl der Läufe kommt nach dem Kartenbild
RainChance.setOnChange(() => updatePointWeatherCard());

/** Name der gewählten Ebene, Schalter im Menü, Legende und Pollenauswahl. */
export function syncMapHudControls() {
  const { activeOverlay = 'precip', precipPhaseEnabled, showStratusOverlay, showLightningOverlay, legendVisible } = state.map;
  const overlay = OVERLAYS[activeOverlay] || OVERLAYS.precip;
  setIconText(byId('mlp-icon'), overlay.icon);
  setText('mlp-text', overlay.name);
  setText('map-overlay-subtitle', overlay.subtitle);

  const isPrecip = activeOverlay === 'precip';
  document.querySelectorAll('[data-overlay-option]').forEach((/** @type {HTMLElement} */ row) => { row.hidden = !isPrecip; });
  const options = { 'map-option-phase': precipPhaseEnabled !== false, 'map-option-fog': showStratusOverlay !== false, 'map-option-storms': Boolean(showLightningOverlay) };
  for (const [id, isOn] of Object.entries(options)) {
    const input = /** @type {HTMLInputElement | null} */ (byId(id));
    if (input) input.checked = isOn;
  }

  setDisplay('map-legend-card', legendVisible ? '' : 'none');
  byId('fullscreen-map-wrapper')?.classList.toggle('has-legend', Boolean(legendVisible));
  byId('map-legend-toggle-btn')?.setAttribute('aria-pressed', String(Boolean(legendVisible)));
  setDisplay('map-pollen-filter-bar', activeOverlay === 'pollen' && state.pollenProfile.enabled ? 'flex' : 'none');
  updateMapAttribution();
}

// --- Ortskarte ------------------------------------------------------------------------------------------------

/** Wie sicher der Regen einer Vorhersage ist: Zahl der Modellläufe und weiter voraus ein Hinweis. */
function describeCertainty({ place, source, hasRadar }, frame) {
  if (source !== 'model' || (state.map.activeOverlay || 'precip') !== 'precip') return '';
  const runs = hasRadar ? null : RainChance.runsAt(place.lat, place.lon, frame.timestampMs);
  // Sind sich alle Läufe einig, ist hier nichts mehr offen
  const isOpen = frame.minuteOffset >= VAGUE_FROM_MIN && runs !== 0 && runs !== ENSEMBLE_RUNS;
  return [
    runs === null ? '' : ` In ${runs} von ${ENSEMBLE_RUNS} Modellläufen regnet oder schneit es hier in dieser Stunde.`,
    isOpen ? ' Wo genau ein Schauer fällt, ist noch offen.' : ''
  ].join('');
}

/** Sagt in einem Satz, woher die Werte der Ortskarte stammen. */
function describeSource(weather, frame) {
  if (!weather.hasData) return ModelGrid.hasFailed ? 'Das Wettermodell ist gerade nicht erreichbar.' : 'Werte werden geladen …';
  const rest = weather.isTapped ? 'sonst zwischen Modellpunkten gemittelt' : 'sonst Vorhersage';
  if (weather.source === 'measured') {
    const clock = frame.measuredAtMs ? ` um ${toLocationClockHM(frame.measuredAtMs, placeOffsetSec())} Uhr` : '';
    return `Niederschlag vom Radar gemessen${clock}, ${rest}.`;
  }
  if (weather.source === 'nowcast') return `Niederschlag aus der Radar-Vorhersage, ${rest}.`;
  const parts = [weather.hasRadar ? 'letzten Radarbild' : '', weather.cellKm ? `${weather.cellKm}-km-Raster` : ''].filter(Boolean);
  if (parts.length && weather.isTapped) return `Niederschlag aus dem ${parts.join(' und dem ')}, ${rest}.`;
  return weather.isTapped ? 'Zwischen den Modellpunkten gemittelt.' : 'Vorhersage des Wettermodells.';
}

function renderPollenRow({ place, isTapped }, spec) {
  let items = null;
  if (state.pollenProfile.enabled && state.map.activeOverlay === 'pollen') {
    items = pollenAt(PollenGrid.fieldAt(spec.frame.timestampMs, mapBounds()), place.lat, place.lon, state.map.pollenFilter || 'personal', state.pollenProfile);
  } else if (state.pollenProfile.enabled && !isTapped && spec.frame.isLive && state.airQuality?.pollen?.hasData) {
    items = state.airQuality.pollen.selectedItems;
  }
  const active = (items || []).filter((p) => p.level >= 1);
  setDisplay('mpw-pollen-row', items && (active.length || state.map.activeOverlay === 'pollen') ? '' : 'none');
  setText('mpw-pollen-val', active.length ? active.slice(0, 3).map((p) => `${p.name} ${p.label.toLowerCase()}`).join(', ') : 'keine Belastung');
}

/** @type {number | null} */
let needleAngle = null;

/** Bei der Windebene zeigt die Kopfzeile Windrichtung und Tempo statt Wetter und Temperatur. */
function renderWindHead({ wind, gusts, windDeg }) {
  const direction = describeDirection(windDeg);
  setText('mwc-speed-val', finite(wind) ? `${Math.round(wind)}` : '–');
  setText('mpw-condition-label', [finite(gusts) ? `Böen ${kmh(gusts)}` : '', direction && finite(wind) ? `aus ${direction.code}` : ''].filter(Boolean).join(', ') || 'Keine Daten');
  const needle = byId('mwc-needle-wrap');
  if (!needle) return;
  needle.style.visibility = direction && finite(wind) ? '' : 'hidden';
  if (!direction) return;
  // Der Pfeil zeigt, wohin der Wind weht, und dreht sich auf dem kürzeren Weg
  const target = direction.deg + 180;
  const previous = needleAngle ?? target;
  needleAngle = previous + ((((target - previous) % 360) + 540) % 360) - 180;
  needle.style.transform = `rotate(${needleAngle}deg)`;
}
/** Werte des gewählten oder angetippten Punktes zur Zeit der Zeitleiste. */
export function updatePointWeatherCard(spec = getActiveInterpolatedRadarSpec()) {
  const card = byId('map-point-weather-card');
  if (!card || !spec?.frame) return;
  const weather = pointWeather(spec);
  const { place, isTapped } = weather;
  const isWind = state.map.activeOverlay === 'wind';

  card.classList.toggle('is-inspecting', isTapped);
  setDisplay('mpw-inspect-actions', isTapped ? 'flex' : 'none');
  setText('mpw-location-name', formatCleanLocationName(place));
  setDisplay('mpw-condition-icon', isWind ? 'none' : '');
  setDisplay('mpw-temp-val', isWind ? 'none' : '');
  setDisplay('map-wind-compass-widget', isWind ? 'flex' : 'none');
  setIconText(byId('mpw-condition-icon'), weather.icon);
  setText('mpw-temp-val', formatMapTemp(weather.temp));
  if (isWind) renderWindHead(weather);
  else setText('mpw-condition-label', weather.label);

  setText('mpw-rain-val', formatRate(weather.rate));
  setText('mpw-clouds-val', finite(weather.cloudCover) ? `${Math.round(weather.cloudCover)} %` : '–');
  const direction = describeDirection(weather.windDeg);
  setText('mpw-wind-val', `${kmh(weather.wind)}${direction && finite(weather.wind) ? ` ${direction.code}` : ''}`);
  setText('mpw-gust-val', kmh(weather.gusts));
  setText('mpw-elevation-chip', formatHeight(weather.elevation) || '–');
  setText('mpw-source-val', describeSource(weather, spec.frame) + describeCertainty(weather, spec.frame));
  renderPollenRow(weather, spec);
}

// --- Punkt antippen -----------------------------------------------------------------------------------------------

/** Höhe über dem Meer in ganzen Metern; das Geländemodell enthält auch den Meeresboden. */
function placeHeight(lat, lon, terrain) {
  const field = modelField(Date.now());
  const height = surfaceHeight(terrain ?? NaN, (field && nearestPoint(field, lat, lon)?.elevation) ?? NaN);
  return Number.isNaN(height) ? null : Math.round(height);
}
const roughHeight = (lat, lon) => placeHeight(lat, lon, heightFromLoadedTiles(lat, lon));

function setInspectedPoint(lat, lon, elevation) {
  const isMountain = elevation >= MOUNTAIN_FROM_M;
  state.map.inspectedPoint = { lat, lon, name: isMountain ? 'Bergpunkt' : 'Kartenpunkt', elevation, isMountain, isMapPoint: true };
  updatePointWeatherCard();
}

/** Zeigt die Werte einer Kartenstelle, ohne den gewählten Ort zu wechseln. */
export function inspectMapPoint(lat, lon, { pan = false } = {}) {
  const map = state.map.instance;
  if (!map || !finite(lat) || !finite(lon)) return;
  setInspectedPoint(lat, lon, roughHeight(lat, lon));
  refineHeight(lat, lon);

  if (!state.map.inspectorMarker) {
    const marker = L.marker([lat, lon], { icon: createInspectorPinIcon(), draggable: true, zIndexOffset: 3200, alt: 'Ausgewählter Kartenpunkt' });
    marker.on('drag', () => {
      const pos = marker.getLatLng();
      setInspectedPoint(pos.lat, pos.lng, roughHeight(pos.lat, pos.lng));
    });
    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      refineHeight(pos.lat, pos.lng);
    });
    state.map.inspectorMarker = marker;
  }
  state.map.inspectorMarker.setLatLng([lat, lon]).addTo(map);
  if (pan) map.panTo([lat, lon], { animate: true });
  setPointCardCollapsed(false);
}

/** Holt die genaue Höhe nach; die Kacheln des Ausschnitts sind je nach Zoom gröber. */
async function refineHeight(lat, lon) {
  const [exact] = await terrainAlong([{ lat, lon }]).catch(() => [null]);
  const point = state.map.inspectedPoint;
  if (finite(exact?.elevation) && point?.lat === lat && point.lon === lon) setInspectedPoint(lat, lon, placeHeight(lat, lon, exact.elevation));
}

export function clearInspectedMapPoint() {
  state.map.inspectedPoint = null;
  state.map.inspectorMarker?.remove();
  updatePointWeatherCard();
}

/** Übernimmt den angetippten Punkt als Ort der ganzen App. */
export function promoteInspectedPointToPrimary() {
  const point = state.map.inspectedPoint;
  if (!point) return;
  clearInspectedMapPoint();
  const height = formatHeight(point.elevation);
  selectExactLocation({ ...point, name: height ? `${point.name} (${height})` : point.name, country: '' });
}

/** Klappt die Einzelheiten der Ortskarte ein oder aus. */
export function setPointCardCollapsed(isCollapsed) {
  byId('map-point-weather-card')?.classList.toggle('collapsed', isCollapsed);
  byId('mpw-mobile-toggle-btn')?.setAttribute('aria-expanded', String(!isCollapsed));
}

// --- Gewitter ------------------------------------------------------------------------------------------------------

const STORM_ADVICE = [
  'Bei Donner immer sofort Schutz suchen.',
  'Himmel und amtliche Warnungen im Blick behalten.',
  'Rechtzeitig Schutz einplanen. Grate, Gipfel und Klettersteige meiden.',
  'Touren verschieben. Grate, Gipfel, Klettersteige und freie Flächen meiden.'
];

/** Uhrzeiten einer Spanne; beginnt sie nicht am Tag der Zeitleiste, steht der Tag dabei. */
function spanText(startMs, endMs, frame) {
  const [from, to, shown] = [startMs, endMs, frame.timestampMs].map((ms) => describeFrameTime({ timestampMs: ms, minuteOffset: 0 }));
  return `${from.dateKey === shown.dateKey ? '' : `${from.day}, `}${from.clock} bis ${to.clock} Uhr`;
}

/** Gewitter am gewählten Ort in den zwölf Stunden ab der Zeit der Leiste, am angetippten Punkt genau zu dieser Zeit. */
function describeStorms(spec) {
  const tapped = state.map.inspectedPoint;
  const ms = spec.frame.timestampMs;
  if (tapped) {
    const field = modelField(ms);
    const p = field && nearestPoint(field, tapped.lat, tapped.lon);
    if (!p) return null;
    const storm = describeThunderstorm({ weatherCode: p.code, cape: p.cape, gusts: p.gusts, rainRate: p.rate });
    return { storm, when: describeFrameTime(spec.frame).clock + ' Uhr', cape: p.cape };
  }
  const { hourly, utc_offset_seconds: offset } = state.weatherData || {};
  if (!hourly?.time) return null;
  const from = runningTimeIndex(hourly.time, offset, ms);
  if (from < 0) return null;
  const found = findThunderstorms(hourly, from, 12);
  const last = Math.min(hourly.time.length - 1, from + 12);
  const timeMs = (i) => parseOpenMeteoTimeMs(hourly.time[i], offset);
  const highestCape = (i, k) => Math.max(0, ...(hourly.cape?.slice(i, k + 1).filter(finite) || []));
  if (!found) return { storm: describeThunderstorm({}), when: spanText(ms, timeMs(last), spec.frame), cape: highestCape(from, last) };
  const end = Math.min(hourly.time.length - 1, found.end + 1);
  return { storm: found.peak, when: spanText(timeMs(found.start), timeMs(end), spec.frame), cape: highestCape(found.start, end) };
}

export function updateThunderstormAlertBox(spec, overlay) {
  const box = byId('thunderstorm-alert-box');
  if (!box) return;
  const isStormView = overlay === 'lightning' || Boolean(state.map.showLightningOverlay);
  const info = isStormView && !state.map._thunderAlertDismissed ? describeStorms(spec) : null;
  box.style.display = info && (info.storm.level > 0 || overlay === 'lightning') ? '' : 'none';
  if (!info) return;
  box.dataset.level = String(info.storm.level);
  setText('tab-threat-level', info.storm.level ? info.storm.label : 'Kein Gewitter in Sicht');
  setText('tab-when-val', `${info.when} laut Wettermodell${finite(info.cape) ? `, CAPE\u00a0${formatNumber(Math.round(info.cape))}\u00a0J/kg` : ''}`);
  setText('tab-advice', STORM_ADVICE[info.storm.level]);
}
