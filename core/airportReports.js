/**
 * BEST WEATHER — Wettermeldungen der Flughäfen (METAR) aus dem Archiv des Iowa Environmental Mesonet
 *
 * Ein Abruf liefert die letzten zwei Wochen, also die jüngste Messung und alles, woraus localTemperature.js lernt.
 * Übermittelt werden nur Kennungen von Flughäfen, keine Koordinaten.
 */

import { resilientFetch } from '../httpClient.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const HISTORY_DAYS = 15;
const REPORTS_URL = 'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py';

/** @type {Promise<Array<{ id: string, name: string, lat: number, lon: number, elevation: number }>> | null} */
let airports = null;

/** Die Liste ist groß und wird nur gebraucht, wo kein Messnetz eines Landes hilft. */
export function loadAirports() {
  airports ||= import('../data/airports.js').then(({ AIRPORTS }) => AIRPORTS.split('\n').map((line) => {
    const [id, lat, lon, elevation, name] = line.split('|');
    return { id, name, lat: Number(lat), lon: Number(lon), elevation: Number(elevation) };
  })).catch((err) => {
    airports = null;
    throw err;
  });
  return airports;
}

/** Feste Tagesgrenzen, damit dieselbe Adresse den ganzen Tag gilt. */
export function airportReportsUrl(ids, nowMs) {
  const day = (ms) => `${new Date(ms).toISOString().slice(0, 10)}T00:00Z`;
  return `${REPORTS_URL}?${ids.map((id) => `station=${encodeURIComponent(id)}`).join('&')}&data=tmpc&sts=${day(nowMs - HISTORY_DAYS * DAY)}&ets=${day(nowMs + DAY)}` +
    '&tz=UTC&format=onlycomma&latlon=no&missing=empty&report_type=3';
}

/** CSV → Kennung → Paare aus Unix-Sekunden und Temperatur, älteste zuerst */
export function parseAirportReports(csv) {
  /** @type {Record<string, Array<[number, number]>>} */
  const reports = {};
  for (const line of String(csv).split('\n').slice(1)) {
    const [id, valid, tmpc] = line.trim().split(',');
    const timeS = Date.parse(`${String(valid).replace(' ', 'T')}:00Z`) / 1000;
    if (!tmpc || !Number.isFinite(timeS) || !Number.isFinite(Number(tmpc))) continue;
    (reports[id] ||= []).push([timeS, Number(tmpc)]);
  }
  Object.values(reports).forEach((list) => list.sort((a, b) => a[0] - b[0]));
  return reports;
}

export function fetchAirportReports(ids, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now() } = {}) {
  return resilientFetch(airportReportsUrl(ids, nowMs), {
    ttlMs: 20 * MINUTE, staleTtlMs: 90 * MINUTE, timeoutMs: 9000, asText: true, optional: true, signal, forceRefresh, transformResponse: parseAirportReports
  });
}
