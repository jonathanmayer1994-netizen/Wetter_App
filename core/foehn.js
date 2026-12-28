/**
 * BEST WEATHER — Hinweis auf Föhn
 *
 * Der Druckunterschied zwischen Bozen und Innsbruck ist der übliche Anhaltspunkt für Föhn in Tirol,
 * Vorarlberg, im Allgäu und in Bayern (Südföhn) sowie in Südtirol (Nordföhn). Es ist ein Hinweis,
 * er verändert keine Vorhersagewerte.
 */

import { resilientFetch } from '../httpClient.js';
import { RELOAD_AFTER_MS } from './apiBudget.js';

const URL_PRESSURE = 'https://api.open-meteo.com/v1/forecast?latitude=46.50,47.26&longitude=11.35,11.40&current=pressure_msl';
const inBox = ({ lat, lon }, latMin, latMax, lonMin, lonMax) => lat >= latMin && lat <= latMax && lon >= lonMin && lon <= lonMax;
const isNorthSide = (p) => inBox(p, 46.95, 47.9, 9.4, 13.5);
const isSouthSide = (p) => inBox(p, 45.9, 46.95, 10, 13);

/** @param {number} deltaHpa Luftdruck in Bozen minus Innsbruck */
export function describeFoehn(deltaHpa, place) {
  if (!Number.isFinite(deltaHpa)) return null;
  const amount = Math.abs(deltaHpa).toLocaleString('de-DE', { maximumFractionDigits: 1 });
  const strong = Math.abs(deltaHpa) >= 8;
  if (deltaHpa >= 4 && isNorthSide(place)) {
    return { kind: 'south', strong, label: strong ? 'Südföhn, Sturmböen möglich' : 'Südföhn möglich', reason: `Luftdruck in Bozen ${amount} hPa höher als in Innsbruck` };
  }
  if (deltaHpa <= -4 && isSouthSide(place)) {
    return { kind: 'north', strong, label: strong ? 'Nordföhn, Sturmböen möglich' : 'Nordföhn möglich', reason: `Luftdruck in Innsbruck ${amount} hPa höher als in Bozen` };
  }
  return null;
}

/** Föhnhinweis für den Ort oder null; fragt nur dort nach, wo der Druckunterschied etwas aussagt. */
export async function fetchFoehnHint(place, /** @type {LoadOptions} */ { signal, forceRefresh = false } = {}) {
  if (!isNorthSide(place) && !isSouthSide(place)) return null;
  let fetchedAtMs = Date.now();
  const res = await resilientFetch(URL_PRESSURE, {
    ttlMs: 60 * 60 * 1000, minAgeMs: RELOAD_AFTER_MS, signal, forceRefresh, onMeta: (meta) => { fetchedAtMs = meta.fetchedAt; }
  });
  const [south, north] = (Array.isArray(res) ? res : []).map((r) => r?.current?.pressure_msl);
  const hint = typeof south === 'number' && typeof north === 'number' ? describeFoehn(Math.round((south - north) * 10) / 10, place) : null;
  return hint && { ...hint, fetchedAtMs };
}
