/**
 * BEST WEATHER — Radar Provider Configuration & RainViewer 2026 Migration Registry
 * Documents the phased replacement of RainViewer (commercial/Z7/nowcast sunset in 2025/2026)
 * with official open-data radar layers (DWD RADOLAN, GeoSphere, NOAA MRMS) and optional
 * commercial global future-radar (Rainbow.ai / Vaisala Xweather).
 */

export const RADAR_PROVIDERS = {
  'rainviewer-legacy': {
    id: 'rainviewer-legacy',
    label: 'RainViewer (Legacy)',
    commercialAllowed: false,
    supportsNowcast: false,
    maxZoom: 7,
    status: 'deprecated_for_app_store',
    apiUrl: 'https://api.rainviewer.com/public/weather-maps.json'
  },
  'dwd-radolan-wms': {
    id: 'dwd-radolan-wms',
    label: 'DWD RADOLAN (DE / Alpenrand)',
    commercialAllowed: true,
    supportsNowcast: true,
    maxZoom: 12,
    status: 'ready_open_data',
    wmsBase: 'https://maps.dwd.de/geoserver/dwd/wms',
    layer: 'dwd:Niederschlagsradar'
  },
  'noaa-mrms': {
    id: 'noaa-mrms',
    label: 'NOAA MRMS (Nordamerika)',
    commercialAllowed: true,
    supportsNowcast: false,
    maxZoom: 12,
    status: 'ready_open_data',
    wmsBase: 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows'
  },
  'commercial-global': {
    id: 'commercial-global',
    label: 'Rainbow.ai / Vaisala Xweather (Global)',
    commercialAllowed: true,
    supportsNowcast: true,
    maxZoom: 12,
    status: 'requires_api_key_in_gateway'
  }
};

/**
 * Returns the recommended radar provider chain for a given lat/lon coordinate.
 */
export function resolveRadarProviderChain(lat, lon) {
  const chain = [];
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    // DACH / Central Europe coverage for DWD RADOLAN
    if (lat >= 46.0 && lat <= 55.2 && lon >= 5.5 && lon <= 16.5) {
      chain.push(RADAR_PROVIDERS['dwd-radolan-wms']);
    }
    // North America coverage for NOAA MRMS
    if (lat >= 20.0 && lat <= 55.0 && lon >= -130.0 && lon <= -60.0) {
      chain.push(RADAR_PROVIDERS['noaa-mrms']);
    }
  }
  chain.push(RADAR_PROVIDERS['commercial-global']);
  chain.push(RADAR_PROVIDERS['rainviewer-legacy']);
  return chain;
}
