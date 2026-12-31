/**
 * BEST WEATHER — feine Regenvorhersage des Deutschen Wetterdienstes, je halbe Stunde ein Bild
 *
 * Der Dienst rechnet mit ICON-D2-RUC stündlich 27 Stunden und mit ICON-D2 alle drei Stunden 48 Stunden voraus. Seine Dateien kann ein
 * Browser nicht lesen, deshalb rechnet services/rain-map sie stündlich um und legt sie auf GitHub Pages ab. Fehlen sie oder sind sie
 * alt, zeichnet die Karte aus den Rastern in rainSources.js.
 */

import { MapFiles, runFolder } from './mapFiles.js';
import { BLOCK_STEPS, PACK_TILE, PACK_VALUES, tileCount, wetTiles } from './rainPack.js';
import { readRain } from './rainReader.js';
import { D2_RASTER, ICON_D2 } from './rainSources.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const FORMAT = 2;
export const PACK_STEP_MS = 30 * MINUTE;
/** Jedes Bild zeigt die Rate der ersten Viertelstunde seines Zeitschritts. */
const RATE_MS = 15 * MINUTE;
/** Älter als ein paar ausgefallene Läufe darf eine Vorhersage nicht sein. */
const MAX_AGE = Object.freeze({ ruc: 6 * HOUR, d2: 12 * HOUR });

/** @typedef {{ runMs: number, endMs: number, folder: string, steps: number, blocks: string[] }} PackRun */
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
    parsed[id] = { runMs, endMs: runMs + steps * PACK_STEP_MS, folder: runFolder(id, runMs), steps, blocks };
  }
  return parsed;
}

/** @type {{ manifest: any, runs: Partial<Record<'ruc' | 'd2', PackRun>> }} */
let known = { manifest: null, runs: {} };

/** Läufe des zuletzt gelesenen Verzeichnisses. Passt es nicht zur App, gelten die davor. */
function currentRuns() {
  const { manifest } = MapFiles;
  if (manifest !== known.manifest) {
    known = { ...known, manifest };
    try {
      known.runs = parseManifest(manifest);
    } catch (err) {
      console.warn('[Karte]', err.message);
    }
  }
  return known.runs;
}

export const RainPacks = {
  /** Fragt nach einem neuen Lauf, wenn die letzte Antwort alt genug ist. */
  check: MapFiles.check,

  /**
   * Steht fest, ob es einen Lauf gibt? Wer die App nach Stunden wieder öffnet, wartet auf die neue Antwort, statt solange die
   * viel größeren Ersatzraster zu laden.
   */
  isKnown(nowMs = Date.now()) {
    return MapFiles.hasAnswer(nowMs) || Boolean(this.runOf('d2', nowMs) || this.runOf('ruc', nowMs));
  },

  /** Jüngster Lauf eines Modells, solange er nicht zu alt ist. @returns {PackRun | null} */
  runOf(id, nowMs = Date.now()) {
    const run = currentRuns()[id];
    return run && nowMs - run.runMs < MAX_AGE[id] && run.endMs > nowMs ? run : null;
  }
};

const loadTile = ({ folder }, block, { row, col }) => MapFiles.load(`${folder}/${block}-${row}-${col}.bin`);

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
