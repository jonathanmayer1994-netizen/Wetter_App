/**
 * BEST WEATHER — Geladene Tour: Strecke, Wetter und Einstellungen
 *
 * Jede Änderung läuft denselben Weg: Werte in state.sports ändern, neu rechnen, alle Ansichten benachrichtigen.
 */

import { calculateHaversineDistanceKm, formatTemp } from '../../core/domUtils.js';
import { fetchForecast, FORECAST_TTL_MS } from '../../core/forecast.js';
import { terrainAlong } from '../../core/geo/terrainTiles.js';
import { fetchRainRadar, radarRateAt } from '../../core/rainRadar.js';
import { state } from '../../core/state.js';
import { addCalendarDays, toLocationDateKey } from '../../core/timeUtils.js';
import { getSampleTour, SAMPLE_TOURS } from '../../data/sample-tours.js';
import { buildAvalancheReport, fetchAvalancheBulletin, fetchSnowStations } from '../../engines/avalanche.js';
import { parseGpx, withTerrainHeights } from '../../engines/gpx.js';
import { computeTour, forecastPoints, paceFor, SPORTS } from '../../engines/tour.js';
import { AlpineStorage } from '../../storage.js';

const SETTINGS_KEY = 'bw_tour_settings';
const FIRST_SAMPLE = 'gruenten-kammeregg';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Darunter gibt es weder Lawinenberichte noch Schneestationen, die zur Tour passen. */
const ALPINE_FROM_M = 800;
const WORKER_TIMEOUT_MS = 8000;

const tourState = state.sports;
export const currentSport = () => SPORTS[tourState.sportType];
export const currentPace = () => paceFor(tourState.sportType, tourState.paces[tourState.sportType]);

// --- Benachrichtigung ------------------------------------------------------------------------------------

/** @typedef {'track' | 'tour' | 'position' | 'error'} TourChange */
/** @type {Set<(change: TourChange) => void>} */
const listeners = new Set();
/** Ruft `listener` bei jeder Änderung auf: neue Strecke, neu gerechnet, andere Stelle auf der Strecke, Lesefehler. */
export function onTourChange(listener) {
  listeners.add(listener);
}
const notify = (/** @type {TourChange} */ change) => listeners.forEach((listener) => listener(change));

// --- Einstellungen ----------------------------------------------------------------------------------------

const deviceToday = (nowMs = Date.now()) => toLocationDateKey(nowMs, -new Date(nowMs).getTimezoneOffset() * 60);

/** Heute, nach 10 Uhr morgen: Dann ist der übliche Start um 8 Uhr schon vorbei. */
function defaultStartDate() {
  const today = deviceToday();
  return new Date().getHours() >= 10 ? addCalendarDays(today, 1) : today;
}

/** Selbst gewählte Sportart. Beispieltouren bringen ihre eigene mit und ändern sie nicht. */
let ownSport = tourState.sportType;

export function loadTourSettings() {
  const saved = AlpineStorage.safeGetItem(SETTINGS_KEY, null) || {};
  if (SPORTS[saved.sportType]) ownSport = saved.sportType;
  tourState.sportType = ownSport;
  if (saved.paces && typeof saved.paces === 'object') tourState.paces = saved.paces;
  if (Number.isFinite(saved.pauseMinutes)) tourState.pauseMinutes = saved.pauseMinutes;
  if (/^\d{2}:\d{2}$/.test(saved.startClock)) tourState.startClock = saved.startClock;
  tourState.startDate = saved.startDate >= deviceToday() ? saved.startDate : defaultStartDate();
}

function saveTourSettings() {
  const { paces, pauseMinutes, startDate, startClock } = tourState;
  AlpineStorage.safeSetItem(SETTINGS_KEY, { sportType: ownSport, paces, pauseMinutes, startDate, startClock });
}

let pendingRecompute = 0;
/** Übernimmt neue Einstellungen, speichert sie und rechnet höchstens einmal je Bild neu. */
export function updateTour(changes) {
  const before = currentSport().category;
  if (changes.sportType) ownSport = changes.sportType;
  Object.assign(tourState, changes);
  saveTourSettings();
  if (currentSport().category !== before && tourState.track) {
    recompute();
    loadConditions();
    return;
  }
  if (!pendingRecompute) {
    pendingRecompute = requestAnimationFrame(() => {
      pendingRecompute = 0;
      recompute();
      loadRadar();
    });
  }
}

export function setPace(changes) {
  updateTour({ paces: { ...tourState.paces, [tourState.sportType]: { ...currentPace(), ...changes } } });
}

// --- Rechnen ----------------------------------------------------------------------------------------------

const highestPoint = (track) => (track.hasHeights ? track.points.reduce((a, b) => (b.ele > a.ele ? b : a)) : track.points[0]);
const isAlpineTour = (track) => currentSport().category !== 'bike' && track.hasHeights && track.maxElevationM >= ALPINE_FROM_M;

export function recompute() {
  const { track, sportType, pauseMinutes, startDate, startClock, places, bulletin, terrain, radarAt } = tourState;
  if (!track) return;
  const tour = computeTour({
    track, sportType, pace: currentPace(), pauseMinutes, startDate, startClock, places, bulletin, terrain, radarAt,
    formatTemp: (celsius) => formatTemp(celsius, { unit: state.unit })
  });
  tourState.tour = tour;
  const top = highestPoint(track);
  tourState.avalanche = isAlpineTour(track) ? buildAvalancheReport({ lat: top.lat, lon: top.lon, bulletin, startMs: tour.startMs, endMs: tour.endMs }) : null;
  tourState.positionKm = Math.min(tourState.positionKm, track.totalDistanceKm);
  notify('tour');
}

export function setPosition(km) {
  if (!tourState.track) return;
  tourState.positionKm = Math.max(0, Math.min(tourState.track.points[tourState.track.points.length - 1].distFromStartKm, km));
  notify('position');
}

/** Streckenpunkt an der gewählten Stelle mit Ankunftszeit. */
export function positionPoint() {
  const { tour, positionKm } = tourState;
  if (!tour) return null;
  return tour.points.reduce((best, p) => (Math.abs(p.distFromStartKm - positionKm) < Math.abs(best.distFromStartKm - positionKm) ? p : best));
}

// --- Datei lesen ------------------------------------------------------------------------------------------

/** @type {Worker | null} */
let worker = null;
let nextReadId = 0;
/** @type {Map<number, { resolve: (track: any) => void, reject: (err: Error) => void }>} */
const reads = new Map();

function startWorker() {
  worker = new Worker(new URL('../../gpx.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: { id, track, error } }) => {
    const read = reads.get(id);
    reads.delete(id);
    if (error) read?.reject(Object.assign(new Error(error), { isReadable: true }));
    else read?.resolve(track);
  };
  worker.onerror = () => {
    reads.forEach((read) => read.reject(new Error('Worker nicht verfügbar')));
    reads.clear();
    worker?.terminate();
    worker = null;
  };
}

/** Liest die Datei im Hintergrund, ohne Worker im Hauptthread. */
async function readGpx(xml, fallbackName) {
  try {
    if (!worker) startWorker();
    const id = ++nextReadId;
    return await new Promise((resolve, reject) => {
      reads.set(id, { resolve, reject });
      setTimeout(() => {
        if (reads.delete(id)) reject(new Error('Worker antwortet nicht'));
      }, WORKER_TIMEOUT_MS);
      worker.postMessage({ id, xml, fallbackName });
    });
  } catch (err) {
    if (err.isReadable) throw err;
    return parseGpx(xml, { fallbackName });
  }
}

// --- Tour öffnen ------------------------------------------------------------------------------------------

let requestId = 0;
let loadId = 0;

async function openTour({ xml, fallbackName = '', name = '', region = '', sampleId = null, sportType = null, isSaved = false }) {
  const request = ++requestId;
  loadId++;
  let track;
  try {
    track = await readGpx(xml, fallbackName);
  } catch (err) {
    if (request !== requestId) return false;
    tourState.error = err.message;
    notify('error');
    return false;
  }
  if (request !== requestId) return false;
  Object.assign(tourState, {
    sampleId, tourId: request, track: { ...track, name: name || track.name || 'Eigene Tour', region }, terrain: null, places: [], bulletin: null, snowStations: null,
    radarAt: null, positionKm: 0, error: '', loadState: 'loading'
  });
  if (SPORTS[sportType] && !sampleId) ownSport = sportType;
  tourState.sportType = sampleId && SPORTS[sportType] ? sportType : ownSport;
  saveTourSettings();
  if (!isSaved) AlpineStorage.saveTour({ gpxXml: sampleId ? '' : xml, sampleId, tourName: tourState.track.name });
  recompute();
  notify('track');
  await loadConditions();
  return true;
}

export async function openSampleTour(id) {
  const { xml, name, region, sportType } = getSampleTour(id);
  return openTour({ xml, name, region, sportType, sampleId: id });
}

/** Eine eigene Datei; nennt sie die Sportart, wird sie übernommen, sonst gilt die zuletzt gewählte. */
export async function openGpxFile(/** @type {File} */ file) {
  const xml = await file.text();
  return openTour({ xml, fallbackName: file.name.replace(/\.gpx$/i, ''), sportType: sportFromGpx(xml) });
}

export function sportFromGpx(xml) {
  const type = /<type>\s*([^<]+?)\s*<\/type>/i.exec(xml)?.[1].toLowerCase() || '';
  if (/ski/.test(type)) return 'ski_touring';
  if (/run|lauf/.test(type)) return 'trailrun';
  if (/e-?bik|ebike/.test(type)) return 'e_bike';
  if (/mountain.?bik|mtb|gravel/.test(type)) return 'gravel_mtb';
  if (/cycl|bik|rad/.test(type)) return 'road_bike';
  return /hik|walk|wander/.test(type) ? 'hiking' : null;
}

/** Zuletzt geöffnete Tour, beim ersten Mal eine Beispieltour. */
export async function restoreTour() {
  const saved = await AlpineStorage.getTour();
  if (saved?.gpxXml && await openTour({ xml: saved.gpxXml, name: saved.tourName, isSaved: true })) return;
  await openSampleTour(SAMPLE_TOURS[saved?.sampleId] ? saved.sampleId : FIRST_SAMPLE);
}

// --- Wetter und Lawinenbericht -----------------------------------------------------------------------------

/** Lädt alles, was die Tour braucht. Fehlt ein Teil, bleibt er leer. */
async function loadConditions({ forceRefresh = false } = {}) {
  const load = ++loadId;
  const isCurrent = () => load === loadId;
  const isSkitour = currentSport().category === 'skitour';
  tourState.loadState = 'loading';

  if ((!tourState.track.hasHeights || isSkitour) && !tourState.terrain) {
    const terrain = await terrainAlong(tourState.track.points);
    if (!isCurrent()) return;
    const hadHeights = tourState.track.hasHeights;
    tourState.terrain = terrain;
    tourState.track = withTerrainHeights(tourState.track, terrain);
    recompute();
    if (!hadHeights) notify('track');
  }

  const { track } = tourState;
  const top = highestPoint(track);
  const orNull = (promise) => promise.catch((err) => {
    console.warn('[Tour]', err?.message || err);
    return null;
  });
  const [places, bulletin, snowStations] = await Promise.all([
    Promise.all(forecastPoints(track).map(async (point) => ({ ...point, forecast: await orNull(fetchForecast(point, { isTour: true, forceRefresh })) }))),
    isAlpineTour(track) ? orNull(fetchAvalancheBulletin(top.lat, top.lon, { forceRefresh })) : null,
    isSkitour && track.hasHeights ? orNull(fetchSnowStations(top.lat, top.lon, { topElevation: top.ele })) : null
  ]);
  if (!isCurrent()) return;
  Object.assign(tourState, { places, bulletin, snowStations, loadState: places.some((p) => p.forecast) ? 'ready' : 'failed' });
  recompute();
  await loadRadar();
}

/** Lädt neu, wenn die Vorhersage der Tour veraltet ist, etwa nach längerer Zeit im Hintergrund. */
export function refreshTourIfOld() {
  const { tour, loadState } = tourState;
  if (!tour || loadState === 'loading') return;
  if (!tour.fetchedAt || tour.isStale || Date.now() - tour.fetchedAt > FORECAST_TTL_MS) loadConditions();
  else loadRadar();
}

const RADAR_REACH_MS = 2 * HOUR;
const RADAR_POINTS = 8;
const RADAR_REACH_KM = 4;
let radarKey = '';

/** Regenradar an den Stellen, die in den nächsten zwei Stunden erreicht werden. */
async function loadRadar() {
  const { tour } = tourState;
  const nowMs = Date.now();
  const isSoon = tour && tour.startMs < nowMs + RADAR_REACH_MS && tour.endMs > nowMs;
  const key = isSoon ? `${requestId}|${tour.startMs}|${tour.endMs}|${Math.floor(nowMs / (5 * MINUTE))}` : '';
  if (key === radarKey) return;
  radarKey = key;
  if (!isSoon) {
    if (tourState.radarAt) {
      tourState.radarAt = null;
      recompute();
    }
    return;
  }
  const reached = tour.points.filter((p) => p.arrivalMs >= nowMs - 10 * MINUTE && p.arrivalMs <= nowMs + RADAR_REACH_MS);
  const step = Math.max(1, Math.ceil(reached.length / RADAR_POINTS));
  const known = (await Promise.all(reached.filter((_, i) => i % step === 0)
    .map(async (p) => ({ lat: p.lat, lon: p.lon, radar: await fetchRainRadar(p).catch(() => null) })))).filter((p) => p.radar);
  if (key !== radarKey || (!known.length && !tourState.radarAt)) return;
  tourState.radarAt = known.length ? (lat, lon, ms) => {
    const near = known.map((p) => ({ radar: p.radar, km: calculateHaversineDistanceKm(lat, lon, p.lat, p.lon) })).reduce((a, b) => (b.km < a.km ? b : a));
    return near.km <= RADAR_REACH_KM ? radarRateAt(near.radar, ms) : null;
  } : null;
  recompute();
}
