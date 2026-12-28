/**
 * BEST WEATHER — Orte finden und benennen
 *
 * Suche und Höhen kommen von Open-Meteo, der Ortsname zum eigenen Standort von BigDataCloud. Alle Koordinaten sind auf
 * etwa 100 m gerundet. Eine unbekannte Höhe bleibt leer; dann rechnet der Wetterdienst mit seinem Geländemodell.
 */

import { resilientFetch } from '../httpClient.js';

const DAY = 24 * 60 * 60 * 1000;
/** Orte und Höhen ändern sich kaum; so bleibt eine wiederholte Suche auch ohne Netz möglich. */
const KEEP = { ttlMs: 30 * DAY, staleTtlMs: 180 * DAY };
/** GeoNames-Arten für Gipfel, Grate und Pässe; Hügel darunter brauchen keine Bergansicht. */
const PEAK_TYPES = /^(MT|MTS|PK|PKS|PASS|RDGE|HLL|HLLS|VLC|SPUR)$/;
const MOUNTAIN_FROM_M = 600;
const HIGH_PLACE_FROM_M = 1300;
const NEARBY_COUNTRIES = new Set(['DE', 'AT', 'CH', 'IT', 'LI', 'FR']);

const round = (degrees) => Number(degrees).toFixed(3);
/** GeoNames kennzeichnet fehlende Höhen mit -9999. */
const heightOrNull = (m) => (typeof m === 'number' && Number.isFinite(m) && m > -500 ? Math.round(m) : null);

export function isMountainPlace(featureCode = '', elevation = null) {
  if (PEAK_TYPES.test(featureCode)) return elevation === null || elevation >= MOUNTAIN_FROM_M;
  return !featureCode.startsWith('PPL') && elevation !== null && elevation >= HIGH_PLACE_FROM_M;
}

/** „Oberstdorf · Bayern, Deutschland“ */
function describeRegion({ name, admin1, admin2, admin3, admin4, country }) {
  const area = [admin4, admin3, admin2].find((part) => part && part.trim().toLowerCase() !== name.toLowerCase());
  return [area, [admin1, country].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
}

function toPlace(result) {
  const elevation = heightOrNull(result.elevation);
  const isMountain = isMountainPlace(result.feature_code, elevation);
  return {
    name: result.name,
    lat: result.latitude,
    lon: result.longitude,
    elevation,
    country: result.country || '',
    regionLabel: describeRegion(result),
    postcode: isMountain ? '' : String(result.postcodes?.[0] || '').trim(),
    isMountain
  };
}

const MAX_HITS = 10;

/** Bekannte Orte und hohe Gipfel zuerst; ein genau passender Name und die Nähe zu den Alpen zählen mit. */
function rankOf({ name, population = 0, country_code: country, feature_code: type, elevation }, query) {
  let rank = 20 * Math.log10(1 + population);
  if (NEARBY_COUNTRIES.has(country)) rank += 60;
  if (name.toLowerCase() === query.toLowerCase()) rank += 60;
  if (type === 'MT' || type === 'PK') rank += 40 + Math.max(0, heightOrNull(elevation) ?? 0) / 100;
  if (type === 'PPLA' || type === 'PPLC') rank += 10;
  return rank;
}

/** Der Dienst sortiert angefangene Namen nicht nach Bedeutung. Deshalb kommen viele Treffer, und die besten bleiben. */
export async function searchPlaces(query, /** @type {LoadOptions} */ { signal } = {}) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=100&language=de&format=json`;
  const { results = [] } = await resilientFetch(url, { ...KEEP, signal });
  return results.map((r) => ({ place: toPlace(r), rank: rankOf(r, query) }))
    .sort((a, b) => b.rank - a.rank).slice(0, MAX_HITS).map(({ place }) => place);
}

/** „47.42, 10.98“ als Koordinaten; null, wenn der Text keine sind. */
export function parseCoordinates(text) {
  const match = String(text).trim().match(/^([-+]?\d{1,2}(?:\.\d+)?)[,;\s]+([-+]?\d{1,3}(?:\.\d+)?)$/);
  if (!match) return null;
  const [lat, lon] = [Number(match[1]), Number(match[2])];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export async function fetchElevation(lat, lon, /** @type {LoadOptions} */ { signal } = {}) {
  try {
    const data = await resilientFetch(`https://api.open-meteo.com/v1/elevation?latitude=${round(lat)}&longitude=${round(lon)}`, { ...KEEP, signal });
    return heightOrNull(data?.elevation?.[0]);
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

/** Ort zu eingegebenen Koordinaten */
export async function placeAt({ lat, lon }, options) {
  const elevation = await fetchElevation(lat, lon, options);
  return { name: `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`, lat, lon, elevation, country: '', regionLabel: 'Koordinaten', postcode: '', isMountain: elevation >= 1000 };
}

/** Name der Gemeinde an einer Stelle; null, wenn der Dienst nicht antwortet. */
export async function fetchPlaceName(lat, lon) {
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${round(lat)}&longitude=${round(lon)}&localityLanguage=de`;
    const data = await resilientFetch(url, KEEP);
    return data?.locality || data?.city || data?.principalSubdivision || null;
  } catch (_) {
    return null;
  }
}
