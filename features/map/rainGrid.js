/**
 * BEST WEATHER — Lädt und hält ein Raster der Regenvorhersage für den Kartenausschnitt
 *
 * Geladen wird in Feldern fester Größe, damit beim Verschieben nur die fehlenden dazukommen und nie der genaue Ausschnitt
 * hinausgeht. Welche Raster es gibt, steht in rainSources.js; zusammengesetzt werden sie in rainField.js.
 */

import { currentRange, isGlance } from './mapRange.js';
import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';
import { MISSING_CODE } from './rainPack.js';

const HOUR = 60 * 60 * 1000;
/** Die Modelle rechnen alle drei bis sechs Stunden neu. */
const TTL_MS = 2 * HOUR;
const STALE_MS = 9 * HOUR;
const RETRY_MS = 60 * 1000;
/** Die Mitte einer Stunde liegt vor dem gezeigten Zeitpunkt, deshalb eine mehr als der Rückblick der Leiste. */
const PAST_HOURS = 2;
/** So viel mehr als der Zeitraum: Auch sein letztes Bild braucht den Zeitschritt danach, damit der Regen bis zum Schluss zieht. */
const SPARE_HOURS = 2;
const MAX_AHEAD_HOURS = 49;
/** Werte je Ladeschritt; GeoSphere Austria erlaubt 10 Millionen je Abruf. */
const MAX_VALUES = 6e6;
const HOURS_NEAR = 6;
/** Obergrenze im Speicher je Raster. Trockene Felder zählen nicht. */
const MAX_STORED_BYTES = 32e6;
const MAX_WINDOWS = 12;
const ANNOUNCE_MS = 200;
/** Rand um den Ausschnitt in Zellen, der mitgeladen wird */
const VIEW_MARGIN = 2;
/** Rand um den Ausschnitt in Grad, aus dem schon geladene Felder mitgelesen werden */
const WINDOW_MARGIN_DEG = 0.6;
/** Fenster beginnen und enden an Vielfachen dieser Zellenzahl: Beim Ziehen der Karte bleiben sie gleich, und ihre Stützstellen passen. */
export const WINDOW_SNAP = 12;

/** Länge eines Zeitschritts. @param {import('./rainSources.js').RainSource} source */
export const stepOf = (source) => source.stepMs || HOUR;
/** Abstand vom Beginn eines Zeitschritts zu dem Zeitpunkt, den sein Bild zeigt. @param {import('./rainSources.js').RainSource} source */
export const centerOf = (source) => source.centerMs ?? stepOf(source) / 2;
/** Beginn der Stunde oder des Zeitschritts */
const startOf = (ms, stepMs = HOUR) => Math.floor(ms / stepMs) * stepMs;
const tilesIn = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

/**
 * Zellen des Ausschnitts mit etwas Rand oder null, wenn er ganz außerhalb liegt.
 * @param {import('./rainFile.js').Raster} raster
 * @param {import('./pointGrid.js').Bounds} bounds
 */
export function rasterWindow(raster, bounds, margin = 0) {
  const { lat0, lon0, latStep, lonStep, rows, cols } = raster;
  const row0 = Math.max(0, Math.floor((bounds.south - lat0) / latStep) - margin);
  const row1 = Math.min(rows - 1, Math.ceil((bounds.north - lat0) / latStep) + margin);
  const col0 = Math.max(0, Math.floor((bounds.west - lon0) / lonStep) - margin);
  const col1 = Math.min(cols - 1, Math.ceil((bounds.east - lon0) / lonStep) + margin);
  return row1 - row0 < 1 || col1 - col0 < 1 ? null : { row0, row1, col0, col1 };
}

/** @param {import('./rainFile.js').Raster} raster @param {import('./rainFile.js').RasterArea | null} view */
const snapWindow = ({ rows, cols }, view) => view && {
  row0: Math.floor(view.row0 / WINDOW_SNAP) * WINDOW_SNAP, row1: Math.min(rows, Math.ceil((view.row1 + 1) / WINDOW_SNAP) * WINDOW_SNAP) - 1,
  col0: Math.floor(view.col0 / WINDOW_SNAP) * WINDOW_SNAP, col1: Math.min(cols, Math.ceil((view.col1 + 1) / WINDOW_SNAP) * WINDOW_SNAP) - 1
};

export class RainRaster {
  /**
   * @param {import('./rainSources.js').RainSource} source
   * @param {(bounds: import('./pointGrid.js').Bounds, startMs: number) => boolean} [isNeeded] Wird dieser Zeitschritt im Ausschnitt gebraucht?
   */
  constructor(source, isNeeded = () => true) {
    this.source = source;
    this.isNeeded = isNeeded;
    this.stepMs = stepOf(source);
    /** @type {Map<string, { values: Uint16Array | Uint8Array | null, fetchedAt: number, edition: number }>} Feld und Zeitschritt → Raten, null heißt überall trocken */
    this.tiles = new Map();
    this.storedBytes = 0;
    /** @type {Map<string, any>} */
    this.windows = new Map();
    this.version = 0;
    this.failedAt = 0;
    this.timer = null;
    this.announceTimer = null;
    this.isLoading = false;
    /** Zuletzt angefangen zu laden oder etwas bekommen */
    this.progressAt = 0;
    /** @type {{ bounds: import('./pointGrid.js').Bounds, ms: number } | null} */
    this.wanted = null;
    /** @type {null | (() => void)} */
    this.onChange = null;
  }

  // --- Laden ---------------------------------------------------------------------------------------------------

  /** Lädt nach kurzer Pause, was für Ausschnitt und Zeit fehlt; es gilt immer der zuletzt gemeldete Stand. */
  request(bounds, ms, delayMs = 300) {
    this.wanted = { bounds, ms };
    if (this.timer || this.isLoading) return;
    this.progressAt = Date.now();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.load();
    }, delayMs);
  }

  /** Fehlende Felder als ein Rechteck samt Zeitschritten: zuerst die um die Zeit der Leiste, danach der Rest. */
  nextTask() {
    const { raster, maxFullCells, maxHours, hasOneFile } = this.source;
    const view = this.wanted && rasterWindow(raster, this.wanted.bounds, VIEW_MARGIN);
    if (!view) return null;
    const { stepMs } = this;
    const first = startOf(Date.now()) - PAST_HOURS * HOUR;
    const aheadHours = Math.min(MAX_AHEAD_HOURS, currentRange().hours + SPARE_HOURS);
    const last = startOf(Date.now()) + aheadHours * HOUR - stepMs;
    const isWide = (view.row1 - view.row0 + 1) * (view.col1 - view.col0 + 1) > maxFullCells;
    const start = Math.max(first, Math.min(last, startOf(this.wanted.ms)));
    const all = tilesIn(0, (last - first) / stepMs).map((i) => first + i * stepMs);
    // Steht die Leiste auf jetzt, kommt der Rückblick gleich mit, statt für eine einzige Stunde noch einmal zu fragen
    const isNow = !this.source.edition && start <= startOf(Date.now());
    const near = all.filter((ms) => ms >= (isNow ? first : start - HOUR) && ms < start + (HOURS_NEAR - 1) * HOUR);
    // Einen aufbereiteten Lauf lädt die Karte erst weiter, wenn jemand vorausblickt; das spart mobile Daten
    const isEnough = Boolean(this.source.edition) && isGlance(this.wanted.ms, Date.now());
    for (const hours of isWide || isEnough ? [near] : [near, all]) {
      const missing = hours.filter((ms) => this.isNeeded(this.wanted.bounds, ms) && this.missingArea(view, ms));
      if (!missing.length) continue;
      const area = missing.map((ms) => this.missingArea(view, ms)).reduce((a, b) => ({
        row0: Math.min(a.row0, b.row0), row1: Math.max(a.row1, b.row1), col0: Math.min(a.col0, b.col0), col1: Math.max(a.col1, b.col1)
      }));
      const cells = (area.row1 - area.row0 + 1) * (area.col1 - area.col0 + 1);
      const hoursAtOnce = Math.max(1, Math.min(maxHours, Math.floor(MAX_VALUES / cells)));
      const gap = hasOneFile ? -1 : missing.findIndex((ms, i) => i > 0 && ms - missing[i - 1] > stepMs);
      const end = Math.min((gap > 0 ? missing[gap - 1] : missing.at(-1)) + stepMs, missing[0] + hoursAtOnce * stepMs);
      return { area, startMs: missing[0], endMs: end };
    }
    return null;
  }

  /** Rechteck der Felder, die in diesem Zeitschritt fehlen oder veraltet sind, oder null. */
  missingArea(view, startMs) {
    const { tile, raster } = this.source;
    const edition = this.source.edition?.() ?? 0;
    // Ein aufbereiteter Lauf ändert sich nicht mehr, die übrigen Dienste nennen ihren Lauf nicht
    const ttlMs = this.source.edition ? Infinity : TTL_MS;
    let area = null;
    for (const r of tilesIn(Math.floor(view.row0 / tile), Math.floor(view.row1 / tile))) {
      for (const c of tilesIn(Math.floor(view.col0 / tile), Math.floor(view.col1 / tile))) {
        const known = this.tiles.get(`${r}:${c}:${startMs}`);
        if (known?.edition === edition && Date.now() - known.fetchedAt <= ttlMs) continue;
        area = area
          ? { row0: Math.min(area.row0, r), row1: Math.max(area.row1, r), col0: Math.min(area.col0, c), col1: Math.max(area.col1, c) }
          : { row0: r, row1: r, col0: c, col1: c };
      }
    }
    return area && {
      row0: area.row0 * tile, row1: Math.min(raster.rows, (area.row1 + 1) * tile) - 1,
      col0: area.col0 * tile, col1: Math.min(raster.cols, (area.col1 + 1) * tile) - 1
    };
  }

  async load() {
    if (this.isLoading || Date.now() - this.failedAt < RETRY_MS) return;
    const task = this.nextTask();
    if (!task) return;
    this.isLoading = true;
    const edition = this.source.edition?.() ?? 0;
    try {
      await this.source.load(task, (startMs, file) => this.store(file, task.area, startMs, edition));
      this.failedAt = 0;
    } catch (err) {
      this.failedAt = Date.now();
      console.warn(`[Karte] Regenraster ${this.source.id} nicht erreichbar:`, err?.message || err);
      this.announce();
    } finally {
      this.isLoading = false;
      if (!this.failedAt) this.load();
    }
  }

  /** Meldet neue Werte gesammelt, damit die Karte nicht für jeden Zeitschritt einzeln zeichnet. */
  announce() {
    this.version++;
    this.windows.clear();
    this.announceTimer ??= setTimeout(() => {
      this.announceTimer = null;
      this.onChange?.();
    }, ANNOUNCE_MS);
  }

  /**
   * Teilt einen Zeitschritt in Felder auf. Was der Dienst nicht liefert, gilt als „keine Angabe“ und wird nicht sofort neu gefragt.
   * @param {import('./rainFile.js').RainFile | null} rain
   */
  store(rain, area, startMs, edition = 0) {
    const { tile, values: table } = this.source;
    const fetchedAt = Date.now();
    this.progressAt = fetchedAt;
    const size = rain ? rain.rows * rain.cols : 0;
    const step = rain ? Math.round((startMs - rain.startMs) / this.stepMs) : 0;
    const plane = rain && step >= 0 && step < rain.hours ? rain.rates.subarray(step * size, (step + 1) * size) : null;
    for (let row = area.row0; row <= area.row1; row += tile) {
      for (let col = area.col0; col <= area.col1; col += tile) {
        this.remember(`${row / tile}:${col / tile}:${startMs}`, { values: cutTile(rain, plane, { row, col, tile, isCoded: Boolean(table) }), fetchedAt, edition });
      }
    }
    for (const key of this.tiles.keys()) {
      if (this.storedBytes <= MAX_STORED_BYTES) break;
      this.forget(key);
    }
    this.announce();
  }

  remember(key, tile) {
    this.forget(key);
    this.tiles.set(key, tile);
    this.storedBytes += tile.values?.byteLength || 0;
  }

  forget(key) {
    this.storedBytes -= this.tiles.get(key)?.values?.byteLength || 0;
    this.tiles.delete(key);
  }

  // --- Lesen ---------------------------------------------------------------------------------------------------

  /**
   * Raten des Ausschnitts in dem Zeitschritt, der `ms` enthält, oder null, solange nichts da ist. Der Rand ist so breit, dass Regen
   * von außerhalb hineinziehen kann; was dort noch nicht geladen ist, bleibt ohne Angabe.
   * @param {import('./pointGrid.js').Bounds} bounds
   */
  windowAt(ms, bounds) {
    const { tile: size, raster, values: table } = this.source;
    const view = snapWindow(raster, rasterWindow(raster, bounds, Math.ceil(WINDOW_MARGIN_DEG / raster.latStep)));
    if (!view) return null;
    const startMs = startOf(ms, this.stepMs);
    const key = `${this.version}|${view.row0}:${view.row1}:${view.col0}:${view.col1}|${startMs}`;
    const known = this.windows.get(key);
    if (known !== undefined) return known;
    const [rows, cols] = [view.row1 - view.row0 + 1, view.col1 - view.col0 + 1];
    const values = new Uint16Array(rows * cols).fill(NO_RAIN_VALUE);
    let hasData = false;
    for (const r of tilesIn(Math.floor(view.row0 / size), Math.floor(view.row1 / size))) {
      for (const c of tilesIn(Math.floor(view.col0 / size), Math.floor(view.col1 / size))) {
        const tileKey = `${r}:${c}:${startMs}`;
        const tile = this.tiles.get(tileKey);
        if (!tile || Date.now() - tile.fetchedAt > STALE_MS) continue;
        // Zuletzt benutzte Felder ans Ende, gelöscht wird vorn
        this.tiles.delete(tileKey);
        this.tiles.set(tileKey, tile);
        hasData = true;
        const from = Math.max(view.col0, c * size);
        const to = Math.min(view.col1 + 1, (c + 1) * size);
        for (let row = Math.max(view.row0, r * size); row < Math.min(view.row1 + 1, (r + 1) * size); row++) {
          const at = (row - view.row0) * cols + from - view.col0;
          if (!tile.values) values.fill(0, at, at + to - from);
          else {
            const source = (row - r * size) * size - c * size;
            if (table) for (let col = from; col < to; col++) values[at + col - from] = table[tile.values[source + col]];
            else values.set(tile.values.subarray(source + from, source + to), at);
          }
        }
      }
    }
    const result = hasData ? { row0: view.row0, col0: view.col0, rows, cols, values } : null;
    if (this.windows.size >= MAX_WINDOWS) this.windows.delete(this.windows.keys().next().value);
    this.windows.set(key, result);
    return result;
  }
}

/** Ein Feld aus der Datei; null, wenn es überall trocken ist. Kodierte Werte sind Bytes, die erst beim Lesen übersetzt werden. */
function cutTile(rain, plane, { row, col, tile, isCoded }) {
  const values = isCoded ? new Uint8Array(tile * tile).fill(MISSING_CODE) : new Uint16Array(tile * tile).fill(NO_RAIN_VALUE);
  if (!plane) return values;
  const from = Math.max(col, rain.col0);
  const to = Math.min(col + tile, rain.col0 + rain.cols);
  if (to <= from) return values;
  for (let r = Math.max(row, rain.row0); r < Math.min(row + tile, rain.row0 + rain.rows); r++) {
    const source = (r - rain.row0) * rain.cols - rain.col0;
    values.set(plane.subarray(source + from, source + to), (r - row) * tile + from - col);
  }
  return values.every((v) => v === 0) ? null : values;
}

/** @typedef {{ row0: number, col0: number, rows: number, cols: number, values: Uint16Array }} RainWindow */

/** Rate in mm/h zwischen den vier Zellen um eine Stelle des Rasters; NaN außerhalb und wo eine Angabe fehlt. @param {RainWindow} window */
export function rainAtCell(window, row, col) {
  // Läuft je Bild rund hunderttausendmal, deshalb ohne Zwischenlisten
  const { rows, cols, values } = window;
  const y = row - window.row0;
  const x = col - window.col0;
  if (!(y >= 0 && x >= 0 && y <= rows - 1 && x <= cols - 1)) return NaN;
  const r = y >= rows - 1 ? rows - 2 : y | 0;
  const c = x >= cols - 1 ? cols - 2 : x | 0;
  const i = r * cols + c;
  const a = values[i];
  const b = values[i + 1];
  const d = values[i + cols];
  const e = values[i + cols + 1];
  if ((a | b | d | e) === 0) return 0;
  if (a === NO_RAIN_VALUE || b === NO_RAIN_VALUE || d === NO_RAIN_VALUE || e === NO_RAIN_VALUE) return NaN;
  const fx = x - c;
  const fy = y - r;
  return ((a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy) * RAIN_UNIT;
}
