/**
 * BEST WEATHER — Regenvorhersage im 1-km-Raster für den Kartenausschnitt
 *
 * Gilt vom Alpenraum bis Mitteldeutschland (43 bis 51,5° Nord, 5 bis 22,5° Ost). Geladen wird in Feldern von 64 × 64
 * Zellen, damit beim Verschieben nur die fehlenden dazukommen. Außerhalb zeichnet die Karte das Gitter aus modelGrid.js.
 */

import { spendRequest } from '../../core/apiBudget.js';
import { NO_RAIN_VALUE, RAIN_RASTER, RAIN_UNIT } from './rainFile.js';

const HOUR = 60 * 60 * 1000;
const ENDPOINT = 'https://dataset.api.hub.geosphere.at/v1/grid/forecast/nwp-v2-1h-1km';
const TILE = 64;
/** Das Modell rechnet alle drei Stunden neu. */
const TTL_MS = 2 * HOUR;
const STALE_MS = 9 * HOUR;
const RETRY_MS = 60 * 1000;
const PAST_HOURS = 1;
const AHEAD_HOURS = 49;
/** Werte je Abruf; der Dienst erlaubt 10 Millionen. */
const MAX_VALUES = 6e6;
/** So groß darf ein Ausschnitt sein, damit gleich alle Stunden kommen, sonst nur die um die Zeit der Leiste. */
const MAX_FULL_CELLS = 450000;
const HOURS_NEAR = 6;
/** Obergrenze im Speicher: 20 Millionen Werte sind 40 MB. Trockene Felder zählen nicht. */
const MAX_STORED_VALUES = 20e6;
const MAX_WINDOWS = 6;

const hourOf = (ms) => Math.floor(ms / HOUR) * HOUR;
const tilesIn = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

/** Zellen des Ausschnitts mit etwas Rand oder null, wenn er ganz außerhalb liegt. */
export function rasterWindow(bounds, margin = 0) {
  const { lat0, lon0, latStep, lonStep, rows, cols } = RAIN_RASTER;
  const row0 = Math.max(0, Math.floor((bounds.south - lat0) / latStep) - margin);
  const row1 = Math.min(rows - 1, Math.ceil((bounds.north - lat0) / latStep) + margin);
  const col0 = Math.max(0, Math.floor((bounds.west - lon0) / lonStep) - margin);
  const col1 = Math.min(cols - 1, Math.ceil((bounds.east - lon0) / lonStep) + margin);
  return row1 - row0 < 1 || col1 - col0 < 1 ? null : { row0, row1, col0, col1 };
}

/** Adresse für die Stunden von `startMs` bis `endMs`; der Dienst stempelt jede mit ihrem Ende. */
export function rainUrl({ row0, row1, col0, col1 }, startMs, endMs) {
  const { lat0, lon0, latStep, lonStep } = RAIN_RASTER;
  // Eine Drittelzelle Zugabe, damit die Randzellen trotz Rundung dabei sind
  const lat = (row, extra) => (lat0 + (row + extra) * latStep).toFixed(3);
  const lon = (col, extra) => (lon0 + (col + extra) * lonStep).toFixed(3);
  const time = (ms) => new Date(ms).toISOString().slice(0, 16);
  return `${ENDPOINT}?parameters=tp&bbox=${lat(row0, -1 / 3)},${lon(col0, -1 / 3)},${lat(row1, 1 / 3)},${lon(col1, 1 / 3)}&output_format=netcdf&start=${time(startMs + HOUR)}&end=${time(endMs)}`;
}

/** @type {Worker | null} */
let worker = null;
let lastId = 0;
/** @type {Map<number, { resolve: (rain: import('./rainFile.js').RainFile) => void, reject: (err: Error) => void }>} */
const waiting = new Map();

function readInWorker(buffer) {
  if (!worker) {
    worker = new Worker(new URL('../../rain.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, rain, error } }) => {
      const task = waiting.get(id);
      waiting.delete(id);
      if (error) task?.reject(new Error(error));
      else task?.resolve(rain);
    };
    worker.onerror = () => {
      for (const { reject } of waiting.values()) reject(new Error('Regenvorhersage nicht lesbar'));
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    waiting.set(++lastId, { resolve, reject });
    worker.postMessage({ id: lastId, buffer }, [buffer]);
  });
}

export class RainRaster {
  /** @param {(buffer: ArrayBuffer) => Promise<import('./rainFile.js').RainFile>} readFile */
  constructor(readFile = readInWorker) {
    this.readFile = readFile;
    /** @type {Map<string, { values: Uint16Array | null, fetchedAt: number }>} Feld und Stunde → Raten, null heißt überall trocken */
    this.tiles = new Map();
    this.storedValues = 0;
    /** @type {Map<string, any>} */
    this.windows = new Map();
    this.version = 0;
    this.failedAt = 0;
    this.timer = null;
    this.isLoading = false;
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
    this.timer = setTimeout(() => {
      this.timer = null;
      this.load();
    }, delayMs);
  }

  /** Fehlende Felder als ein Rechteck samt Stunden: zuerst die um die Zeit der Leiste, danach der Rest. */
  nextTask() {
    const view = this.wanted && rasterWindow(this.wanted.bounds, 2);
    if (!view) return null;
    const first = hourOf(Date.now()) - PAST_HOURS * HOUR;
    const last = hourOf(Date.now()) + (AHEAD_HOURS - 1) * HOUR;
    const isWide = (view.row1 - view.row0 + 1) * (view.col1 - view.col0 + 1) > MAX_FULL_CELLS;
    const start = Math.max(first, Math.min(last, hourOf(this.wanted.ms)));
    const near = tilesIn(-1, HOURS_NEAR - 2).map((i) => start + i * HOUR).filter((ms) => ms >= first && ms <= last);
    const all = tilesIn(0, (last - first) / HOUR).map((i) => first + i * HOUR);
    for (const hours of isWide ? [near] : [near, all]) {
      const missing = hours.filter((ms) => this.missingArea(view, ms));
      if (!missing.length) continue;
      const area = missing.map((ms) => this.missingArea(view, ms)).reduce((a, b) => ({
        row0: Math.min(a.row0, b.row0), row1: Math.max(a.row1, b.row1), col0: Math.min(a.col0, b.col0), col1: Math.max(a.col1, b.col1)
      }));
      const cells = (area.row1 - area.row0 + 1) * (area.col1 - area.col0 + 1);
      const maxHours = Math.max(1, Math.floor(MAX_VALUES / cells));
      const end = Math.min(missing.at(-1) + HOUR, missing[0] + maxHours * HOUR);
      return { area, startMs: missing[0], endMs: end };
    }
    return null;
  }

  /** Rechteck der Felder, die in dieser Stunde fehlen oder veraltet sind, oder null. */
  missingArea(view, hourMs) {
    let area = null;
    for (const r of tilesIn(Math.floor(view.row0 / TILE), Math.floor(view.row1 / TILE))) {
      for (const c of tilesIn(Math.floor(view.col0 / TILE), Math.floor(view.col1 / TILE))) {
        const known = this.tiles.get(`${r}:${c}:${hourMs}`);
        if (known && Date.now() - known.fetchedAt <= TTL_MS) continue;
        area = area
          ? { row0: Math.min(area.row0, r), row1: Math.max(area.row1, r), col0: Math.min(area.col0, c), col1: Math.max(area.col1, c) }
          : { row0: r, row1: r, col0: c, col1: c };
      }
    }
    return area && {
      row0: area.row0 * TILE, row1: Math.min(RAIN_RASTER.rows, (area.row1 + 1) * TILE) - 1,
      col0: area.col0 * TILE, col1: Math.min(RAIN_RASTER.cols, (area.col1 + 1) * TILE) - 1
    };
  }

  async load() {
    if (this.isLoading || Date.now() - this.failedAt < RETRY_MS) return;
    const task = this.nextTask();
    if (!task) return;
    this.isLoading = true;
    try {
      const url = rainUrl(task.area, task.startMs, task.endMs);
      if (!spendRequest(url, { optional: true }).ok) throw new Error('eigene Abrufgrenze erreicht');
      const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.store(await this.readFile(await res.arrayBuffer()), task);
      this.failedAt = 0;
    } catch (err) {
      this.failedAt = Date.now();
      console.warn('[Karte] 1-km-Vorhersage nicht erreichbar:', err?.message || err);
    } finally {
      this.isLoading = false;
      this.version++;
      this.windows.clear();
      this.onChange?.();
      if (!this.failedAt) this.load();
    }
  }

  /** Teilt eine Datei in Felder auf. Stunden, die der Dienst nicht liefert, gelten als „keine Angabe“ und werden nicht sofort neu gefragt. */
  store(rain, { area, startMs, endMs }) {
    const fetchedAt = Date.now();
    for (let hourMs = startMs; hourMs < endMs; hourMs += HOUR) {
      const hour = Math.round((hourMs - rain.startMs) / HOUR);
      const plane = hour >= 0 && hour < rain.hours ? rain.rates.subarray(hour * rain.rows * rain.cols, (hour + 1) * rain.rows * rain.cols) : null;
      for (let row = area.row0; row <= area.row1; row += TILE) {
        for (let col = area.col0; col <= area.col1; col += TILE) {
          this.remember(`${row / TILE}:${col / TILE}:${hourMs}`, { values: cutTile(rain, plane, row, col), fetchedAt });
        }
      }
    }
    for (const key of this.tiles.keys()) {
      if (this.storedValues <= MAX_STORED_VALUES) break;
      this.forget(key);
    }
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

  /** true, sobald für den Ausschnitt Vorhersagen da sind */
  hasDataFor(bounds) {
    const view = this.tiles.size ? rasterWindow(bounds) : null;
    return Boolean(view) && [...this.tiles.keys()].some((key) => {
      const [r, c] = key.split(':').map(Number);
      return (r + 1) * TILE > view.row0 && r * TILE <= view.row1 && (c + 1) * TILE > view.col0 && c * TILE <= view.col1;
    });
  }

  // --- Lesen ---------------------------------------------------------------------------------------------------

  /**
   * Raten des Ausschnitts in der Stunde, die `ms` enthält, oder null, solange nichts da ist.
   * @param {import('./pointGrid.js').Bounds} bounds
   */
  windowAt(ms, bounds) {
    const view = rasterWindow(bounds, 2);
    if (!view) return null;
    const hourMs = hourOf(ms);
    const key = `${this.version}|${view.row0}:${view.row1}:${view.col0}:${view.col1}|${hourMs}`;
    const known = this.windows.get(key);
    if (known !== undefined) return known;
    const [rows, cols] = [view.row1 - view.row0 + 1, view.col1 - view.col0 + 1];
    const values = new Uint16Array(rows * cols).fill(NO_RAIN_VALUE);
    let hasData = false;
    for (const r of tilesIn(Math.floor(view.row0 / TILE), Math.floor(view.row1 / TILE))) {
      for (const c of tilesIn(Math.floor(view.col0 / TILE), Math.floor(view.col1 / TILE))) {
        const tileKey = `${r}:${c}:${hourMs}`;
        const tile = this.tiles.get(tileKey);
        if (!tile || Date.now() - tile.fetchedAt > STALE_MS) continue;
        // Zuletzt benutzte Felder ans Ende, gelöscht wird vorn
        this.tiles.delete(tileKey);
        this.tiles.set(tileKey, tile);
        hasData = true;
        const from = Math.max(view.col0, c * TILE);
        const to = Math.min(view.col1 + 1, (c + 1) * TILE);
        for (let row = Math.max(view.row0, r * TILE); row < Math.min(view.row1 + 1, (r + 1) * TILE); row++) {
          const at = (row - view.row0) * cols + from - view.col0;
          if (!tile.values) values.fill(0, at, at + to - from);
          else {
            const source = (row - r * TILE) * TILE;
            values.set(tile.values.subarray(source + from - c * TILE, source + to - c * TILE), at);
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
function cutTile(rain, plane, row, col) {
  const values = new Uint16Array(TILE * TILE).fill(NO_RAIN_VALUE);
  if (!plane) return values;
  const from = Math.max(col, rain.col0);
  const to = Math.min(col + TILE, rain.col0 + rain.cols);
  if (to <= from) return values;
  for (let r = Math.max(row, rain.row0); r < Math.min(row + TILE, rain.row0 + rain.rows); r++) {
    const source = (r - rain.row0) * rain.cols - rain.col0;
    values.set(plane.subarray(source + from, source + to), (r - row) * TILE + from - col);
  }
  return values.every((v) => v === 0) ? null : values;
}

/** Rate in mm/h zwischen den vier Zellen um einen Ort; NaN außerhalb und wo eine Angabe fehlt. */
export function sampleRain(window, lat, lon) {
  return rainAtCell(window, (lat - RAIN_RASTER.lat0) / RAIN_RASTER.latStep, (lon - RAIN_RASTER.lon0) / RAIN_RASTER.lonStep);
}

/** Wie `sampleRain`, mit schon umgerechneter Zeile und Spalte im Raster des Modells. */
export function rainAtCell({ row0, col0, rows, cols, values }, row, col) {
  const y = row - row0;
  const x = col - col0;
  if (!(y >= 0 && x >= 0 && y <= rows - 1 && x <= cols - 1)) return NaN;
  const r = Math.min(rows - 2, y | 0);
  const c = Math.min(cols - 2, x | 0);
  const i = r * cols + c;
  const [a, b, d, e] = [values[i], values[i + 1], values[i + cols], values[i + cols + 1]];
  if ((a | b | d | e) === 0) return 0;
  if (a === NO_RAIN_VALUE || b === NO_RAIN_VALUE || d === NO_RAIN_VALUE || e === NO_RAIN_VALUE) return NaN;
  const fx = x - c;
  const fy = y - r;
  return ((a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy) * RAIN_UNIT;
}

export const RainGrid = new RainRaster();
