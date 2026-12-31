/**
 * BEST WEATHER — Regenverlauf am Ort aus dem DWD-Radar
 *
 * Eine Stunde Messung und zwei Stunden Vorhersage in 5-Minuten-Schritten für genau einen Punkt
 * (rund 500 Byte). Außerhalb der Radarabdeckung gibt es null statt eines falschen „trocken“.
 */

import { resilientFetch } from '../httpClient.js';
import { isInRadarCoverage, RADAR_STEP_MS } from './dwdRadar.js';

const MINUTE = 60 * 1000;
/** Älter darf die letzte Messung nicht sein, sonst gilt nur noch die Modellvorhersage. */
export const RADAR_MAX_AGE_MS = 25 * MINUTE;

export function parsePointRadar(json, nowMs = Date.now()) {
  const pos = json?.latlon_position;
  if (!Array.isArray(json?.radar) || !pos) return null;
  const x = Math.round(pos.x);
  const y = Math.round(pos.y);
  const steps = [];
  let runMs = 0;
  for (const frame of json.radar) {
    const ms = Date.parse(frame.timestamp);
    const run = Date.parse(String(frame.source || '').split('::').pop());
    const raw = frame.precipitation_5?.[y]?.[x];
    if (!Number.isFinite(ms) || typeof raw !== 'number') continue;
    if (Number.isFinite(run)) runMs = Math.max(runMs, run);
    // 0,01 mm je 5 Minuten → mm je Stunde
    steps.push({ ms, rate: Math.round(raw * 1.2) / 10, isForecast: ms > run });
  }
  if (steps.length < 6 || nowMs - runMs > RADAR_MAX_AGE_MS) return null;
  return { runMs, steps: steps.sort((a, b) => a.ms - b.ms) };
}

/** Adresse für einen Ort oder null, wenn das Radar ihn nicht abdeckt. */
export function rainRadarUrl({ lat, lon }, nowMs = Date.now()) {
  if (!isInRadarCoverage(lat, lon)) return null;
  const base = Math.floor(nowMs / RADAR_STEP_MS) * RADAR_STEP_MS;
  const iso = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
  return `https://api.brightsky.dev/radar?lat=${Number(lat).toFixed(3)}&lon=${Number(lon).toFixed(3)}&distance=1000&format=plain` +
    `&date=${iso(base - 65 * MINUTE)}&last_date=${iso(base + 125 * MINUTE)}`;
}

export async function fetchRainRadar(place, /** @type {LoadOptions} */ { signal, nowMs = Date.now() } = {}) {
  const url = rainRadarUrl(place, nowMs);
  if (!url) return null;
  return parsePointRadar(await resilientFetch(url, { ttlMs: 5 * MINUTE, timeoutMs: 6000, persist: false, signal }), nowMs);
}

/** Regenrate des Radars zu einem Zeitpunkt oder null. */
export function radarRateAt(radar, ms) {
  const step = radar?.steps.find((s) => Math.abs(s.ms - ms) <= RADAR_STEP_MS / 2);
  return step ? step.rate : null;
}
