/**
 * BEST WEATHER — Vorhersage für Deutschland, Österreich und die Schweiz aus den eigenen Dateien
 *
 * services/forecast zerlegt die Modelle, die auch Open-Meteo benutzt, stündlich in kleine Dateien. Ein Ort braucht davon rund ein Dutzend. Lässt sich etwas
 * nicht laden oder ist es zu alt, kommt hier nichts, und core/forecast.js fragt Open-Meteo.
 */

import { resilientFetch } from '../../httpClient.js';
import { RELOAD_AFTER_MS } from '../apiBudget.js';
import { pickCell } from './cells.js';
import { gridFileFor, isNearArea, readCellFile, readGridFile, seriesReader } from './files.js';
import { modelsFor } from './models.js';
import { buildResponse } from './response.js';

/** Ablage auf GitHub Pages, ein eigenes Repository neben der Regenkarte */
export const OWN_FORECAST_URL = 'https://jonathanmayer1994-netizen.github.io/vorhersage/';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const FORMAT = 1;
/** Der Ablauf erneuert den Stand mindestens alle zwei Stunden. Ist er älter als das hier, steht der Ablauf still. */
const MAX_AGE_MS = 4 * HOUR;
/** Ein neuer Lauf hat eine neue Adresse; eine geladene Datei muss deshalb nicht noch einmal geladen werden. */
const FILE_TTL_MS = 12 * HOUR;
/** Die Gitter ändern sich nur, wenn ein Wetterdienst sein Modell umbaut. */
const GRID_TTL_MS = 7 * 24 * HOUR;
const TIMEOUT_MS = 9000;

/** @typedef {{ format: number, checked: number, usable: boolean, gridBuilt: number, area: string[], runs: Record<string, number> }} Latest */

/** @param {Latest} latest */
const isUsable = (latest, nowMs) => latest?.format === FORMAT && latest.usable === true && nowMs - latest.checked * 1000 < MAX_AGE_MS;

/** Zellen eines Orts je Gitter */
function loadCells(place, grids, file, latest, signal) {
  const url = `${OWN_FORECAST_URL}${file}?${latest.gridBuilt}`;
  return resilientFetch(url, {
    asBytes: true, ttlMs: GRID_TTL_MS, timeoutMs: TIMEOUT_MS, signal, cacheKey: `${url}#${place.lat},${place.lon},${place.elevation}`,
    transformResponse: (buffer) => {
      const all = readGridFile(buffer);
      return Object.fromEntries(grids.map((grid) => [grid, pickCell(grid, all[grid], place)]));
    }
  });
}

/** Werte einer Zelle; eine Datei von einem älteren Lauf als angekündigt zählt als Ausfall. */
async function loadFields(folder, tileSize, cell, run, signal) {
  const url = `${OWN_FORECAST_URL}${folder}/${Math.floor(cell.id / tileSize)}.bin?${run}`;
  const file = await resilientFetch(url, {
    asBytes: true, ttlMs: FILE_TTL_MS, timeoutMs: TIMEOUT_MS, signal, allowStaleOnError: false, cacheKey: `${url}#${cell.id % tileSize}`,
    transformResponse: (buffer) => {
      const content = readCellFile(buffer, cell.id % tileSize);
      if (content.run < run) throw new Error(`Vorhersage: ${folder} ist noch nicht erneuert`);
      return content;
    }
  });
  return file.fields;
}

/**
 * @param {{ lat: number, lon: number, elevation?: number | null }} where
 * @param {{ hourly: string[], days: number, isMountain?: boolean, isTour?: boolean, signal?: AbortSignal, forceRefresh?: boolean, nowMs?: number,
 *   onMeta?: (meta: { fetchedAt: number, stale: boolean }) => void }} options
 * @returns {Promise<any>} Antwort in der Form von Open-Meteo; null außerhalb des Gebiets, ohne Höhe oder wenn die Dateien nicht gelten
 */
export async function fetchOwnForecast(where, { hourly, days, isMountain = false, isTour = false, signal, forceRefresh = false, nowMs = Date.now(), onMeta }) {
  // Wie in der Anfrage an Open-Meteo: rund 100 m genau und ganze Meter
  const place = { lat: Number(where.lat.toFixed(3)), lon: Number(where.lon.toFixed(3)), elevation: Math.round(where.elevation ?? NaN) };
  if (!isNearArea(place.lat, place.lon) || !Number.isFinite(place.elevation)) return null;
  const latest = await resilientFetch(`${OWN_FORECAST_URL}latest.json`, {
    ttlMs: RELOAD_AFTER_MS, timeoutMs: TIMEOUT_MS, signal, forceRefresh, minAgeMs: MINUTE, allowStaleOnError: false, onMeta
  });
  const gridFile = isUsable(latest, nowMs) ? gridFileFor(place.lat, place.lon, latest.area) : null;
  if (!gridFile) return null;

  const models = modelsFor(place);
  const cells = await loadCells(place, models.map(({ grid }) => grid), gridFile, latest, signal);
  if (models.some(({ grid, name }) => !cells[grid] || !latest.runs[name])) return null;
  const loaded = await Promise.all(models.map(async ({ name, grid, tile, high }) => {
    const parts = await Promise.all([
      loadFields(name, tile, cells[grid], latest.runs[name], signal),
      isMountain && high ? loadFields(`${name}-high`, high, cells[grid], latest.runs[name], signal) : {}
    ]);
    return [name, { cell: cells[grid], read: seriesReader({ fields: Object.assign({}, ...parts) }) }];
  }));
  return buildResponse(Object.fromEntries(loaded), place, { hourly, days, hasQuarters: !isTour, hasHighLayers: isMountain, nowMs });
}
