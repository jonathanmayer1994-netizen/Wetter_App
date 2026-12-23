/**
 * BEST WEATHER — Structured Provenance & Attribution Registry (CC BY 4.0 / Open Data)
 * Single source of truth for all upstream weather, avalanche, pollen, map & DEM sources.
 */

export const PROVENANCE_REGISTRY = {
  'open-meteo': {
    id: 'open-meteo',
    name: 'Open-Meteo',
    license: 'CC BY 4.0 (Commercial Key erforderlich für App Store)',
    url: 'https://open-meteo.com/',
    domains: ['weather', 'ensemble', 'dem', 'geocoding', 'marine']
  },
  'dwd': {
    id: 'dwd',
    name: 'Deutscher Wetterdienst (DWD)',
    license: 'CC BY 4.0 / Open Data',
    url: 'https://www.dwd.de/DE/leistungen/opendata/opendata.html',
    domains: ['weather', 'station', 'radar', 'warnings']
  },
  'geosphere': {
    id: 'geosphere',
    name: 'GeoSphere Austria',
    license: 'CC BY 4.0',
    url: 'https://data.hub.geosphere.at/',
    domains: ['weather', 'station', 'radar']
  },
  'meteoswiss': {
    id: 'meteoswiss',
    name: 'MeteoSwiss (geo.admin.ch)',
    license: 'CC BY 4.0',
    url: 'https://www.meteoswiss.admin.ch/',
    domains: ['weather', 'station']
  },
  'metno': {
    id: 'metno',
    name: 'MET Norway',
    license: 'NLOD / CC BY 4.0 (Server-Proxy + User-Agent Pflicht)',
    url: 'https://api.met.no/',
    domains: ['weather']
  },
  'noaa': {
    id: 'noaa',
    name: 'NOAA / NWS',
    license: 'Public Domain (User-Agent Pflicht)',
    url: 'https://www.weather.gov/documentation/services-web-api',
    domains: ['weather', 'radar', 'warnings']
  },
  'copernicus-cams': {
    id: 'copernicus-cams',
    name: 'Copernicus / CAMS (ECMWF)',
    license: 'EU Open Access (CC BY)',
    url: 'https://atmosphere.copernicus.eu/',
    domains: ['pollen', 'air_quality']
  },
  'ecmwf': {
    id: 'ecmwf',
    name: 'ECMWF (IFS / AIFS)',
    license: 'CC BY 4.0',
    url: 'https://www.ecmwf.int/',
    domains: ['weather', 'ensemble']
  },
  'slf': {
    id: 'slf',
    name: 'SLF Davos',
    license: 'CC BY 4.0',
    url: 'https://www.slf.ch/',
    domains: ['avalanche']
  },
  'lwd-bayern': {
    id: 'lwd-bayern',
    name: 'Lawinenwarndienst Bayern',
    license: 'CC BY 4.0',
    url: 'https://www.lawinenwarndienst-bayern.de/',
    domains: ['avalanche']
  },
  'albina-euregio': {
    id: 'albina-euregio',
    name: 'ALBINA / Lawinen.report (EUREGIO)',
    license: 'CC BY 4.0',
    url: 'https://lawinen.report/',
    domains: ['avalanche']
  },
  'aineva': {
    id: 'aineva',
    name: 'AINEVA',
    license: 'CC BY 4.0',
    url: 'https://www.aineva.it/',
    domains: ['avalanche']
  },
  'meteofrance': {
    id: 'meteofrance',
    name: 'Météo-France (AROME / BERA)',
    license: 'Licence Ouverte v2.0',
    url: 'https://meteo.data.gouv.fr/',
    domains: ['weather', 'avalanche']
  },
  'varsom': {
    id: 'varsom',
    name: 'Varsom / NVE',
    license: 'NLOD / CC BY 4.0',
    url: 'https://www.varsom.no/',
    domains: ['avalanche']
  },
  'meteoalarm': {
    id: 'meteoalarm',
    name: 'EUMETNET MeteoAlarm (CAP)',
    license: 'Open CAP / Attribution',
    url: 'https://meteoalarm.org/',
    domains: ['warnings']
  },
  'effis': {
    id: 'effis',
    name: 'Copernicus EFFIS (FWI)',
    license: 'EU Open Access',
    url: 'https://effis.jrc.ec.europa.eu/',
    domains: ['wildfire']
  },
  'osm': {
    id: 'osm',
    name: 'OpenStreetMap Contributors',
    license: 'ODbL',
    url: 'https://www.openstreetmap.org/copyright',
    domains: ['map']
  },
  'opentopomap': {
    id: 'opentopomap',
    name: 'OpenTopoMap',
    license: 'CC-BY-SA',
    url: 'https://opentopomap.org/',
    domains: ['map']
  },
  'terrarium': {
    id: 'terrarium',
    name: 'Mapzen / AWS Terrarium DEM',
    license: 'Open Data (SRTM/GMTED/ArcticDEM)',
    url: 'https://registry.opendata.aws/terrain-tiles/',
    domains: ['dem']
  },
  'rainviewer-legacy': {
    id: 'rainviewer-legacy',
    name: 'RainViewer (Legacy Preview)',
    license: 'Nur nicht-kommerziell · Max Zoom 7 · Kein Nowcast (Ablösung geplant)',
    url: 'https://www.rainviewer.com/api.html',
    domains: ['radar']
  }
};

/**
 * Formats a concise human-readable attribution line for active source IDs.
 */
export function formatAttributionLine(sourceIds = []) {
  const names = [];
  for (const id of sourceIds) {
    const entry = PROVENANCE_REGISTRY[id];
    if (entry && !names.includes(entry.name)) {
      names.push(entry.name);
    }
  }
  return names.length > 0 ? `Quellen: ${names.join(' · ')}` : '';
}

/**
 * Builds a structured provenance entry with timestamp and cache status.
 */
export function createProvenanceEntry(sourceId, { domain, modelOrFeed, cacheStatus = 'live', validFromIso, validUntilIso } = {}) {
  const base = PROVENANCE_REGISTRY[sourceId] || {
    id: sourceId,
    name: sourceId,
    license: 'Unknown',
    url: ''
  };
  return {
    id: base.id,
    domain: domain || (base.domains?.[0] ?? 'weather'),
    providerName: base.name,
    modelOrFeed: modelOrFeed || null,
    license: base.license,
    attributionUrl: base.url,
    fetchedAtIso: new Date().toISOString(),
    validFromIso: validFromIso || null,
    validUntilIso: validUntilIso || null,
    cacheStatus
  };
}
