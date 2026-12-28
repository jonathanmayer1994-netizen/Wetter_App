/**
 * BEST WEATHER — Echte Messwerte amtlicher Wetterstationen
 *
 * Diese Datei liest nur Messungen. Was die App daraus für die Temperatur lernt, steht in localTemperature.js.
 * Eine Station zählt nur, wenn sie nah genug steht und ähnlich hoch liegt, und nur mit Werten,
 * die sie selbst gemessen hat (Bright Sky füllt Lücken sonst mit der nächsten Station auf).
 *
 * DE: Deutscher Wetterdienst über Bright Sky · AT: GeoSphere Austria (TAWES)
 * CH: MeteoSchweiz (data.geo.admin.ch) · Tirol, Südtirol, Trentino: Lawinenwarndienste · sonst: Flughäfen (airportReports.js)
 */

import { resilientFetch } from '../httpClient.js';
import { fetchAirportReports, loadAirports } from './airportReports.js';
import { calculateHaversineDistanceKm } from './domUtils.js';
import { locateWarningArea } from './geo/areaLookup.js';

export const MEASUREMENT_LIMITS = Object.freeze({
  maxDistanceKm: 15,
  maxHeightDiffM: 200,
  /** Im Tiefland ändert sich die Temperatur auf dieser Strecke wenig. */
  lowlandDistanceKm: 25,
  lowlandElevationM: 500,
  lowlandHeightDiffM: 100,
  maxAgeMs: 90 * 60 * 1000
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const TAWES_URL = 'https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min';
const ALBINA_URL = 'https://static.avalanche.report/weather_stations/stations.geojson';
const MCH_BASE = 'https://data.geo.admin.ch/ch.meteoschweiz.';

const num = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const inBox = (p, latMin, latMax, lonMin, lonMax) => p.lat >= latMin && p.lat <= latMax && p.lon >= lonMin && p.lon <= lonMax;

/** Entfernung und Höhenunterschied einer Station; ok = vergleichbar mit dem Ort. */
export function compareStation(place, station) {
  const distanceKm = calculateHaversineDistanceKm(place.lat, place.lon, station.lat, station.lon);
  // Eine unbekannte Höhe ist nicht 0 m
  const heightDiffM = (num(station.elevation) ?? NaN) - (num(place.elevation) ?? NaN);
  const dz = Math.abs(heightDiffM);
  const L = MEASUREMENT_LIMITS;
  const lowland = place.elevation <= L.lowlandElevationM && station.elevation <= L.lowlandElevationM && dz <= L.lowlandHeightDiffM;
  const ok = Number.isFinite(distanceKm) && Number.isFinite(dz) && dz <= L.maxHeightDiffM &&
    distanceKm <= (lowland ? L.lowlandDistanceKm : L.maxDistanceKm);
  return { ok, distanceKm: Math.round(distanceKm * 10) / 10, heightDiffM: Math.round(heightDiffM) };
}

/** Nächste vergleichbare Stationen; 100 m Höhenunterschied zählen wie 5 km Entfernung. */
export function rankStations(place, stations) {
  return stations
    .map((station) => ({ station, fit: compareStation(place, station) }))
    .filter(({ fit }) => fit.ok)
    .sort((a, b) => (a.fit.distanceKm + Math.abs(a.fit.heightDiffM) / 20) - (b.fit.distanceKm + Math.abs(b.fit.heightDiffM) / 20));
}

/** Hier gehört das e zum Namen und ist kein ausgeschriebener Umlaut. */
const KEEPS_E = /^(uel|uec|soest|itzehoe|oelsnitz|coesfeld|oldesloe|raesfeld|straelen|kevelaer|moers|voerde|kues|michael|manuel|samuel|israel)/;
const UMLAUTS = { ae: 'ä', oe: 'ö', ue: 'ü' };

/** "MUENCHEN-STADT" → "München-Stadt". Die Dienste senden Namen in Großbuchstaben ohne Umlaute und schneiden sie ab. */
export function prettyStationName(raw) {
  const name = String(raw || '').trim().replace(/\s*-\s*autom\.?$/i, '').replace(/^Garmisch-Partenkirch$/i, 'Garmisch-Partenkirchen');
  if (!name || (name !== name.toUpperCase() && !/[aou]e/.test(name))) return name;
  const isShouting = name === name.toUpperCase();
  const words = isShouting ? name.toLowerCase() : name;
  const spelled = words.replace(/\p{L}+/gu, (word) => (KEEPS_E.test(word.toLowerCase())
    ? word : word.replace(/(^|[^aeiouqäöü])([aou]e)/gi, (_, before, pair) => {
      const umlaut = UMLAUTS[pair.toLowerCase()];
      return before + (pair[0] === pair[0].toUpperCase() && !isShouting ? umlaut.toUpperCase() : umlaut);
    })));
  if (!isShouting) return spelled;
  return spelled
    .replace(/(^|[\s\-/(.])(\p{L})/gu, (_, sep, letter) => sep + letter.toUpperCase())
    .replace(/\s(An|Am|Auf|Bei|Der|Des|Im|In|Ob|Und|Vom|Von|Zu)(?=\s)/g, (part) => part.toLowerCase());
}

/** `historyId` ist die Kennung, unter der stationHistory.js die letzten Wochen dieser Station findet. */
function buildMeasurement(place, station, values, { network, url, timeMs, historyId = '' }) {
  const fit = compareStation(place, station);
  const measured = {
    temperature: round1(num(values.temperature)),
    humidity: num(values.humidity),
    windKmh: round1(num(values.windKmh)),
    gustKmh: round1(num(values.gustKmh)),
    windDirection: num(values.windDirection),
    precipitation10: num(values.precipitation10),
    precipitation60: num(values.precipitation60)
  };
  if (!fit.ok || !Number.isFinite(timeMs) || (measured.temperature === null && measured.windKmh === null)) return null;
  return {
    network,
    url,
    stationName: prettyStationName(station.name) || 'Messstation',
    stationElevation: Math.round(station.elevation),
    distanceKm: fit.distanceKm,
    heightDiffM: fit.heightDiffM,
    timeMs,
    station: historyId ? { historyId, lat: station.lat, lon: station.lon, elevation: Math.round(station.elevation) } : null,
    ...measured
  };
}

export function isMeasurementFresh(measurement, nowMs = Date.now()) {
  return Boolean(measurement) && nowMs - measurement.timeMs <= MEASUREMENT_LIMITS.maxAgeMs && measurement.timeMs - nowMs <= 10 * MINUTE;
}

// --- Deutschland: Bright Sky ---------------------------------------------------------------

const DWD_META = { network: 'Deutscher Wetterdienst', url: 'https://www.dwd.de/' };
const brightSkyStation = (s) => ({ lat: s.lat, lon: s.lon, elevation: s.height, name: s.station_name, dwdId: s.dwd_station_id });
const dwdHistory = (id) => (id ? `DE:${id}` : undefined);

/** Liest /current_weather. Jeder Wert zählt nur, wenn ihn genau die verglichene Station gemessen hat. */
export function parseBrightSkyCurrent(data, place) {
  const w = data?.weather;
  const source = data?.sources?.find((s) => s.id === w?.source_id);
  if (!source) return null;
  const own = (field) => ((w.fallback_source_ids?.[field] ?? w.source_id) === w.source_id ? w[field] : null);
  return buildMeasurement(place, brightSkyStation(source), {
    temperature: own('temperature'),
    humidity: own('relative_humidity'),
    windKmh: own('wind_speed_10'),
    gustKmh: own('wind_gust_speed_10'),
    windDirection: own('wind_direction_10'),
    precipitation10: own('precipitation_10'),
    precipitation60: own('precipitation_60')
  }, { ...DWD_META, timeMs: Date.parse(w.timestamp), historyId: dwdHistory(source.dwd_station_id) });
}

/** Stündlich gemeldete Stationen (viele Bergstationen fehlen in /current_weather). */
export function pickBrightSkySource(data, place, nowMs = Date.now()) {
  const stations = (data?.sources || [])
    .filter((s) => s.observation_type === 'current' && nowMs - Date.parse(s.last_record) <= 4 * HOUR)
    .map((s) => ({ ...brightSkyStation(s), id: s.id }));
  return rankStations(place, stations)[0]?.station || null;
}

export function parseBrightSkyHourly(data, station, place) {
  const rows = (data?.weather || []).filter((w) => w.source_id === station.id && (num(w.temperature) !== null || num(w.wind_speed) !== null));
  const w = rows[rows.length - 1];
  if (!w) return null;
  return buildMeasurement(place, station, {
    temperature: w.temperature,
    humidity: w.relative_humidity,
    windKmh: w.wind_speed,
    gustKmh: w.wind_gust_speed,
    windDirection: w.wind_direction,
    precipitation60: w.precipitation
  }, { ...DWD_META, timeMs: Date.parse(w.timestamp), historyId: dwdHistory(station.dwdId) });
}

async function fromBrightSky(place, get, nowMs) {
  const la = place.lat.toFixed(3);
  const lo = place.lon.toFixed(3);
  const current = parseBrightSkyCurrent(await get(`https://api.brightsky.dev/current_weather?lat=${la}&lon=${lo}`, { ttlMs: 10 * MINUTE }), place);
  if (current && current.temperature !== null && isMeasurementFresh(current, nowMs)) return current;

  const maxDist = (place.elevation <= MEASUREMENT_LIMITS.lowlandElevationM ? MEASUREMENT_LIMITS.lowlandDistanceKm : MEASUREMENT_LIMITS.maxDistanceKm) * 1000;
  const sources = await get(`https://api.brightsky.dev/sources?lat=${la}&lon=${lo}&max_dist=${maxDist}`, {
    ttlMs: 3 * HOUR,
    forceRefresh: false,
    cacheKey: `bw_dwd_sources_v2_${la}_${lo}_${maxDist}`,
    transformResponse: (json) => ({
      sources: (json?.sources || []).filter((s) => s.observation_type === 'current')
        .map(({ id, dwd_station_id, observation_type, lat, lon, height, station_name, last_record }) => ({ id, dwd_station_id, observation_type, lat, lon, height, station_name, last_record }))
    })
  });
  const station = pickBrightSkySource(sources, place, nowMs);
  if (!station) return current;
  const isoHour = (ms) => `${new Date(ms).toISOString().slice(0, 13)}:00Z`;
  const hourly = parseBrightSkyHourly(
    await get(`https://api.brightsky.dev/weather?source_id=${station.id}&date=${isoHour(nowMs - 3 * HOUR)}&last_date=${isoHour(nowMs)}`, { ttlMs: 10 * MINUTE }),
    station, place
  );
  return hourly || current;
}

// --- Österreich: GeoSphere TAWES -----------------------------------------------------------

/** Stationsliste (ändert sich selten): kompakt und eine Woche lang gespeichert. */
export async function loadTawesStations(/** @type {LoadOptions} */ { signal } = {}) {
  return resilientFetch(`${TAWES_URL}/metadata`, {
    ttlMs: 7 * 24 * HOUR,
    staleTtlMs: 60 * 24 * HOUR,
    timeoutMs: 6000,
    signal,
    cacheKey: 'bw_tawes_stations_v2',
    transformResponse: (json) => (Array.isArray(json?.stations) ? json.stations : [])
      .filter((s) => s.is_active !== false && num(s.altitude) !== null)
      .map((s) => ({ id: String(s.id), name: prettyStationName(s.name), lat: s.lat, lon: s.lon, elevation: s.altitude }))
  });
}

export function parseTawes(data, stations, place) {
  const timeMs = Date.parse(data?.timestamps?.[0]);
  for (const station of stations) {
    const params = data?.features?.find((f) => String(f.properties?.station) === station.id)?.properties?.parameters;
    const read = (key) => num(params?.[key]?.data?.[0]);
    const kmh = (v) => (v === null ? null : v * 3.6);
    if (!params || read('TL') === null) continue;
    const result = buildMeasurement(place, station, {
      temperature: read('TL'),
      humidity: read('RF'),
      windKmh: kmh(read('FF')),
      gustKmh: kmh(read('FFX')),
      windDirection: read('DD'),
      precipitation10: read('RR') ?? read('RRM')
    }, { network: 'GeoSphere Austria', url: 'https://www.geosphere.at/', timeMs, historyId: `AT:${station.id}` });
    if (result) return result;
  }
  return null;
}

async function fromTawes(place, get, options) {
  const near = rankStations(place, await loadTawesStations(options)).slice(0, 3).map(({ station }) => station);
  if (!near.length) return null;
  const ids = near.map((s) => s.id).join(',');
  return parseTawes(await get(`${TAWES_URL}?parameters=TL,RF,RR,RRM,FF,FFX,DD&station_ids=${ids}`, { ttlMs: 10 * MINUTE }), near, place);
}

// --- Schweiz: MeteoSchweiz ------------------------------------------------------------------

/** Schweizer Landeskoordinaten (LV95) → WGS84, Näherungsformel von swisstopo (Fehler unter 1 m). */
export function lv95ToWgs84(east, north) {
  const y = (east - 2600000) / 1000000;
  const x = (north - 1200000) / 1000000;
  return {
    lat: (16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x * x * x) * 100 / 36,
    lon: (2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y) * 100 / 36
  };
}

/** Kürzt eine Messwerte-Datei (150–260 KB) auf das Nötige. Schlüssel ist die Stationskennung, z. B. "ARO". */
export function compactMeteoSwissLayer(json) {
  return (json?.features || []).map((f) => {
    const [x, y] = f.geometry?.coordinates || [];
    const p = f.properties || {};
    const value = num(p.value);
    if (!f.id || value === null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const pos = x > 1000 ? lv95ToWgs84(x, y) : { lat: y, lon: x };
    return {
      id: String(f.id), name: p.station_name || String(f.id), value,
      lat: Math.round(pos.lat * 1e4) / 1e4, lon: Math.round(pos.lon * 1e4) / 1e4,
      elevation: Math.round(num(p.altitude) ?? NaN), dir: num(p.wind_direction), ts: p.reference_ts
    };
  }).filter(Boolean);
}

/** Lädt eine Messwerte-Datei von MeteoSchweiz, z. B. "lufttemperatur-10min". Kommt unkomprimiert, daher nie öfter als ttlMs. */
export async function loadMeteoSwissLayer(layer, ttlMs, /** @type {LoadOptions} */ { signal } = {}) {
  const id = `messwerte-${layer}`;
  return resilientFetch(`${MCH_BASE}${id}/ch.meteoschweiz.${id}_de.json`, {
    ttlMs,
    timeoutMs: 8000,
    signal,
    cacheKey: `bw_mch_v1_${layer}`,
    transformResponse: compactMeteoSwissLayer
  });
}

export function pickMeteoSwiss(temperature, wind, gusts, place) {
  const best = rankStations(place, temperature || [])[0]?.station;
  if (!best) return null;
  const same = (list) => (list || []).find((s) => s.id === best.id);
  return buildMeasurement(place, best, {
    temperature: best.value,
    windKmh: same(wind)?.value,
    windDirection: same(wind)?.dir,
    gustKmh: same(gusts)?.value
  }, { network: 'MeteoSchweiz', url: 'https://www.meteoschweiz.admin.ch/', timeMs: Date.parse(best.ts), historyId: `CH:${best.id}` });
}

async function fromMeteoSwiss(place, _get, options) {
  const temperature = await loadMeteoSwissLayer('lufttemperatur-10min', 10 * MINUTE, options);
  if (!rankStations(place, temperature || []).length) return null;
  const [wind, gusts] = await Promise.all(['windgeschwindigkeit-kmh-10min', 'wind-boeenspitze-kmh-10min']
    .map((layer) => loadMeteoSwissLayer(layer, 10 * MINUTE, options).catch(() => null)));
  return pickMeteoSwiss(temperature, wind, gusts, place);
}

/** True in der Schweiz und in Liechtenstein (samt 3 km Grenzstreifen). */
export function isInSwitzerland(lat, lon) {
  return inBox({ lat, lon }, 45.75, 47.85, 5.9, 10.55) && locateWarningArea(lat, lon).country === 'CH';
}

// --- Tirol, Südtirol, Trentino: Stationen der Lawinenwarndienste ------------------------------

export function compactAlbinaStations(json) {
  return (json?.features || []).map((f) => {
    const [lon, lat, elevation] = f.geometry?.coordinates || [];
    const p = f.properties || {};
    if (![lon, lat, elevation].every(Number.isFinite)) return null;
    const out = { id: String(f.id), name: p.name || 'Messstation', operator: p.operator || '', lat, lon, elevation, date: p.date || null };
    for (const key of ['LT', 'RH', 'WG', 'WG_BOE', 'WR', 'HS', 'HSD24', 'HSD72', 'OFT']) {
      const v = num(p[key]);
      if (v !== null) out[key] = Math.round(v * 10) / 10;
    }
    return out;
  }).filter(Boolean);
}

export async function loadAlbinaStations(/** @type {LoadOptions} */ { signal } = {}) {
  return resilientFetch(ALBINA_URL, {
    ttlMs: 15 * MINUTE,
    timeoutMs: 6000,
    signal,
    cacheKey: 'bw_albina_stations_v1',
    transformResponse: compactAlbinaStations
  });
}

export function pickAlbina(stations, place, nowMs = Date.now()) {
  const usable = (stations || []).filter((s) => typeof s.LT === 'number' && nowMs - Date.parse(s.date) <= MEASUREMENT_LIMITS.maxAgeMs);
  const best = rankStations(place, usable)[0]?.station;
  if (!best) return null;
  return buildMeasurement(place, best, {
    temperature: best.LT, humidity: best.RH, windKmh: best.WG, gustKmh: best.WG_BOE, windDirection: best.WR
  }, { network: best.operator || 'Lawinenwarndienst', url: 'https://lawinen.report/weather/measurements', timeMs: Date.parse(best.date) });
}

// --- Weltweit: Wettermeldungen der Flughäfen ---------------------------------------------------

/** Jüngste Meldung des nächsten Flughafens, der gerade meldet; nur die Temperatur, denn Wind steht dort in Zehn-Minuten-Mitteln über freiem Feld. */
async function fromAirports(place, options, nowMs) {
  const near = rankStations(place, await loadAirports()).slice(0, 2).map(({ station }) => station);
  if (!near.length) return null;
  const reports = await fetchAirportReports(near.map((s) => s.id), { ...options, nowMs });
  for (const station of near) {
    const [timeS, temperature] = reports[station.id]?.at(-1) || [];
    const result = Number.isFinite(timeS) && buildMeasurement(place, station, { temperature }, {
      network: 'Flughafen-Wettermeldung (METAR)', url: 'https://mesonet.agron.iastate.edu/', timeMs: timeS * 1000, historyId: `METAR:${near.map((s) => s.id).join(',')}:${station.id}`
    });
    if (isMeasurementFresh(result, nowMs)) return result;
  }
  return null;
}

// --- Auswahl ---------------------------------------------------------------------------------

const NETWORKS = [
  { id: 'CH', covers: (p) => isInSwitzerland(p.lat, p.lon), load: fromMeteoSwiss },
  { id: 'AT', covers: (p) => inBox(p, 46.3, 49.1, 9.5, 17.2), load: fromTawes },
  { id: 'DE', covers: (p) => inBox(p, 47.2, 55.1, 5.8, 15.1), load: fromBrightSky },
  {
    id: 'LWD',
    covers: (p) => p.elevation >= 900 && inBox(p, 45.6, 47.8, 9.9, 13.0),
    load: async (place, _get, options, nowMs) => pickAlbina(await loadAlbinaStations(options), place, nowMs)
  },
  { id: 'METAR', covers: () => true, load: (place, _get, options, nowMs) => fromAirports(place, options, nowMs) }
];

/** @type {Array<[RegExp, string]>} */
const COUNTRY_NETWORK = [[/^(de|deutschland|germany)$/i, 'DE'], [/^(at|österreich|austria)$/i, 'AT'], [/^(ch|li|schweiz|switzerland|liechtenstein)$/i, 'CH']];

/**
 * Jüngste Messung einer vergleichbaren Station in der Nähe oder null.
 * Das Netz des eigenen Landes wird zuerst gefragt; weitere nur, wenn es keine passende Station hat.
 */
export async function fetchNearbyMeasurement(place, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now() } = {}) {
  const p = { ...place, lat: Number(place.lat), lon: Number(place.lon), elevation: Number(place.elevation) };
  if (![p.lat, p.lon, p.elevation].every(Number.isFinite)) return null;
  const options = { persist: true, forceRefresh, ...(signal ? { signal } : {}) };
  const get = (url, extra) => resilientFetch(url, { timeoutMs: 6000, ...options, ...extra });
  const home = COUNTRY_NETWORK.find(([re]) => re.test(String(place.country || '').trim()))?.[1];
  const networks = NETWORKS.filter((n) => n.covers(p)).sort((a, b) => Number(b.id === home) - Number(a.id === home));

  let best = null;
  for (const network of networks) {
    try {
      const found = network.id === 'DE' ? await fromBrightSky(p, get, nowMs) : await network.load(p, get, options, nowMs);
      if (!isMeasurementFresh(found, nowMs)) continue;
      if (found.temperature !== null) return found;
      best ||= found;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      console.warn(`Messwerte (${network.id}) nicht erreichbar:`, err?.message || err);
    }
  }
  return best;
}
