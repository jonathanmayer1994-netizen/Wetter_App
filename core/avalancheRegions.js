/**
 * BEST WEATHER — Welcher Lawinenbericht für einen Punkt gilt
 *
 * Amtlich ist ein Bericht nur, wenn der Punkt in einer Warnregion liegt, die der Bericht selbst nennt. Einen
 * Ersatz durch die nächste Region oder den ersten Bericht gibt es nicht: Ohne Treffer kein amtlicher Bericht.
 *
 * Umrisse: https://regions.avalanches.org (EAWS, CC0). Berichte: CAAMLv6.
 */

import { locateWarningArea } from './geo/areaLookup.js';

/** Jeder Warndienst veröffentlicht eigene Dateien; {day} ist das Datum des Berichts. */
const publisher = (base, file) => (day) => (day ? `${base}/${day}/${day}_${file}` : `${base}/latest/${file}`);
const euregio = publisher('https://avalanche.report/bulletins', 'EUREGIO_de_CAAMLv6.json');
const austria = (id) => publisher(`https://static.${id.toLowerCase()}.lawinen-warnung.eu/bulletins`, `${id}_de_CAAMLv6.json`);

/**
 * bbox = [latMin, latMax, lonMin, lonMax], von den aktuellen Flächen nach außen gerundet.
 * Nur Dienste, deren Berichte weiterverwendet werden dürfen (CC BY 4.0). AINEVA nennt keine Lizenz und ist nur verlinkt.
 */
const AVALANCHE_REGIONS = Object.freeze([
  { id: 'DE-BY', agency: 'LWD Bayern', bbox: [47.26, 47.84, 9.96, 13.11], file: austria('DE-BY'), link: 'https://lawinenwarndienst.bayern.de/' },
  { id: 'AT-07', agency: 'LWD Tirol / avalanche.report', bbox: [46.64, 47.75, 10.09, 12.97], file: euregio, link: 'https://lawinen.report/' },
  { id: 'AT-08', agency: 'LWD Vorarlberg', bbox: [46.83, 47.61, 9.52, 10.25], file: austria('AT-08'), link: 'https://at-08.lawinen-warnung.eu/' },
  { id: 'AT-05', agency: 'LWD Salzburg', bbox: [46.93, 47.84, 12.07, 14.01], file: austria('AT-05'), link: 'https://at-05.lawinen-warnung.eu/' },
  { id: 'AT-02', agency: 'LWD Kärnten', bbox: [46.36, 47.14, 12.65, 15.08], file: publisher('https://avalanche.report/bulletins', 'AT-02_de_CAAMLv6.json'), link: 'https://lawinen.report/' },
  { id: 'AT-06', agency: 'LWD Steiermark', bbox: [46.63, 47.84, 13.55, 16.18], file: austria('AT-06'), link: 'https://at-06.lawinen-warnung.eu/' },
  { id: 'AT-04', agency: 'LWD Oberösterreich', bbox: [47.45, 47.98, 13.43, 14.78], file: austria('AT-04'), link: 'https://at-04.lawinen-warnung.eu/' },
  { id: 'AT-03', agency: 'LWD Niederösterreich', bbox: [47.41, 48.18, 14.46, 16.38], file: austria('AT-03'), link: 'https://at-03.lawinen-warnung.eu/' },
  { id: 'IT-32-BZ', agency: 'LWD Südtirol / avalanche.report', bbox: [46.21, 47.10, 10.37, 12.49], file: euregio, link: 'https://lawinen.report/' },
  { id: 'IT-32-TN', agency: 'Meteotrentino / avalanche.report', bbox: [45.66, 46.54, 10.44, 11.97], file: euregio, link: 'https://lawinen.report/' }
]);

/** Nur verlinkte Dienste: Die Weiterverwendung ihrer Berichte ist nicht erlaubt oder nicht geklärt. */
const LINK_ONLY_SERVICES = Object.freeze([
  { country: 'CH', name: 'Schweiz: SLF', url: 'https://www.slf.ch/de/lawinenbulletin-und-schneesituation/', bbox: [45.75, 47.85, 5.9, 10.55] },
  { country: 'IT', name: 'Italien: AINEVA', url: 'https://bollettini.aineva.it/', bbox: [43.7, 47.1, 6.6, 13.8] },
  { country: 'FR', name: 'Frankreich: Météo-France', url: 'https://meteofrance.com/meteo-montagne', bbox: [41.3, 46.5, -1.9, 9.6] },
  { country: 'SI', name: 'Slowenien: ARSO', url: 'https://meteo.arso.gov.si/met/sl/weather/bulletin/mountain/avalanche/', bbox: [45.4, 46.9, 13.3, 16.7] },
  { country: 'NO', name: 'Norwegen: Varsom', url: 'https://www.varsom.no/', bbox: [57.9, 81, 4, 31.5] },
  { name: 'Schweden: Lavinprognoser', url: 'https://www.lavinprognoser.se/', bbox: [60, 69.1, 11.8, 24.2] },
  { name: 'Katalonien: ICGC', url: 'https://www.icgc.cat/', bbox: [42.0, 42.9, 0.6, 2.6] },
  { name: 'Kanada: Avalanche Canada', url: 'https://avalanche.ca/', bbox: [48, 70, -141, -110] },
  { name: 'USA: avalanche.org', url: 'https://avalanche.org/', bbox: [24, 72, -170, -66] },
  { name: 'Neuseeland: Avalanche Advisory', url: 'https://avalanche.net.nz/', bbox: [-47.5, -34, 166, 179] }
]);

/** Wo der amtliche Bericht steht, wenn die App keinen zeigen kann. */
export function avalancheServiceLink(lat, lon) {
  const inside = ({ bbox }) => lat >= bbox[0] && lat <= bbox[1] && lon >= bbox[2] && lon <= bbox[3];
  // Die Rechtecke der Regionen reichen in die Nachbarländer
  const area = locateWarningArea(lat, lon);
  const country = area.isInside ? area.country : null;
  const own = area.nearNames.includes('trentinoaltoadige') ? null : LINK_ONLY_SERVICES.find((s) => s.country && s.country === country);
  if (own) return { name: own.name, url: own.url };
  const regions = candidateRegionsForPoint(lat, lon);
  const region = regions.find((r) => r.id.startsWith('IT') === (country === 'IT')) || regions[0];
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

/** EAWS lässt abgelöste Flächen in der Datei: start_date zählt mit, end_date nicht. */
export function isRegionActive(props, dateKey) {
  if (props.start_date && String(props.start_date).slice(0, 10) > dateKey) return false;
  if (props.end_date && String(props.end_date).slice(0, 10) <= dateKey) return false;
  return true;
}

/** Alle Berichte, die genau diese Warnregion nennen. */
export function findBulletinsForRegion(data, microRegionId) {
  const bulletins = data && Array.isArray(data.bulletins) ? data.bulletins : [];
  if (!microRegionId) return [];
  return bulletins.filter((b) => Array.isArray(b?.regions)
    && b.regions.some((r) => String(r?.regionID || '') === microRegionId));
}

/** Datum und Stunde in den Alpen, unabhängig von der Zeitzone des Geräts. */
export function alpineDateParts(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(nowMs));
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return { dateKey: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/**
 * Neueste Datei zuerst. Ab dem späten Nachmittag gilt sie schon für den nächsten Tag, deshalb liest die App
 * auch die Dateien von heute und morgen.
 */
export function bulletinUrlsForRegion(region, nowMs = Date.now()) {
  const today = alpineDateParts(nowMs).dateKey;
  const tomorrow = alpineDateParts(nowMs + 86400000).dateKey;
  const { hour } = alpineDateParts(nowMs);
  return [region.file(null), region.file(today), ...(hour >= 16 ? [region.file(tomorrow)] : [])];
}

/**
 * Der Bericht für einen Zeitraum: der laufende (`current`) oder der schon veröffentlichte nächste (`upcoming`).
 * Berühren beide den Tag, zählt der, der mehr davon abdeckt.
 */
export function bulletinForSpan(bulletin, startMs, endMs) {
  if (!bulletin) return null;
  const overlap = (b) => (b ? Math.min(endMs, b.validEndMs) - Math.max(startMs, b.validStartMs) : 0);
  const best = overlap(bulletin.upcoming) > overlap(bulletin) ? bulletin.upcoming : bulletin;
  return overlap(best) > 0 ? best : null;
}

/** Amtliche Stufe für Höhe und Tageszeit, genau wie veröffentlicht. Ohne bekannte Höhe zählt die höchste, für nicht bewertete Höhen keine. */
export function ratingAt(bulletin, elevationM, isAfternoon) {
  const period = isAfternoon ? 'later' : 'earlier';
  const levels = (bulletin?.ratings || [])
    .filter((r) => r.period === 'all_day' || r.period === period)
    .filter((r) => !Number.isFinite(elevationM) || ((r.lower === null || elevationM >= r.lower) && (r.upper === null || elevationM < r.upper)))
    .map((r) => r.level);
  return levels.length ? Math.max(...levels) : null;
}
