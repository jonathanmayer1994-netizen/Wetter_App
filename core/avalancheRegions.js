/**
 * BEST WEATHER — Exact EAWS Avalanche Region Matching
 *
 * A bulletin may only be called "official" for a point when the point lies inside a
 * micro-region polygon that the bulletin itself lists. There is deliberately no
 * nearest-region or first-bulletin fallback: no match means no official bulletin.
 *
 * Polygons: https://regions.avalanches.org (EAWS, CC0). Bulletins: CAAMLv6 (CORS *).
 */

import { locateWarningArea } from './geo/areaLookup.js';
import { pointInGeoJsonGeom } from './geo/terrain.js';

/** Every warning service publishes its own files; {day} is the date of the bulletin. */
const publisher = (base, file) => (day) => (day ? `${base}/${day}/${day}_${file}` : `${base}/latest/${file}`);
const euregio = publisher('https://static.avalanche.report/bulletins', 'EUREGIO_de_CAAMLv6.json');
const austria = (id) => publisher(`https://static.${id.toLowerCase()}.lawinen-warnung.eu/bulletins`, `${id}_de_CAAMLv6.json`);
const aineva = (id) => publisher('https://bollettini.aineva.it/albina_files', `${id}_de_CAAMLv6.json`);

/**
 * bbox = [latMin, latMax, lonMin, lonMax], rounded outwards from the current polygons.
 * Only services whose bulletins are licensed for reuse (CC BY 4.0).
 */
export const AVALANCHE_REGIONS = Object.freeze([
  { id: 'DE-BY', agency: 'LWD Bayern', bbox: [47.26, 47.84, 9.96, 13.11], file: austria('DE-BY'), link: 'https://lawinenwarndienst.bayern.de/' },
  { id: 'AT-07', agency: 'LWD Tirol / avalanche.report', bbox: [46.64, 47.75, 10.09, 12.97], file: euregio, link: 'https://lawinen.report/' },
  { id: 'AT-08', agency: 'LWD Vorarlberg', bbox: [46.83, 47.61, 9.52, 10.25], file: austria('AT-08'), link: 'https://at-08.lawinen-warnung.eu/' },
  { id: 'AT-05', agency: 'LWD Salzburg', bbox: [46.93, 47.84, 12.07, 14.01], file: austria('AT-05'), link: 'https://at-05.lawinen-warnung.eu/' },
  { id: 'AT-02', agency: 'LWD Kärnten', bbox: [46.36, 47.14, 12.65, 15.08], file: publisher('https://static.avalanche.report/bulletins', 'AT-02_de_CAAMLv6.json'), link: 'https://lawinen.report/' },
  { id: 'AT-06', agency: 'LWD Steiermark', bbox: [46.63, 47.84, 13.55, 16.18], file: austria('AT-06'), link: 'https://at-06.lawinen-warnung.eu/' },
  { id: 'AT-04', agency: 'LWD Oberösterreich', bbox: [47.45, 47.98, 13.43, 14.78], file: austria('AT-04'), link: 'https://at-04.lawinen-warnung.eu/' },
  { id: 'AT-03', agency: 'LWD Niederösterreich', bbox: [47.41, 48.18, 14.46, 16.38], file: austria('AT-03'), link: 'https://at-03.lawinen-warnung.eu/' },
  { id: 'IT-32-BZ', agency: 'LWD Südtirol / avalanche.report', bbox: [46.21, 47.10, 10.37, 12.49], file: euregio, link: 'https://lawinen.report/' },
  { id: 'IT-32-TN', agency: 'Meteotrentino / avalanche.report', bbox: [45.66, 46.54, 10.44, 11.97], file: euregio, link: 'https://lawinen.report/' },
  { id: 'IT-34', agency: 'AINEVA / ARPA Veneto', bbox: [45.52, 46.69, 10.70, 12.74], file: aineva('IT-34'), link: 'https://bollettini.aineva.it/' },
  { id: 'IT-36', agency: 'AINEVA / Friuli Venezia Giulia', bbox: [45.97, 46.66, 12.31, 13.73], file: aineva('IT-36'), link: 'https://bollettini.aineva.it/' },
  { id: 'IT-25', agency: 'AINEVA / ARPA Lombardia', bbox: [44.67, 46.64, 8.62, 10.83], file: aineva('IT-25'), link: 'https://bollettini.aineva.it/' },
  { id: 'IT-23', agency: 'AINEVA / Valle d’Aosta', bbox: [45.46, 46.00, 6.79, 7.95], file: aineva('IT-23'), link: 'https://bollettini.aineva.it/' },
  { id: 'IT-21', agency: 'AINEVA / ARPA Piemonte', bbox: [44.05, 46.47, 6.62, 8.71], file: aineva('IT-21'), link: 'https://bollettini.aineva.it/' }
]);

/** Services that are only linked: reuse of their bulletins is not licensed or not clarified. */
const LINK_ONLY_SERVICES = Object.freeze([
  { country: 'CH', name: 'Schweiz: SLF', url: 'https://www.slf.ch/de/lawinenbulletin-und-schneesituation/', bbox: [45.75, 47.85, 5.9, 10.55] },
  { country: 'FR', name: 'Frankreich: Météo-France', url: 'https://meteofrance.com/meteo-montagne', bbox: [41.3, 46.5, -1.9, 9.6] },
  { country: 'SI', name: 'Slowenien: ARSO', url: 'https://meteo.arso.gov.si/met/sl/weather/bulletin/mountain/avalanche/', bbox: [45.4, 46.9, 13.3, 16.7] },
  { country: 'NO', name: 'Norwegen: Varsom', url: 'https://www.varsom.no/', bbox: [57.9, 81, 4, 31.5] },
  { name: 'Schweden: Lavinprognoser', url: 'https://www.lavinprognoser.se/', bbox: [60, 69.1, 11.8, 24.2] },
  { name: 'Katalonien: ICGC', url: 'https://www.icgc.cat/', bbox: [42.0, 42.9, 0.6, 2.6] },
  { name: 'Kanada: Avalanche Canada', url: 'https://avalanche.ca/', bbox: [48, 70, -141, -110] },
  { name: 'USA: avalanche.org', url: 'https://avalanche.org/', bbox: [24, 72, -170, -66] },
  { name: 'Neuseeland: Avalanche Advisory', url: 'https://avalanche.net.nz/', bbox: [-47.5, -34, 166, 179] }
]);

/** Where to read the official report when the app cannot show one. */
export function avalancheServiceLink(lat, lon) {
  const inside = ({ bbox }) => lat >= bbox[0] && lat <= bbox[1] && lon >= bbox[2] && lon <= bbox[3];
  // The boxes of the Italian regions reach into the neighbouring countries
  const { country } = locateWarningArea(lat, lon);
  const own = LINK_ONLY_SERVICES.find((s) => s.country && s.country === country);
  if (own) return { name: own.name, url: own.url };
  const [region] = candidateRegionsForPoint(lat, lon);
  if (region) return { name: region.agency.split(' / ').pop(), url: region.link };
  const service = LINK_ONLY_SERVICES.find(inside);
  return service ? { name: service.name, url: service.url } : { name: 'Europäische Lawinenwarndienste', url: 'https://www.avalanches.org/' };
}

export function microRegionUrl(regionId) {
  return `https://regions.avalanches.org/micro-regions/${regionId}_micro-regions.geojson.json`;
}

export function candidateRegionsForPoint(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
  return AVALANCHE_REGIONS.filter(({ bbox }) => lat >= bbox[0] && lat <= bbox[1] && lon >= bbox[2] && lon <= bbox[3]);
}

/** EAWS keeps retired polygons in the same file: start_date is inclusive, end_date exclusive. */
function isRegionActive(props, dateKey) {
  if (props.start_date && String(props.start_date).slice(0, 10) > dateKey) return false;
  if (props.end_date && String(props.end_date).slice(0, 10) <= dateKey) return false;
  return true;
}

/** @returns {string|null} id of the micro-region containing the point on that date */
export function findMicroRegionId(geojson, lat, lon, dateKey) {
  const features = geojson && Array.isArray(geojson.features) ? geojson.features : [];
  const hit = features.find((f) => f?.properties?.id
    && isRegionActive(f.properties, dateKey)
    && pointInGeoJsonGeom(lon, lat, f.geometry));
  return hit ? String(hit.properties.id) : null;
}

/** All bulletins that list exactly this micro-region. */
export function findBulletinsForRegion(data, microRegionId) {
  const bulletins = data && Array.isArray(data.bulletins) ? data.bulletins : [];
  if (!microRegionId) return [];
  return bulletins.filter((b) => Array.isArray(b?.regions)
    && b.regions.some((r) => String(r?.regionID || '') === microRegionId));
}

/** Calendar date and hour in the Alps, independent of the device time zone. */
export function alpineDateParts(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(nowMs));
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return { dateKey: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/**
 * Newest file first. From the late afternoon it already covers the next day, so the
 * files of today and tomorrow are read as well.
 */
export function bulletinUrlsForRegion(region, nowMs = Date.now()) {
  const today = alpineDateParts(nowMs).dateKey;
  const tomorrow = alpineDateParts(nowMs + 86400000).dateKey;
  const { hour } = alpineDateParts(nowMs);
  return [region.file(null), region.file(today), ...(hour >= 16 ? [region.file(tomorrow)] : [])];
}

/**
 * The bulletin for the time span of a day: `current` or the already published `upcoming` one.
 * When both touch the day, the one covering more of it wins.
 */
export function bulletinForSpan(bulletin, startMs, endMs) {
  if (!bulletin) return null;
  const overlap = (b) => (b ? Math.min(endMs, b.validEndMs) - Math.max(startMs, b.validStartMs) : 0);
  const best = overlap(bulletin.upcoming) > overlap(bulletin) ? bulletin.upcoming : bulletin;
  return overlap(best) > 0 ? best : null;
}

/** Official level for an altitude and time of day, exactly as published. */
export function ratingAt(bulletin, elevationM, isAfternoon) {
  const ratings = Array.isArray(bulletin?.ratings) ? bulletin.ratings : [];
  const period = isAfternoon ? 'later' : 'earlier';
  const levels = ratings
    .filter((r) => r.period === 'all_day' || r.period === period)
    .filter((r) => (r.lower === null || elevationM >= r.lower) && (r.upper === null || elevationM < r.upper))
    .map((r) => r.level);
  if (levels.length) return Math.max(...levels);
  return (isAfternoon ? bulletin?.afternoonDangerLevel : bulletin?.morningDangerLevel) ?? null;
}
