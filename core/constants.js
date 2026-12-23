/**
 * BEST WEATHER — Core Constants & Tables
 */

export const DEFAULT_FALLBACK_LOCATION = {
  name: 'Kempten (Allgäu)',
  lat: 47.7267,
  lon: 10.3168,
  elevation: 674,
  country: 'Deutschland',
  isMountain: false
};

export const OFFICIAL_KNOWN_ELEVATIONS = {
  // Hochalpine Berggipfel
  'matterhorn': { elevation: 4478, isMountain: true, country: 'Schweiz' },
  'zugspitze': { elevation: 2962, isMountain: true, country: 'Deutschland' },
  'mont blanc': { elevation: 4808, isMountain: true, country: 'Frankreich' },
  'großglockner': { elevation: 3798, isMountain: true, country: 'Österreich' },
  'grossglockner': { elevation: 3798, isMountain: true, country: 'Österreich' },
  'ortler': { elevation: 3905, isMountain: true, country: 'Italien' },
  'wildspitze': { elevation: 3768, isMountain: true, country: 'Österreich' },
  'watzmann': { elevation: 2713, isMountain: true, country: 'Deutschland' },
  'feldberg': { elevation: 1493, isMountain: true, country: 'Deutschland' },
  'brocken': { elevation: 1141, isMountain: true, country: 'Deutschland' },
  'nebelhorn': { elevation: 2224, isMountain: true, country: 'Deutschland' },
  'gruenten': { elevation: 1738, isMountain: true, country: 'Deutschland' },
  'grünten': { elevation: 1738, isMountain: true, country: 'Deutschland' },

  // Städte & Flachland
  'münchen': { elevation: 520, isMountain: false, country: 'Deutschland' },
  'munich': { elevation: 520, isMountain: false, country: 'Deutschland' },
  'berlin': { elevation: 34, isMountain: false, country: 'Deutschland' },
  'hamburg': { elevation: 6, isMountain: false, country: 'Deutschland' },
  'köln': { elevation: 53, isMountain: false, country: 'Deutschland' },
  'frankfurt am main': { elevation: 112, isMountain: false, country: 'Deutschland' },
  'frankfurt': { elevation: 112, isMountain: false, country: 'Deutschland' },
  'stuttgart': { elevation: 247, isMountain: false, country: 'Deutschland' },
  'düsseldorf': { elevation: 38, isMountain: false, country: 'Deutschland' },
  'leipzig': { elevation: 113, isMountain: false, country: 'Deutschland' },
  'dresden': { elevation: 113, isMountain: false, country: 'Deutschland' },
  'nürnberg': { elevation: 309, isMountain: false, country: 'Deutschland' },
  'wien': { elevation: 171, isMountain: false, country: 'Österreich' },
  'vienna': { elevation: 171, isMountain: false, country: 'Österreich' },
  'salzburg': { elevation: 424, isMountain: false, country: 'Österreich' },
  'innsbruck': { elevation: 574, isMountain: false, country: 'Österreich' },
  'graz': { elevation: 353, isMountain: false, country: 'Österreich' },
  'linz': { elevation: 266, isMountain: false, country: 'Österreich' },
  'klagenfurt': { elevation: 446, isMountain: false, country: 'Österreich' },
  'zürich': { elevation: 408, isMountain: false, country: 'Schweiz' },
  'zurich': { elevation: 408, isMountain: false, country: 'Schweiz' },
  'genf': { elevation: 375, isMountain: false, country: 'Schweiz' },
  'geneva': { elevation: 375, isMountain: false, country: 'Schweiz' },
  'bern': { elevation: 542, isMountain: false, country: 'Schweiz' },
  'basel': { elevation: 260, isMountain: false, country: 'Schweiz' },
  'luzern': { elevation: 436, isMountain: false, country: 'Schweiz' },
  'bozen': { elevation: 262, isMountain: false, country: 'Italien' },
  'meran': { elevation: 325, isMountain: false, country: 'Italien' },
  'trient': { elevation: 194, isMountain: false, country: 'Italien' },
  'brixen': { elevation: 560, isMountain: false, country: 'Italien' },
  'garmisch-partenkirchen': { elevation: 708, isMountain: false, country: 'Deutschland' },
  'zermatt': { elevation: 1608, isMountain: false, country: 'Schweiz' },
  'oberstdorf': { elevation: 813, isMountain: false, country: 'Deutschland' },
  'chamonix': { elevation: 1035, isMountain: false, country: 'Frankreich' }
};

export const WMO_CODES = {
  0: { label: 'Klar / Wolkenlos', icon: '☀️', iconNight: '🌙', theme: 'clear-day', themeNight: 'clear-night' },
  1: { label: 'Überwiegend klar', icon: '🌤️', iconNight: '🌙', theme: 'clear-day', themeNight: 'clear-night' },
  2: { label: 'Teils wolkig', icon: '⛅', iconNight: '☁️', theme: 'cloudy', themeNight: 'cloudy' },
  3: { label: 'Bedeckt', icon: '☁️', iconNight: '☁️', theme: 'cloudy', themeNight: 'cloudy' },
  45: { label: 'Nebel', icon: '🌫️', iconNight: '🌫️', theme: 'fog', themeNight: 'fog' },
  48: { label: 'Raureifnebel', icon: '🌫️', iconNight: '🌫️', theme: 'fog', themeNight: 'fog' },
  51: { label: 'Leichter Nieselregen', icon: '🌦️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  53: { label: 'Mäßiger Nieselregen', icon: '🌦️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  55: { label: 'Dichter Nieselregen', icon: '🌧️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  56: { label: 'Gefrierender Nieselregen', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  57: { label: 'Starker gefrierender Niesel', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  61: { label: 'Leichter Regen', icon: '🌧️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  63: { label: 'Mäßiger Regen', icon: '🌧️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  65: { label: 'Kräftiger Regen', icon: '🌧️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  66: { label: 'Gefrierender Regen', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  67: { label: 'Starker gefrierender Regen', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  71: { label: 'Leichter Schnee', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  73: { label: 'Mäßiger Schneefall', icon: '❄️', iconNight: '❄️', theme: 'snow', themeNight: 'snow' },
  75: { label: 'Starker Schneefall', icon: '❄️', iconNight: '❄️', theme: 'snow', themeNight: 'snow' },
  77: { label: 'Schneegriesel', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  80: { label: 'Regenschauer', icon: '🌦️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  81: { label: 'Mäßige Regenschauer', icon: '🌧️', iconNight: '🌧️', theme: 'rain', themeNight: 'rain' },
  82: { label: 'Heftige Regenschauer', icon: '⛈️', iconNight: '⛈️', theme: 'rain', themeNight: 'rain' },
  85: { label: 'Schneeschauer', icon: '🌨️', iconNight: '🌨️', theme: 'snow', themeNight: 'snow' },
  86: { label: 'Starke Schneeschauer', icon: '❄️', iconNight: '❄️', theme: 'snow', themeNight: 'snow' },
  95: { label: 'Gewitter', icon: '⛈️', iconNight: '⛈️', theme: 'thunder', themeNight: 'thunder' },
  96: { label: 'Gewitter mit Hagel', icon: '⛈️', iconNight: '⛈️', theme: 'thunder', themeNight: 'thunder' },
  99: { label: 'Schweres Hagelgewitter', icon: '⛈️', iconNight: '⛈️', theme: 'thunder', themeNight: 'thunder' }
};

export const REGIONAL_STATIONS = [
  { name: 'München', lat: 48.137, lon: 11.581, elevation: 520, isMountain: false },
  { name: 'Zugspitze', lat: 47.421, lon: 10.985, elevation: 2962, isMountain: true },
  { name: 'Garmisch-Partenk.', lat: 47.491, lon: 11.095, elevation: 708, isMountain: false },
  { name: 'Innsbruck', lat: 47.269, lon: 11.404, elevation: 574, isMountain: false },
  { name: 'Kitzbühel', lat: 47.446, lon: 12.392, elevation: 762, isMountain: false },
  { name: 'Großglockner', lat: 47.074, lon: 12.694, elevation: 3798, isMountain: true },
  { name: 'Salzburg', lat: 47.809, lon: 13.055, elevation: 424, isMountain: false },
  { name: 'Nebelhorn', lat: 47.421, lon: 10.345, elevation: 2224, isMountain: true },
  { name: 'Oberstdorf', lat: 47.408, lon: 10.279, elevation: 813, isMountain: false },
  { name: 'Kempten (Allgäu)', lat: 47.728, lon: 10.313, elevation: 674, isMountain: false },
  { name: 'Imst (Tirol)', lat: 47.243, lon: 10.740, elevation: 827, isMountain: false },
  { name: 'St. Anton (Arlberg)', lat: 47.131, lon: 10.268, elevation: 1304, isMountain: true },
  { name: 'Feldkirch', lat: 47.236, lon: 9.594, elevation: 459, isMountain: false },
  { name: 'Matterhorn', lat: 45.976, lon: 7.6586, elevation: 4478, isMountain: true },
  { name: 'Zermatt', lat: 46.020, lon: 7.749, elevation: 1608, isMountain: false },
  { name: 'Jungfraujoch', lat: 46.547, lon: 7.985, elevation: 3463, isMountain: true },
  { name: 'Mont Blanc', lat: 45.832, lon: 6.865, elevation: 4808, isMountain: true },
  { name: 'Feldberg', lat: 47.874, lon: 8.004, elevation: 1493, isMountain: true },
  { name: 'Zürich', lat: 47.376, lon: 8.541, elevation: 408, isMountain: false },
  { name: 'Bern', lat: 46.948, lon: 7.447, elevation: 542, isMountain: false },
  { name: 'Konstanz', lat: 47.659, lon: 9.175, elevation: 405, isMountain: false },
  { name: 'St. Moritz', lat: 46.498, lon: 9.839, elevation: 1822, isMountain: true },
  { name: 'Bozen', lat: 46.498, lon: 11.354, elevation: 262, isMountain: false },
  { name: 'Bruneck (Dolomiten)', lat: 46.798, lon: 11.936, elevation: 835, isMountain: false },
  { name: 'Mailand', lat: 45.464, lon: 9.190, elevation: 120, isMountain: false },
  { name: 'Watzmann', lat: 47.554, lon: 12.921, elevation: 2713, isMountain: true },
  { name: 'Ulm', lat: 48.399, lon: 9.991, elevation: 479, isMountain: false },
  { name: 'Regensburg', lat: 49.013, lon: 12.101, elevation: 337, isMountain: false },
  { name: 'Passau', lat: 48.574, lon: 13.457, elevation: 312, isMountain: false },
  { name: 'Stuttgart', lat: 48.775, lon: 9.182, elevation: 247, isMountain: false },
  { name: 'Nürnberg', lat: 49.452, lon: 11.076, elevation: 309, isMountain: false },
  { name: 'Frankfurt', lat: 50.110, lon: 8.682, elevation: 112, isMountain: false },
  { name: 'Köln', lat: 50.937, lon: 6.960, elevation: 53, isMountain: false },
  { name: 'Graz', lat: 47.070, lon: 15.439, elevation: 353, isMountain: false },
  { name: 'Wien', lat: 48.208, lon: 16.373, elevation: 171, isMountain: false },
  { name: 'Berlin', lat: 52.520, lon: 13.405, elevation: 34, isMountain: false }
];

const OFM_ATTRIBUTION = [
  { text: 'OpenFreeMap', url: 'https://openfreemap.org/' },
  { text: '© OpenMapTiles', url: 'https://www.openmaptiles.org/' },
  { text: '© OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' }
];

/**
 * vector: Farbwelt der OpenFreeMap-Karte, relief: eigene Schummerung aus Terrarium-Höhen,
 * url: fertige Bildkacheln. Schlüssel bleiben stabil, weil sie in den Einstellungen gespeichert sind.
 */
export const BASE_LAYERS = {
  'osm-standard': {
    name: 'Standard',
    vector: 'light',
    labels: 'light',
    relief: 'tint',
    maxZoom: 20,
    attribution: OFM_ATTRIBUTION,
    isDark: false
  },
  'osm-outdoor': {
    name: 'Topo (OpenTopoMap)',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    options: { subdomains: ['a', 'b', 'c'], maxNativeZoom: 17 },
    maxZoom: 20,
    attribution: [
      { text: '© OpenStreetMap, SRTM', url: 'https://www.openstreetmap.org/copyright' },
      { text: '© OpenTopoMap (CC-BY-SA)', url: 'https://opentopomap.org/' }
    ],
    isDark: false
  },
  'osm-dark': {
    name: 'Alpin-Dunkel (3D Relief)',
    vector: 'dark',
    labels: 'dark',
    relief: 'tint',
    topRelief: true,
    maxZoom: 20,
    attribution: OFM_ATTRIBUTION,
    isDark: true
  },
  'satellite': {
    name: 'Satellit (Sentinel-2)',
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2017_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg',
    options: { maxNativeZoom: 14 },
    labels: 'overlay',
    maxZoom: 20,
    attribution: [
      { text: 'EOxCloudless © EOX, Copernicus 2017 (CC BY 4.0)', url: 'https://cloudless.eox.at' },
      ...OFM_ATTRIBUTION
    ],
    isDark: false
  }
};

