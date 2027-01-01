/**
 * BEST WEATHER — Radarbilder der Karte laden
 *
 * Alle fünf Minuten gibt es neue Bilder. Geladen wird nur die Gegend, die die Karte zeigt (radarBox.js), und erst neu, wenn
 * jemand sie daraus hinausschiebt. Bis dahin und bei einem Ausfall bleiben die bisherigen Bilder stehen.
 */

import { RADAR_STEP_MS, buildRadarUrl, isInRadarCoverage, parseRadarResponse } from '../../core/dwdRadar.js';
import { resilientFetch } from '../../httpClient.js';
import { DwdRadarStore } from './dwdRadarStore.js';
import { holdsView, isInBox, radarBoxFor } from './radarBox.js';

/** @typedef {import('../../core/dwdRadar.js').RadarBox} RadarBox */
/** @typedef {import('./pointGrid.js').Bounds} Bounds */

const RETRY_MS = 60 * 1000;
const slotOf = (ms) => Math.floor(ms / RADAR_STEP_MS);

/** @type {{ frames: ReturnType<typeof parseRadarResponse>, box: RadarBox | null, slot: number }} */
let loaded = { frames: [], box: null, slot: -1 };
let tried = { url: '', atMs: 0 };
/** @type {{ box: RadarBox, controller: AbortController, promise: Promise<boolean> } | null} */
let loading = null;

export const loadedRadarFrames = () => loaded.frames;

/** Misst hier ein Radar, und liegt der Ort in den geladenen Bildern? Vor dem ersten Laden zählt nur die Messung. */
export const hasRadarAt = (lat, lon) => isInRadarCoverage(lat, lon) && (!loaded.box || isInBox(loaded.box, lat, lon));

async function load(url, box, nowMs, signal) {
  try {
    // Nichts zwischenspeichern: Die Bilder liegen schon hier, und ein alter anderer Ausschnitt läge an der falschen Stelle
    const json = await resilientFetch(url, { ttlMs: 0, timeoutMs: 15000, persist: false, signal });
    const frames = parseRadarResponse(json, box);
    DwdRadarStore.setFrames(frames);
    loaded = { frames, box, slot: slotOf(nowMs) };
    return true;
  } catch (err) {
    if (err?.name !== 'AbortError') console.warn('[Karte] DWD-Radar nicht erreichbar:', err?.message || err);
    return false;
  }
}

/**
 * Lädt neue Bilder, wenn es welche gibt oder die Karte über die geladenen hinausragt.
 * @param {Bounds} bounds
 * @param {{ force?: boolean, nowMs?: number }} [options]
 * @returns {Promise<boolean>} true, wenn neue Bilder da sind
 */
export function refreshRadar(bounds, { force = false, nowMs = Date.now() } = {}) {
  if (loading && holdsView(loading.box, bounds)) return loading.promise;
  const box = radarBoxFor(bounds);
  const isCurrent = loaded.box && loaded.slot === slotOf(nowMs) && holdsView(loaded.box, bounds);
  if (!box || (isCurrent && !force)) return Promise.resolve(false);
  const url = buildRadarUrl(nowMs, box);
  if (!force && url === tried.url && nowMs - tried.atMs < RETRY_MS) return Promise.resolve(false);

  // Die Karte ist schon woanders; den Rest der alten Antwort braucht niemand mehr
  loading?.controller.abort();
  tried = { url, atMs: nowMs };
  const controller = new AbortController();
  const current = { box, controller, promise: load(url, box, nowMs, controller.signal).finally(() => { if (loading === current) loading = null; }) };
  loading = current;
  return current.promise;
}
