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

export const WMO_CODES = {
  0: { label: 'Klar / Wolkenlos', icon: '☀️' },
  1: { label: 'Überwiegend klar', icon: '🌤️' },
  2: { label: 'Teils bewölkt', icon: '⛅' },
  3: { label: 'Bedeckt', icon: '☁️' },
  45: { label: 'Nebel', icon: '🌫️' },
  48: { label: 'Raureifnebel', icon: '🌫️' },
  51: { label: 'Leichter Nieselregen', icon: '🌦️' },
  53: { label: 'Mäßiger Nieselregen', icon: '🌦️' },
  55: { label: 'Dichter Nieselregen', icon: '🌧️' },
  56: { label: 'Gefrierender Nieselregen, Glatteis', icon: '🧊' },
  57: { label: 'Starker gefrierender Nieselregen, Glatteis', icon: '🧊' },
  61: { label: 'Leichter Regen', icon: '🌧️' },
  63: { label: 'Regen', icon: '🌧️' },
  65: { label: 'Starker Regen', icon: '🌧️' },
  66: { label: 'Gefrierender Regen, Glatteis', icon: '🧊' },
  67: { label: 'Starker gefrierender Regen, Glatteis', icon: '🧊' },
  68: { label: 'Leichter Schneeregen', icon: '🌨️' },
  69: { label: 'Schneeregen', icon: '🌨️' },
  71: { label: 'Leichter Schneefall', icon: '🌨️' },
  73: { label: 'Schneefall', icon: '❄️' },
  75: { label: 'Starker Schneefall', icon: '❄️' },
  77: { label: 'Schneegriesel', icon: '🌨️' },
  80: { label: 'Regenschauer', icon: '🌦️' },
  81: { label: 'Mäßige Regenschauer', icon: '🌧️' },
  82: { label: 'Heftige Regenschauer', icon: '⛈️' },
  85: { label: 'Schneeschauer', icon: '🌨️' },
  86: { label: 'Starke Schneeschauer', icon: '❄️' },
  95: { label: 'Gewitter', icon: '⛈️' },
  96: { label: 'Gewitter mit Hagel', icon: '⛈️' },
  99: { label: 'Schweres Hagelgewitter', icon: '⛈️' }
};

const OFM_ATTRIBUTION = [
  { text: 'OpenFreeMap', url: 'https://openfreemap.org/' },
  { text: '© OpenMapTiles', url: 'https://www.openmaptiles.org/' },
  { text: '© OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' }
];

/**
 * Zwei ruhige Hintergründe, auf denen die Wetterfarben lesbar bleiben. vector: Farbwelt der OpenFreeMap-Karte,
 * relief: eigene Schummerung aus Terrarium-Höhen. Schlüssel bleiben stabil, weil sie in den Einstellungen gespeichert sind.
 */
export const BASE_LAYERS = {
  'osm-standard': {
    name: 'Standard',
    vector: 'light',
    relief: 'tint',
    maxZoom: 20,
    attribution: OFM_ATTRIBUTION,
    isDark: false
  },
  'osm-dark': {
    name: 'Alpin-Dunkel (3D Relief)',
    vector: 'dark',
    relief: 'tint',
    topRelief: true,
    maxZoom: 20,
    attribution: OFM_ATTRIBUTION,
    isDark: true
  }
};

