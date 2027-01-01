/**
 * BEST WEATHER — Gemeinsamer Zustand der App
 */

import { AlpineStorage } from '../storage.js';
import { validateLocation } from './contracts.js';
import { normalizePollenProfile } from './pollenEngine.js';
import { startPlace } from './startPlace.js';

const savedFavorites = () => AlpineStorage.getFavorites().filter((p) => p?.name && Number.isFinite(p.lat) && Number.isFinite(p.lon)).map(validateLocation);

/** Eigene Allergene; die ersten Versionen kannten nur den Schalter. */
const savedPollenProfile = () => normalizePollenProfile(
  AlpineStorage.safeGetItem('best_weather_pollen_profile_v1', null) || { enabled: AlpineStorage.safeGetItem('best_weather_pollen_enabled', true) }
);

export const state = {
  isOfflineMode: typeof navigator !== 'undefined' && navigator.onLine === false,
  offlineMeta: null,
  lastWeatherLoadedAt: 0,
  previousTab: null,
  currentLocation: startPlace(),
  weatherData: null,
  /** Weitere Angaben der Dienste: Gelände, Föhnhinweis, Lawinenbericht, Schneestationen; `isComplete`, sobald alle geantwortet haben */
  sources: { isComplete: false, terrain: null, foehn: null, bulletin: null, stations: null },
  /** Lage am Ort, aus Vorhersage und `sources` für die aktuelle Uhrzeit berechnet (core/placeWeather.js) */
  microData: null,
  multiModel: null,
  measurement: null,
  rainRadar: null,
  airQuality: null,
  warnings: [],
  errors: {},
  unit: AlpineStorage.safeGetItem('best_weather_unit', null) === 'fahrenheit' ? 'fahrenheit' : 'celsius',
  activeTab: 'tab-overview',
  favorites: savedFavorites(),
  overviewHourlyMode: 'highres',
  daily10DayExpanded: false,
  map: {
    instance: null,
    marker: null,
    inspectorMarker: null,
    inspectedPoint: null,
    activeOverlay: 'precip',
    activeBase: 'osm-dark',
    baseTileLayer: null,
    hillshadeTileLayer: null,
    topReliefLayer: null,
    baseLabelsLayer: null,
    precipPhaseEnabled: true,
    showStratusOverlay: true,
    showLightningOverlay: false,
    legendVisible: false,
    /** @type {import('../features/map/mapTimeline.js').MapFrame[]} */
    unifiedRadarFrames: [],
    radarIndex: 0,
    radarFloatIndex: 0,
    liveRadarIndex: 0,
    radarRafId: null,
    radarPlaying: false,
    /** Zeitraum der Karte in Stunden (features/map/mapRange.js) */
    rangeHours: [3, 12, 48].find((hours) => hours === AlpineStorage.safeGetItem('bw_map_range_hours', 3)) || 3,
    /** Ab Werk aus: Der Nachtschatten macht die Wetterfarben schwerer lesbar */
    solarTransitionEnabled: AlpineStorage.safeGetItem('best_weather_solar_transition', false) === true,
    pollenFilter: 'personal'
  },
  pollenProfile: savedPollenProfile(),
  canvasEngine: null,
  /** Geladene Tour (features/tour/session.js) */
  sports: {
    initialized: false,
    /** Kennung der Beispieltour; null bei eigener GPX-Datei */
    sampleId: null,
    /** Zählt mit jeder geöffneten Tour hoch; bleibt gleich, wenn nur Höhen nachgeladen werden */
    tourId: 0,
    sportType: 'hiking',
    /** Eigenes Tempo je Sportart, ergänzt SPORTS[…].pace aus engines/tour.js */
    paces: {},
    pauseMinutes: 0,
    /** "JJJJ-MM-TT" am Ort der Tour */
    startDate: '',
    startClock: '08:00',
    track: null,
    terrain: null,
    /** Vorhersagepunkte der Strecke mit ihrer Vorhersage */
    places: [],
    bulletin: null,
    snowStations: null,
    radarAt: null,
    /** Ergebnis von computeTour() */
    tour: null,
    /** Amtlicher Lawinenbericht für den Zeitraum der Tour */
    avalanche: null,
    loadState: 'idle',
    error: '',
    positionKm: 0,
    map: null,
    routeLine: null
  }
};
