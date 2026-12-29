/**
 * BEST WEATHER — feine Regenvorhersage des Deutschen Wetterdienstes, je halbe Stunde ein Bild
 *
 * Der Dienst rechnet mit ICON-D2-RUC stündlich 27 Stunden und mit ICON-D2 alle drei Stunden 48 Stunden voraus. Seine Dateien kann ein
 * Browser nicht lesen, deshalb rechnet services/rain-map sie stündlich um und legt sie auf GitHub Pages ab. Fehlen sie oder sind sie
 * alt, zeichnet die Karte aus den Rastern in rainSources.js.
 */

import { BLOCK_STEPS, PACK_TILE, PACK_VALUES, tileCount, wetTiles } from './rainPack.js';
import { fetchRain, readRain } from './rainReader.js';
import { D2_RASTER, ICON_D2 } from './rainSources.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const RAIN_MAP_URL = 'https://jonathanmayer1994-netizen.github.io/regenkarte/';
const FORMAT = 2;
export const PACK_STEP_MS = 30 * MINUTE;
/** Jedes Bild zeigt die Rate der ersten Viertelstunde seines Zeitschritts. */
const RATE_MS = 15 * MINUTE;
/** So oft wird nach einem neuen Lauf gefragt, nach einem Ausfall ebenso. */
const CHECK_MS = 10 * MINUTE;
const RETRY_MS = 2 * MINUTE;
/** So lange sagt eine Antwort noch etwas aus, während die nächste unterwegs ist. */
const ANSWER_VALID_MS = HOUR;
const MANIFEST_TIMEOUT_MS = 4 * 1000;
const FILE_TIMEOUT_MS = 15 * 1000;
/** Älter als ein paar ausgefallene Läufe darf eine Vorhersage nicht sein. */
const MAX_AGE = Object.freeze({ ruc: 6 * HOUR, d2: 12 * HOUR });

/** @typedef {{ runMs: number, endMs: number, folder: string, steps: number, blocks: string[] }} PackRun */
/** @type {Partial<Record<'ruc' | 'd2', PackRun>>} */
let runs = {};
let checkedAt = 0;
let hasFailed = false;
let answeredAt = 0;
/** @type {Promise<void> | null} */
let checking = null;

/**
 * Prüft das Verzeichnis. Passt Format oder Raster nicht zur App, gilt es als nicht vorhanden.
 * @param {any} json
 * @returns {Partial<Record<'ruc' | 'd2', PackRun>>}
 */
export function parseManifest(json) {
  const isSameGrid = Object.entries(D2_RASTER).every(([key, value]) => json?.grid?.[key] === value);
  if (json?.format !== FORMAT || !isSameGrid || json.tile !== PACK_TILE || json.blockSteps !== BLOCK_STEPS
    || json.stepMinutes * MINUTE !== PACK_STEP_MS || json.rateMinutes * MINUTE !== RATE_MS) {
    throw new Error('Regenkarte: unbekanntes Format');
  }
  const { tileRows, tileCols } = tileCount(D2_RASTER);
  const parsed = {};
  for (const id of ['ruc', 'd2']) {
    const { run, steps, blocks } = json.models?.[id] || {};
    const runMs = Date.parse(run);
    if (!Number.isFinite(runMs) || !(steps > 0) || !Array.isArray(blocks) || blocks.length !== Math.ceil(steps / BLOCK_STEPS)) continue;
    if (blocks.some((states) => typeof states !== 'string' || states.length !== tileRows * tileCols)) continue;
    const stamp = new Date(runMs).toISOString().slice(0, 13).replace(/\D/g, '');
    parsed[id] = { runMs, endMs: runMs + steps * PACK_STEP_MS, folder: `${id}-${stamp}`, steps, blocks };
  }
  return parsed;
}

async function loadManifest() {
  try {
    const res = await fetchRain(`${RAIN_MAP_URL}latest.json`, MANIFEST_TIMEOUT_MS);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    runs = parseManifest(await res.json());
    hasFailed = false;
  } catch (err) {
    hasFailed = true;
    console.warn('[Karte] Regenkarte nicht erreichbar:', err?.message || err);
  }
  answeredAt = Date.now();
}

export const RainPacks = {
  /** Fragt nach einem neuen Lauf, wenn die letzte Antwort alt genug ist. @returns {Promise<void> | null} null, wenn nichts zu tun ist */
  check(nowMs = Date.now()) {
    if (checking) return checking;
    if (checkedAt && nowMs - checkedAt < (hasFailed ? RETRY_MS : CHECK_MS)) return null;
    checkedAt = nowMs;
    checking = loadManifest().finally(() => { checking = null; });
    return checking;
  },

  /**
   * Steht fest, ob es einen Lauf gibt? Wer die App nach Stunden wieder öffnet, wartet auf die neue Antwort, statt solange die
   * viel größeren Ersatzraster zu laden.
   */
  isKnown(nowMs = Date.now()) {
    if (!answeredAt) return false;
    return !checking || nowMs - answeredAt < ANSWER_VALID_MS || Boolean(this.runOf('d2', nowMs) || this.runOf('ruc', nowMs));
  },

  /** Jüngster Lauf eines Modells, solange er nicht zu alt ist. @returns {PackRun | null} */
  runOf(id, nowMs = Date.now()) {
    const run = runs[id];
    return run && nowMs - run.runMs < MAX_AGE[id] && run.endMs > nowMs ? run : null;
  }
};

async function loadTile({ folder }, block, { row, col }) {
  const res = await fetchRain(`${RAIN_MAP_URL}${folder}/${block}-${row}-${col}.bin`, FILE_TIMEOUT_MS);
  // Ein älterer Lauf ist gelöscht: Beim nächsten Mal zuerst nach dem neuen fragen
  if (res.status === 404) checkedAt = 0;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}

/** @param {'ruc' | 'd2'} id @returns {import('./rainSources.js').RainSource['load']} */
const packLoader = (id) => async ({ area, startMs, endMs }, keep) => {
  const run = RainPacks.runOf(id);
  if (!run) throw new Error('kein aktueller Modelllauf');
  const tileArea = {
    row0: Math.floor(area.row0 / PACK_TILE), row1: Math.floor(area.row1 / PACK_TILE),
    col0: Math.floor(area.col0 / PACK_TILE), col1: Math.floor(area.col1 / PACK_TILE)
  };
  for (let ms = startMs; ms < endMs; ms += PACK_STEP_MS) if (ms < run.runMs || ms >= run.endMs) keep(ms, null);
  const blockMs = BLOCK_STEPS * PACK_STEP_MS;
  const first = Math.max(0, Math.floor((startMs - run.runMs) / blockMs));
  // Nacheinander, damit die Zeit der Leiste zuerst kommt; der Block kommt immer ganz, auch wenn nur ein Teil gefragt war
  for (let block = first; block < run.blocks.length && run.runMs + block * blockMs < endMs; block++) {
    const tiles = wetTiles(run.blocks[block], tileArea, D2_RASTER);
    const buffers = await Promise.all(tiles.filter(({ hasFile }) => hasFile).map((tile) => loadTile(run, block, tile)));
    const steps = Math.min(BLOCK_STEPS, run.steps - block * BLOCK_STEPS);
    const rain = await readRain(buffers, { tiles, area: tileArea, raster: D2_RASTER, steps, startMs: run.runMs + block * blockMs });
    for (let step = 0; step < steps; step++) keep(rain.startMs + step * PACK_STEP_MS, rain);
  }
};

/** @param {'ruc' | 'd2'} id @returns {import('./rainSources.js').RainSource} */
const packSource = (id) => ({
  id: `icon-${id}-run`, cellKm: 2, raster: D2_RASTER, tile: PACK_TILE, stepMs: PACK_STEP_MS, centerMs: RATE_MS / 2, maxHours: 200,
  maxFullCells: 75000, blend: 1, shareAt: ICON_D2.shareAt, values: PACK_VALUES, edition: () => RainPacks.runOf(id)?.runMs ?? 0, load: packLoader(id)
});

export const PACK_RUC = packSource('ruc');
export const PACK_D2 = packSource('d2');
