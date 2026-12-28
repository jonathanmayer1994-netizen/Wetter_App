/**
 * BEST WEATHER — Gemessene Temperaturen einer Station in den letzten zwei Wochen
 *
 * Einheitlich als Paare aus Unix-Sekunden (volle Stunde) und °C, gleich aus welchem Messnetz. Lücken bleiben Lücken.
 */

import { resilientFetch } from '../httpClient.js';
import { fetchAirportReports } from './airportReports.js';

const HOUR_S = 3600;
const HOUR = HOUR_S * 1000;
const DAY = 24 * HOUR;
const HISTORY_DAYS = 15;
/** Meldungen kurz vor oder nach der vollen Stunde zählen für sie; Flughäfen melden oft um zehn vor. */
const NEAR_FULL_HOUR_S = 1000;
const TAWES_URL = 'https://dataset.api.hub.geosphere.at/v1/station/historical/tawes-v1-10min';
const SWISS_URL = 'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn';
/** Die Datei wächst das Jahr über auf 1,3 MB. Am Ende stehen die jüngsten Tage, eine Zeile hat rund 140 Zeichen. */
const SWISS_TAIL_BYTES = 60000;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** @typedef {Array<[number, number]>} Readings */

/** Bright Sky füllt Lücken mit anderen Stationen auf; solche Werte zählen nicht. */
export function parseDwdHistory(json, stationId) {
  const own = new Set((json?.sources || []).filter((s) => s.dwd_station_id === stationId).map((s) => s.id));
  /** @type {Readings} */
  const readings = [];
  for (const row of json?.weather || []) {
    if (finite(row.temperature) && own.has(row.fallback_source_ids?.temperature ?? row.source_id)) readings.push([Date.parse(row.timestamp) / 1000, row.temperature]);
  }
  return readings;
}

/** Zehn-Minuten-Werte, davon die zur vollen Stunde */
export function parseTawesHistory(json) {
  const values = json?.features?.[0]?.properties?.parameters?.TL?.data || [];
  return (json?.timestamps || []).map((t, i) => /** @type {[number, number]} */ ([Date.parse(t) / 1000, values[i]]))
    .filter(([s, v]) => s % HOUR_S === 0 && finite(v));
}

/** Zeilen wie „DAV;27.12.2026 23:00;-2.6;…“ (UTC); die erste ist meist abgeschnitten. */
export function parseSwissHistory(csv) {
  return [...String(csv).matchAll(/^[A-Z]{3};(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):00;(-?\d+(?:\.\d+)?);/gm)]
    .map(([, day, month, year, hour, value]) => /** @type {[number, number]} */ ([Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour)) / 1000, Number(value)]));
}

/** Meldungen zu beliebigen Minuten der nächstliegenden vollen Stunde zuordnen; je Stunde zählt die nächste. */
export function toFullHours(readings) {
  const nearest = new Map();
  for (const [timeS, value] of readings) {
    const hourS = Math.round(timeS / HOUR_S) * HOUR_S;
    const gap = Math.abs(timeS - hourS);
    if (gap <= NEAR_FULL_HOUR_S && gap < (nearest.get(hourS)?.gap ?? Infinity)) nearest.set(hourS, { gap, value });
  }
  return new Map([...nearest].map(([hourS, { value }]) => [hourS, value]));
}

/** @type {Record<string, (id: string, options: LoadOptions & { nowMs: number }) => Promise<Readings>>} */
const LOADERS = {
  DE: (id, { signal, nowMs }) => resilientFetch(
    `https://api.brightsky.dev/weather?dwd_station_id=${encodeURIComponent(id)}&date=${isoDay(nowMs - HISTORY_DAYS * DAY)}&last_date=${isoDay(nowMs + DAY)}&tz=UTC`,
    { ttlMs: 6 * HOUR, optional: true, signal, transformResponse: (json) => parseDwdHistory(json, id) }
  ),
  AT: (id, { signal, nowMs }) => resilientFetch(
    `${TAWES_URL}?parameters=TL&station_ids=${encodeURIComponent(id)}&start=${isoDay(nowMs - HISTORY_DAYS * DAY)}T00:00&end=${isoDay(nowMs + DAY)}T00:00`,
    { ttlMs: 6 * HOUR, optional: true, signal, transformResponse: parseTawesHistory }
  ),
  CH: (id, { signal }) => {
    const abbr = encodeURIComponent(id.toLowerCase());
    return resilientFetch(`${SWISS_URL}/${abbr}/ogd-smn_${abbr}_h_recent.csv`, {
      ttlMs: 6 * HOUR, optional: true, asText: true, headers: { Range: `bytes=-${SWISS_TAIL_BYTES}` }, signal, transformResponse: parseSwissHistory
    });
  },
  // „EGLL,EGLC:EGLL“: dieselbe Abfrage wie für die jüngste Messung, also aus dem Zwischenspeicher
  METAR: async (id, options) => {
    const [asked, station] = id.split(':');
    return (await fetchAirportReports(asked.split(','), options))[station] || [];
  }
};

/**
 * @param {string} historyId Messnetz und Kennung aus measurements.js, z. B. „AT:11120“
 * @returns {Promise<Map<number, number>>} Unix-Sekunden der vollen Stunde → °C
 */
export async function fetchStationHistory(historyId, /** @type {LoadOptions} */ { signal, nowMs = Date.now() } = {}) {
  const split = historyId.indexOf(':');
  const load = LOADERS[historyId.slice(0, split)];
  return load ? toFullHours(await load(historyId.slice(split + 1), { signal, nowMs })) : new Map();
}
