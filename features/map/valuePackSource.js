/**
 * BEST WEATHER — Temperatur, Wind, Wolken und übrige Kartenwerte aus den eigenen Dateien
 *
 * ICON-D2 gilt für Deutschland und seine Nachbarn, ICON-EU für das übrige Europa und die Stunden nach dem Ende von ICON-D2. Beide liegen
 * auf demselben Gitter wie die Punkte von Open-Meteo; PointGrid fragt dort nur, was hier fehlt. Den Aufbau der Dateien erklärt
 * valuePack.js, das Verzeichnis lädt mapFiles.js.
 */

import { MapFiles, runFolder } from './mapFiles.js';
import { BLOCK_HOURS, VALUE_FORMAT, VALUE_GROUPS, VALUE_TILE, heightOf, readValueTile, valueOf } from './valuePack.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** So lange gilt ein Lauf; ICON-EU rechnet nur alle sechs Stunden weit genug voraus. */
const MAX_AGE = Object.freeze({ d2: 12 * HOUR, eu: 20 * HOUR });
/** Von fein nach grob; das erste Modell mit einem Wert zählt. @type {Array<'d2' | 'eu'>} */
const MODELS = ['d2', 'eu'];
/** Nach Osten ist der Punktabstand größer, weil die Längenkreise zusammenlaufen; dasselbe Verhältnis wie im Punktgitter. */
export const LON_FACTOR = 1.5;
const RETRY_MS = MINUTE;
/** Erst wer weiter vorausblickt, bekommt die ganze Leiste; das spart mobile Daten. */
const GLANCE_MS = HOUR;
const AHEAD_HOURS = 48;
const REST_EVERY_HOURS = 6;
const MAX_FILES_AT_ONCE = 24;
const MAX_STORED_BYTES = 24 * 1024 * 1024;
/** So viele Nachbarn braucht die Kurve zwischen zwei Punkten nach jeder Seite. */
const CURVE_POINTS = 2;
const UNKNOWN = Object.freeze([NaN, NaN, NaN, NaN]);

/** @typedef {import('./valuePack.js').ValueGroup} ValueGroup */
/** @typedef {{ step: number, row0: number, col0: number, rows: number, cols: number, tileCols: number, tiles: string }} ValueLevel */
/** @typedef {{ id: 'd2' | 'eu', runMs: number, endMs: number, hours: number, folder: string, levels: Map<number, ValueLevel> }} ValueRun */
/** @typedef {{ lattice: import('./pointGrid.js').Lattice, ms: number, groups: ValueGroup[], place: { lat: number, lon: number } | null }} Wanted */

/**
 * Prüft den Eintrag der Kartenwerte. Was nicht zur App passt, gilt als nicht vorhanden.
 * @param {any} json Verzeichnis von mapFiles.js
 * @returns {Partial<Record<'d2' | 'eu', ValueRun>>}
 */
export function parseValueRuns(json) {
  const values = json?.values;
  if (values?.format !== VALUE_FORMAT || values.tile !== VALUE_TILE || values.blockHours !== BLOCK_HOURS || values.lonFactor !== LON_FACTOR) return {};
  const parsed = {};
  for (const id of MODELS) {
    const { run, hours, levels } = values.models?.[id] || {};
    const runMs = Date.parse(run);
    if (!Number.isFinite(runMs) || !Number.isInteger(hours) || hours < 1 || !Array.isArray(levels)) continue;
    const checked = new Map();
    for (const { step, row0, col0, rows, cols, tiles } of levels) {
      const tileCols = Math.ceil(cols / VALUE_TILE);
      const isSound = step > 0 && [row0, col0, rows, cols].every(Number.isInteger) && typeof tiles === 'string' && tiles.length > 0
        && tiles.length === Math.ceil(rows / VALUE_TILE) * tileCols;
      if (isSound) checked.set(step, { step, row0, col0, rows, cols, tileCols, tiles });
    }
    if (checked.size) parsed[id] = { id, runMs, endMs: runMs + hours * HOUR, hours, folder: runFolder(`values-${id}`, runMs), levels: checked };
  }
  return parsed;
}

/** @type {{ manifest: any, runs: Partial<Record<'d2' | 'eu', ValueRun>>, older: Partial<Record<'d2' | 'eu', ValueRun>> }} */
let known = { manifest: null, runs: {}, older: {} };

function latest() {
  const { manifest } = MapFiles;
  if (manifest !== known.manifest) {
    const runs = parseValueRuns(manifest);
    const older = { ...known.older };
    // Bis der neue Lauf geladen ist, zeigt die Karte den alten weiter
    for (const id of MODELS) if (known.runs[id] && known.runs[id].folder !== runs[id]?.folder) older[id] = known.runs[id];
    known = { manifest, runs, older };
  }
  return known;
}

const isUsable = (/** @type {ValueRun | undefined} */ run, nowMs = Date.now()) => Boolean(run) && nowMs - run.runMs < MAX_AGE[run.id];
const isInRun = (/** @type {ValueRun} */ run, ms) => ms >= run.runMs && ms <= run.endMs;

/** Zeichen eines Felds im Verzeichnis: 1 = überall Werte, p = teilweise, x = keine. */
function tileState(/** @type {ValueLevel | undefined} */ level, tileRow, tileCol) {
  if (!level || tileRow < 0 || tileCol < 0 || tileCol >= level.tileCols) return 'x';
  return level.tiles[tileRow * level.tileCols + tileCol] ?? 'x';
}

const tileOf = (row, col, /** @type {ValueLevel} */ { row0, col0 }) => [Math.floor((row - row0) / VALUE_TILE), Math.floor((col - col0) / VALUE_TILE)];

// --- Ablage im Arbeitsspeicher ---------------------------------------------------------------------------------------

/** @type {Map<string, import('./valuePack.js').ValueTile>} */
const stored = new Map();
let storedBytes = 0;

const fileName = (/** @type {ValueRun} */ run, step, group, block, tileRow, tileCol) => `${run.folder}/${step}/${group}-${block}-${tileRow}-${tileCol}.bin`;
const hoursIn = (/** @type {ValueRun} */ run, block) => Math.min(BLOCK_HOURS, run.hours - block * BLOCK_HOURS) + 1;

function store(name, tile) {
  stored.set(name, tile);
  storedBytes += tile.bytes;
  for (const [oldest, { bytes }] of stored) {
    if (storedBytes <= MAX_STORED_BYTES) break;
    stored.delete(oldest);
    storedBytes -= bytes;
  }
}

/** Datei, in der eine Stunde steht, und ihre Nummer darin. Die erste Stunde eines Blocks steht auch am Ende des vorigen. */
function findHour(run, step, group, tileRow, tileCol, hour) {
  const block = Math.floor(hour / BLOCK_HOURS);
  const own = stored.get(fileName(run, step, group, block, tileRow, tileCol));
  if (own) return { tile: own, hour: hour - block * BLOCK_HOURS };
  if (hour % BLOCK_HOURS || !block) return null;
  const before = stored.get(fileName(run, step, group, block - 1, tileRow, tileCol));
  return before ? { tile: before, hour: BLOCK_HOURS } : null;
}

// --- Welche Dateien ein Ausschnitt braucht -----------------------------------------------------------------------------

/** @returns {Array<{ name: string, group: ValueGroup, hours: number }>} fehlende Dateien für einen Zeitpunkt */
function missingFiles({ step, row0, row1, col0, col1 }, ms, /** @type {ValueGroup[]} */ groups) {
  const { runs } = latest();
  const missing = new Map();
  const [fine, wide] = MODELS.map((id) => runs[id]).map((run) => (isUsable(run) && isInRun(run, ms) && run.levels.has(step) ? run : null));
  const add = (/** @type {ValueRun} */ run, tileRow, tileCol) => {
    const block = Math.min(Math.floor((ms - run.runMs) / HOUR / BLOCK_HOURS), Math.ceil(run.hours / BLOCK_HOURS) - 1);
    for (const group of groups) {
      const name = fileName(run, step, group, block, tileRow, tileCol);
      if (!stored.has(name)) missing.set(name, { name, group, hours: hoursIn(run, block) });
    }
  };
  const tilesOf = (/** @type {ValueRun} */ run, visit) => {
    const level = run.levels.get(step);
    const [firstRow, firstCol] = tileOf(row0, col0, level);
    const [lastRow, lastCol] = tileOf(row1, col1, level);
    for (let r = Math.max(0, firstRow); r <= lastRow; r++) {
      for (let c = Math.max(0, firstCol); c <= Math.min(level.tileCols - 1, lastCol); c++) if (tileState(level, r, c) !== 'x') visit(r, c, level);
    }
  };
  if (fine) tilesOf(fine, (r, c) => add(fine, r, c));
  if (wide) {
    tilesOf(wide, (r, c, level) => {
      // Das grobe Modell zählt nur, wo das feine Lücken lässt
      const rows = [Math.max(row0, level.row0 + r * VALUE_TILE), Math.min(row1, level.row0 + (r + 1) * VALUE_TILE - 1)];
      const cols = [Math.max(col0, level.col0 + c * VALUE_TILE), Math.min(col1, level.col0 + (c + 1) * VALUE_TILE - 1)];
      if (!fine || !isFull(fine, step, rows, cols)) add(wide, r, c);
    });
  }
  return [...missing.values()];
}

/** Hat ein Modell an jedem Punkt eines Rechtecks Werte? @param {ValueRun} run @param {number} step @param {number[]} rowRange @param {number[]} colRange */
function isFull(run, step, rowRange, colRange) {
  const level = run.levels.get(step);
  const [firstRow, lastRow] = rowRange;
  const [firstCol, lastCol] = colRange;
  if (firstRow < level.row0 || firstCol < level.col0 || lastRow >= level.row0 + level.rows || lastCol >= level.col0 + level.cols) return false;
  const [r0, c0] = tileOf(firstRow, firstCol, level);
  const [r1, c1] = tileOf(lastRow, lastCol, level);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (tileState(level, r, c) !== '1') return false;
  return true;
}

/** Zeitpunkte, für die geladen wird: zuerst der gezeigte, danach die übrige Leiste, sobald jemand vorausblickt. */
function wantedTimes(ms, nowMs) {
  const near = [ms, ms + HOUR / 2];
  if (Math.abs(ms - nowMs) <= GLANCE_MS) return near;
  const rest = [];
  for (let hours = 0; hours <= AHEAD_HOURS; hours += REST_EVERY_HOURS) rest.push(nowMs + hours * HOUR);
  return [...near, ...rest.sort((a, b) => Math.abs(a - ms) - Math.abs(b - ms))];
}

/** Was als Nächstes fehlt. Um einen angetippten Punkt kommen alle Größen, sonst nur die der Ebene. @param {Wanted} wanted */
function nextFiles({ lattice, ms, groups, place }) {
  const { step, lonStep, row0, col0, rows, cols } = lattice;
  const view = { step, row0, row1: row0 + rows - 1, col0, col1: col0 + cols - 1 };
  const around = place && {
    step, row0: Math.floor(place.lat / step) - CURVE_POINTS + 1, row1: Math.floor(place.lat / step) + CURVE_POINTS,
    col0: Math.floor(place.lon / lonStep) - CURVE_POINTS + 1, col1: Math.floor(place.lon / lonStep) + CURVE_POINTS
  };
  const everything = /** @type {ValueGroup[]} */ (Object.keys(VALUE_GROUPS));
  for (const time of wantedTimes(ms, Date.now())) {
    const files = [...missingFiles(view, time, groups), ...(around ? missingFiles(around, time, everything) : [])];
    if (files.length) return [...new Map(files.map((file) => [file.name, file])).values()].slice(0, MAX_FILES_AT_ONCE);
  }
  return [];
}

// --- Schnittstelle für das Punktgitter ----------------------------------------------------------------------------------

/** @type {Wanted | null} */
let wanted = null;
let isLoading = false;
let failedAt = 0;
/** @type {null | (() => void)} */
let notify = null;

async function loadFiles() {
  if (isLoading) return;
  isLoading = true;
  try {
    for (let files = nextFiles(wanted); files.length; files = nextFiles(wanted)) {
      const loaded = await Promise.all(files.map(async ({ name, group, hours }) => [name, readValueTile(await MapFiles.load(name), group, hours)]));
      for (const [name, tile] of loaded) store(name, tile);
      failedAt = 0;
      notify?.();
    }
  } catch (err) {
    failedAt = Date.now();
    console.warn('[Karte] Kartenwerte nicht erreichbar:', err?.message || err);
    notify?.();
  } finally {
    isLoading = false;
  }
}

export const ValuePacks = {
  check: MapFiles.check,

  /** @param {() => void} onChange nach jeder geladenen Datei und nach einem Ausfall */
  setOnChange(onChange) {
    notify = onChange;
  },

  /** Nach einem Ausfall gilt eine Minute lang wieder das Punktgitter von Open-Meteo. */
  get hasFailed() {
    return failedAt > 0 && Date.now() - failedAt < RETRY_MS;
  },

  /** Läufe, die einen Zeitpunkt enthalten, fein vor grob. @returns {ValueRun[]} */
  runsAt(ms) {
    if (this.hasFailed) return [];
    const { runs } = latest();
    return MODELS.map((id) => runs[id]).filter((run) => isUsable(run) && isInRun(run, ms));
  },

  /** Punktabstände, für die es zu einem Zeitpunkt Dateien gibt, der feinste zuerst. */
  stepsAt(ms) {
    return [...new Set(this.runsAt(ms).flatMap(({ levels }) => [...levels.keys()]))].sort((a, b) => a - b);
  },

  /** Zahl der Punkte eines Gitterausschnitts, für die es keine Datei gibt. @param {import('./pointGrid.js').Lattice} lattice */
  openPoints({ step, row0, col0, rows, cols }, ms) {
    const runs = this.runsAt(ms).filter(({ levels }) => levels.has(step));
    if (runs.some((run) => isFull(run, step, [row0, row0 + rows - 1], [col0, col0 + cols - 1]))) return 0;
    let open = 0;
    for (let row = row0; row < row0 + rows; row++) for (let col = col0; col < col0 + cols; col++) if (!runs.some((run) => isFull(run, step, [row, row], [col, col]))) open++;
    return open;
  },

  /** Kommt dieser Punkt aus den eigenen Dateien? Dann braucht ihn niemand bei Open-Meteo abzufragen. */
  covers(step, row, col, ms) {
    return this.runsAt(ms).some((run) => run.levels.has(step) && isFull(run, step, [row, row], [col, col]));
  },

  /** Lädt, was für Ausschnitt, Zeit und Ebene fehlt; es gilt immer der zuletzt gemeldete Stand. @param {Wanted} next */
  request(next) {
    wanted = next;
    if (!this.hasFailed) loadFiles();
  },

  /**
   * Liest Punkte eines Zeitpunkts in der Form, die PointGrid von Open-Meteo kennt, mit den vier Stunden um den Zeitpunkt. null, solange
   * eine Gruppe der Ebene fehlt; andere Größen bleiben ohne Angabe, bis sie jemand braucht.
   * @param {number} step
   * @param {number} ms
   * @param {ValueGroup[]} groups
   * @returns {(row: number, col: number) => any}
   */
  reader(step, ms, groups) {
    const { runs, older } = latest();
    const sources = MODELS.flatMap((id) => [runs[id], older[id]]).filter((run) => isUsable(run) && isInRun(run, ms) && run.levels.has(step));
    const readers = sources.map((run) => tileReader(run, step, ms, groups));
    return (row, col) => {
      for (const read of readers) {
        const point = read(row, col);
        if (point) return point;
      }
      return null;
    };
  }
};

function tileReader(/** @type {ValueRun} */ run, step, ms, /** @type {ValueGroup[]} */ groups) {
  const level = run.levels.get(step);
  const first = Math.min(run.hours - 1, Math.floor((ms - run.runMs) / HOUR));
  const hours = [first - 1, first, first + 1, first + 2].filter((hour) => hour >= 0 && hour <= run.hours);
  const times = hours.map((hour) => run.runMs + hour * HOUR);
  /** @type {Map<number, any>} Fundstellen je Feld: Viele Punkte liegen im selben */
  const tiles = new Map();
  const open = (tileRow, tileCol) => {
    if (tileState(level, tileRow, tileCol) === 'x') return null;
    const found = Object.keys(VALUE_GROUPS).map((group) => ({ group, places: hours.map((hour) => findHour(run, step, group, tileRow, tileCol, hour)) }));
    const isLoaded = groups.every((name) => found.find(({ group }) => group === name).places.every((place, i) => place || hours[i] < first || hours[i] > first + 1));
    return isLoaded ? found : null;
  };
  return (row, col) => {
    const [tileRow, tileCol] = tileOf(row, col, level);
    const key = tileRow * level.tileCols + tileCol;
    if (tileCol < 0 || tileCol >= level.tileCols || tileRow < 0) return null;
    if (!tiles.has(key)) tiles.set(key, open(tileRow, tileCol));
    const found = tiles.get(key);
    if (!found) return null;
    const cell = (row - level.row0 - tileRow * VALUE_TILE) * VALUE_TILE + col - level.col0 - tileCol * VALUE_TILE;
    const hourly = {};
    let elevation = null;
    let hasValue = false;
    for (const { group, places } of found) {
      const place = places.find(Boolean);
      if (group === 'surface' && place) elevation = heightOf(place.tile, cell);
      for (const name of VALUE_GROUPS[group]) {
        const series = place ? places.map((at) => (at ? valueOf(at.tile, name, at.hour, cell) : NaN)) : UNKNOWN;
        hourly[name] = series;
        if (!hasValue && series.some((v) => !Number.isNaN(v))) hasValue = true;
      }
    }
    // Am Rand des Modells gibt es Punkte ohne Zellen; dort gilt das nächste Modell
    return hasValue ? { lat: row * step, lon: col * step * LON_FACTOR, elevation, times, hourly } : null;
  };
}
