/**
 * BEST WEATHER — Lädt und hält ein Raster der Regenvorhersage für den Kartenausschnitt
 *
 * Geladen wird in Feldern fester Größe, damit beim Verschieben nur die fehlenden dazukommen und nie der genaue Ausschnitt
 * hinausgeht. Welche Raster es gibt, steht in rainSources.js; zusammengesetzt werden sie in rainField.js.
 */

import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';

const HOUR = 60 * 60 * 1000;
/** Die Modelle rechnen alle drei bis sechs Stunden neu. */
const TTL_MS = 2 * HOUR;
const STALE_MS = 9 * HOUR;
const RETRY_MS = 60 * 1000;
const PAST_HOURS = 1;
const AHEAD_HOURS = 49;
/** Werte je Ladeschritt; GeoSphere Austria erlaubt 10 Millionen je Abruf. */
const MAX_VALUES = 6e6;
const HOURS_NEAR = 6;
/** Obergrenze im Speicher je Raster: 15 Millionen Werte sind 30 MB. Trockene Felder zählen nicht. */
const MAX_STORED_VALUES = 15e6;
const MAX_WINDOWS = 12;
const ANNOUNCE_MS = 200;
/** Rand um den Ausschnitt in Zellen, der mitgeladen wird */
const VIEW_MARGIN = 2;
/** Rand um den Ausschnitt in Grad, aus dem schon geladene Felder mitgelesen werden */
const WINDOW_MARGIN_DEG = 0.6;

const hourOf = (ms) => Math.floor(ms / HOUR) * HOUR;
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

export class RainRaster {
  /**
   * @param {import('./rainSources.js').RainSource} source
   * @param {(bounds: import('./pointGrid.js').Bounds, hourMs: number) => boolean} [isNeeded] Wird diese Stunde im Ausschnitt gebraucht?
   */
  constructor(source, isNeeded = () => true) {
    this.source = source;
    this.isNeeded = isNeeded;
    /** @type {Map<string, { values: Uint16Array | null, fetchedAt: number }>} Feld und Stunde → Raten, null heißt überall trocken */
    this.tiles = new Map();
    this.storedValues = 0;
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

  /** Fehlende Felder als ein Rechteck samt Stunden: zuerst die um die Zeit der Leiste, danach der Rest. */
  nextTask() {
    const { raster, maxFullCells, maxHours, hasOneFile } = this.source;
    const view = this.wanted && rasterWindow(raster, this.wanted.bounds, VIEW_MARGIN);
    if (!view) return null;
    const first = hourOf(Date.now()) - PAST_HOURS * HOUR;
    const last = hourOf(Date.now()) + (AHEAD_HOURS - 1) * HOUR;
    const isWide = (view.row1 - view.row0 + 1) * (view.col1 - view.col0 + 1) > maxFullCells;
    const start = Math.max(first, Math.min(last, hourOf(this.wanted.ms)));
    const near = tilesIn(-1, HOURS_NEAR - 2).map((i) => start + i * HOUR).filter((ms) => ms >= first && ms <= last);
    const all = tilesIn(0, (last - first) / HOUR).map((i) => first + i * HOUR);
    for (const hours of isWide ? [near] : [near, all]) {
      const missing = hours.filter((ms) => this.isNeeded(this.wanted.bounds, ms) && this.missingArea(view, ms));
      if (!missing.length) continue;
      const area = missing.map((ms) => this.missingArea(view, ms)).reduce((a, b) => ({
        row0: Math.min(a.row0, b.row0), row1: Math.max(a.row1, b.row1), col0: Math.min(a.col0, b.col0), col1: Math.max(a.col1, b.col1)
      }));
      const cells = (area.row1 - area.row0 + 1) * (area.col1 - area.col0 + 1);
      const hoursAtOnce = Math.max(1, Math.min(maxHours, Math.floor(MAX_VALUES / cells)));
      const gap = hasOneFile ? -1 : missing.findIndex((ms, i) => i > 0 && ms - missing[i - 1] > HOUR);
      const end = Math.min((gap > 0 ? missing[gap - 1] : missing.at(-1)) + HOUR, missing[0] + hoursAtOnce * HOUR);
      return { area, startMs: missing[0], endMs: end };
    }
    return null;
  }

  /** Rechteck der Felder, die in dieser Stunde fehlen oder veraltet sind, oder null. */
  missingArea(view, hourMs) {
    const { tile, raster } = this.source;
    let area = null;
    for (const r of tilesIn(Math.floor(view.row0 / tile), Math.floor(view.row1 / tile))) {
      for (const c of tilesIn(Math.floor(view.col0 / tile), Math.floor(view.col1 / tile))) {
        const known = this.tiles.get(`${r}:${c}:${hourMs}`);
        if (known && Date.now() - known.fetchedAt <= TTL_MS) continue;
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
    try {
      await this.source.load(task, (hourMs, file) => this.store(file, task.area, hourMs));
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

  /** Meldet neue Werte gesammelt, damit die Karte nicht für jede Stunde einzeln zeichnet. */
  announce() {
    this.version++;
    this.windows.clear();
    this.announceTimer ??= setTimeout(() => {
      this.announceTimer = null;
      this.onChange?.();
    }, ANNOUNCE_MS);
  }

  /**
   * Teilt eine Stunde in Felder auf. Was der Dienst nicht liefert, gilt als „keine Angabe“ und wird nicht sofort neu gefragt.
   * @param {import('./rainFile.js').RainFile | null} rain
   */
  store(rain, area, hourMs) {
    const { tile } = this.source;
    const fetchedAt = Date.now();
    this.progressAt = fetchedAt;
    const size = rain ? rain.rows * rain.cols : 0;
    const hour = rain ? Math.round((hourMs - rain.startMs) / HOUR) : 0;
    const plane = rain && hour >= 0 && hour < rain.hours ? rain.rates.subarray(hour * size, (hour + 1) * size) : null;
    for (let row = area.row0; row <= area.row1; row += tile) {
      for (let col = area.col0; col <= area.col1; col += tile) {
        this.remember(`${row / tile}:${col / tile}:${hourMs}`, { values: cutTile(rain, plane, row, col, tile), fetchedAt });
      }
    }
    for (const key of this.tiles.keys()) {
      if (this.storedValues <= MAX_STORED_VALUES) break;
      this.forget(key);
    }
    this.announce();
  }

  remember(key, tile) {
    this.forget(key);
    this.tiles.set(key, tile);
    this.storedValues += tile.values?.length || 0;
  }

  forget(key) {
    this.storedValues -= this.tiles.get(key)?.values?.length || 0;
    this.tiles.delete(key);
  }

  // --- Lesen ---------------------------------------------------------------------------------------------------

  /**
   * Raten des Ausschnitts in der Stunde, die `ms` enthält, oder null, solange nichts da ist. Der Rand ist so breit, dass Regen
   * von außerhalb hineinziehen kann; was dort noch nicht geladen ist, bleibt ohne Angabe.
   * @param {import('./pointGrid.js').Bounds} bounds
   */
  windowAt(ms, bounds) {
    const { tile: size, raster } = this.source;
    const view = rasterWindow(raster, bounds, Math.ceil(WINDOW_MARGIN_DEG / raster.latStep));
    if (!view) return null;
    const hourMs = hourOf(ms);
    const key = `${this.version}|${view.row0}:${view.row1}:${view.col0}:${view.col1}|${hourMs}`;
    const known = this.windows.get(key);
    if (known !== undefined) return known;
    const [rows, cols] = [view.row1 - view.row0 + 1, view.col1 - view.col0 + 1];
    const values = new Uint16Array(rows * cols).fill(NO_RAIN_VALUE);
    let hasData = false;
    for (const r of tilesIn(Math.floor(view.row0 / size), Math.floor(view.row1 / size))) {
      for (const c of tilesIn(Math.floor(view.col0 / size), Math.floor(view.col1 / size))) {
        const tileKey = `${r}:${c}:${hourMs}`;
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
            const source = (row - r * size) * size;
            values.set(tile.values.subarray(source + from - c * size, source + to - c * size), at);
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

/** Ein Feld aus der Datei; null, wenn es überall trocken ist. */
function cutTile(rain, plane, row, col, tile) {
  const values = new Uint16Array(tile * tile).fill(NO_RAIN_VALUE);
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
