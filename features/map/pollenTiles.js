/**
 * BEST WEATHER — Pollenkarte aus den eigenen Dateien (core/airFiles.js)
 *
 * Geladen wird die feinste Stufe, die den Ausschnitt mit wenigen Dateien füllt: nah die Zellen des Modells mit rund 10 km, weiter weg
 * Mittel daraus. Jede Datei enthält schon alle Stunden, beim Abspielen wird nichts nachgeladen.
 */

import { AIR_LEVELS, AIR_ORIGIN, AIR_TILE, airFileName, isCurrentRun, readAirFile } from '../../core/airFiles.js';
import { MapFiles } from './mapFiles.js';

const HOUR = 60 * 60 * 1000;
/** Je Stufe; die Dateien der gröberen sind viel kleiner. In der letzten hat ganz Europa 54. */
const MAX_FILES = Object.freeze([16, 16, 40, 54]);
const MAX_STORED = 80;
/** CAMS rechnet einmal am Tag neu. */
const TTL_MS = 3 * HOUR;
const RETRY_MS = 60 * 1000;
/** Eine Zelle mehr als sichtbar, damit auch am Rand zwischen zwei Mitten gemittelt werden kann */
const MARGIN = 1;

/** @typedef {import('./pointGrid.js').Bounds} Bounds */
/** @typedef {{ level: import('../../core/airFiles.js').AirLevel, row0: number, row1: number, col0: number, col1: number }} CellArea */
/** @typedef {{ firstMs: number, runMs: number, hours: number, fetchedAt: number, series: Map<string, Array<Array<number | null>>> }} PollenTile */

const clamp = (value, max) => Math.max(0, Math.min(max, value));
const tileOf = (index) => Math.floor(index / AIR_TILE);

/** Zellen einer Stufe, die den Ausschnitt samt Rand füllen; null neben dem Modellgebiet. @returns {CellArea | null} */
function areaOf({ south, north, west, east }, level) {
  const { step, rows, cols } = level;
  const row0 = Math.floor((AIR_ORIGIN.north - north) / step) - MARGIN;
  const row1 = Math.floor((AIR_ORIGIN.north - south) / step) + MARGIN;
  const col0 = Math.floor((west - AIR_ORIGIN.west) / step) - MARGIN;
  const col1 = Math.floor((east - AIR_ORIGIN.west) / step) + MARGIN;
  if (row1 < 0 || col1 < 0 || row0 >= rows || col0 >= cols) return null;
  return { level, row0: clamp(row0, rows - 1), row1: clamp(row1, rows - 1), col0: clamp(col0, cols - 1), col1: clamp(col1, cols - 1) };
}

/** Dateien eines Ausschnitts als Namen. @param {CellArea} area */
function filesOf({ level, row0, row1, col0, col1 }) {
  const files = [];
  for (let r = tileOf(row0); r <= tileOf(row1); r++) for (let c = tileOf(col0); c <= tileOf(col1); c++) files.push(airFileName(r, c, level));
  return files;
}

/** Feinste Stufe, die mit wenigen Dateien auskommt. @param {Bounds} bounds */
function pollenArea(bounds) {
  for (const level of AIR_LEVELS) {
    const area = areaOf(bounds, level);
    if (!area || filesOf(area).length <= MAX_FILES[level.level]) return area;
  }
  return null;
}

export class PollenTiles {
  /** @param {string[]} names Größen in den Dateien @param {string[]} layers Namen derselben Größen in der Karte */
  constructor(names, layers) {
    this.names = names;
    this.layers = layers;
    /** @type {Map<string, PollenTile>} */
    this.tiles = new Map();
    /** @type {Map<string, any>} */
    this.fields = new Map();
    this.failedAt = 0;
    this.isLoading = false;
    /** @type {Bounds | null} */
    this.wanted = null;
    /** @type {null | (() => void)} */
    this.onChange = null;
  }

  /** Nach einem Ausfall wird eine Minute lang nicht gefragt. */
  get hasFailed() {
    return this.failedAt > 0 && Date.now() - this.failedAt < RETRY_MS;
  }

  /** Reicht die Pollenvorhersage in diesen Ausschnitt? @param {Bounds} bounds */
  covers(bounds) {
    return areaOf(bounds, AIR_LEVELS[0]) !== null;
  }

  /** Lädt, was dem Ausschnitt fehlt. Kommt währenddessen ein neuer, folgt der danach. @param {Bounds} bounds */
  async load(bounds) {
    this.wanted = bounds;
    if (this.isLoading || this.hasFailed) return;
    this.isLoading = true;
    try {
      for (let files = this.missing(); files.length; files = this.missing()) {
        const { level } = pollenArea(this.wanted);
        await Promise.all(files.map(async (name) => this.store(name, readAirFile(await MapFiles.load(name), level))));
        this.failedAt = 0;
        this.announce();
      }
    } catch (err) {
      this.failedAt = Date.now();
      console.warn('[Karte] Pollendateien nicht erreichbar:', err?.message || err);
      this.announce();
    } finally {
      this.isLoading = false;
    }
  }

  missing() {
    const area = pollenArea(this.wanted);
    return area ? filesOf(area).filter((name) => !(Date.now() - this.tiles.get(name)?.fetchedAt <= TTL_MS)) : [];
  }

  /** @param {string} name @param {import('../../core/airFiles.js').AirFile} file */
  store(name, { firstMs, runMs, hours, seriesOf }) {
    if (!isCurrentRun(runMs)) throw new Error('Lauf ist veraltet');
    const cells = Array.from({ length: AIR_TILE * AIR_TILE }, (_, i) => i);
    const series = new Map(this.names.map((species) => [species, cells.map((cell) => seriesOf(species, cell))]));
    this.tiles.delete(name);
    this.tiles.set(name, { firstMs, runMs, hours, fetchedAt: Date.now(), series });
    while (this.tiles.size > MAX_STORED) this.tiles.delete(this.tiles.keys().next().value);
  }

  announce() {
    this.fields.clear();
    this.onChange?.();
  }

  /**
   * Werte des Ausschnitts zur nächsten vollen Stunde. Solange die passende Stufe lädt, springt eine schon geladene ein.
   * @param {number} ms
   * @param {Bounds} bounds
   * @returns {import('./pointGrid.js').ModelField | null}
   */
  fieldAt(ms, bounds) {
    const best = pollenArea(bounds);
    if (!best) return null;
    const hourMs = Math.round(ms / HOUR) * HOUR;
    const key = [hourMs, best.level.level, best.row0, best.row1, best.col0, best.col1].join(':');
    const known = this.fields.get(key);
    if (known !== undefined) return known;
    const others = AIR_LEVELS.filter((level) => level !== best.level).map((level) => areaOf(bounds, level));
    let field = null;
    let share = 0;
    for (const area of [best, ...others]) {
      const files = filesOf(area);
      const loaded = files.filter((name) => this.tiles.has(name)).length / files.length;
      if (files.length > MAX_STORED || loaded <= share) continue;
      share = loaded;
      field = this.read(area, hourMs, loaded === 1);
      if (share === 1) break;
    }
    if (this.fields.size >= 12) this.fields.delete(this.fields.keys().next().value);
    this.fields.set(key, field);
    return field;
  }

  /** Zellen in der Form der Karte, also von Süd nach Nord. @param {CellArea} area */
  read({ level, row0, row1, col0, col1 }, hourMs, isComplete) {
    const rows = row1 - row0 + 1;
    const cols = col1 - col0 + 1;
    if (rows < 2 || cols < 2) return null;
    const layers = Object.fromEntries(this.layers.map((name) => [name, new Float32Array(rows * cols).fill(NaN)]));
    let hasValue = false;
    for (let row = row0; row <= row1; row++) {
      for (let col = col0; col <= col1; col++) {
        const tile = this.tiles.get(airFileName(tileOf(row), tileOf(col), level));
        const hour = tile ? (hourMs - tile.firstMs) / HOUR : -1;
        if (!tile || !isCurrentRun(tile.runMs) || hour < 0 || hour >= tile.hours) continue;
        this.names.forEach((name, i) => {
          const value = tile.series.get(name)[(row % AIR_TILE) * AIR_TILE + col % AIR_TILE][hour];
          if (value === null) return;
          layers[this.layers[i]][(row1 - row) * cols + col - col0] = value;
          hasValue = true;
        });
      }
    }
    // Die Werte gelten für die Mitte ihrer Zelle
    const { step } = level;
    const lattice = { step, lonStep: step, row0: AIR_ORIGIN.north / step - row1 - 0.5, col0: AIR_ORIGIN.west / step + col0 + 0.5, rows, cols };
    return hasValue ? { lattice, points: [], layers, isComplete } : null;
  }
}
