/**
 * BEST WEATHER — Gitter aus Vorhersagepunkten für die Karte
 *
 * Ein festes, weltweites Gitter: Beim Verschieben der Karte werden nur fehlende Punkte geladen. Zwischen den Punkten
 * wird gemittelt; wo ein Wert fehlt, bleibt er NaN und die Karte leer. Punkte aus eigenen Dateien (`packs`) gehen vor, abgefragt wird
 * nur der Rest.
 */

import { resilientFetch } from '../../httpClient.js';
import { LON_FACTOR } from './valuePackSource.js';

const RETRY_MS = 60 * 1000;
const MAX_STORED = 1500;
/** Zwischenstufen je Gitterzelle für runde Übergänge */
const FINE = 6;
const MAX_LAT = 84;

/** @typedef {{ south: number, north: number, west: number, east: number }} Bounds */
/** @typedef {{ step: number, lonStep: number, row0: number, col0: number, rows: number, cols: number }} Lattice */
/** @typedef {{ lattice: Lattice, points: any[], layers: Record<string, Float32Array>, isComplete: boolean }} ModelField */

export const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : NaN);
const sizeOf = (lattice) => lattice.rows * lattice.cols;
const pointKey = (step, row, col) => `${step}:${row}:${col}`;
/** Für den Abruf: auf rund 100 m gerundet, wie überall in der App */
const rounded = (degrees) => Number(degrees.toFixed(3));
const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Gitterausschnitt mit festem Punktabstand, der die Fläche ganz überdeckt. @returns {Lattice} */
function latticeWithStep(bounds, step) {
  const lonStep = step * LON_FACTOR;
  const south = Math.max(-MAX_LAT, bounds.south);
  const north = Math.min(MAX_LAT, Math.max(south, bounds.north));
  const row0 = Math.floor(south / step);
  const col0 = Math.floor(bounds.west / lonStep);
  // Mindestens zwei Reihen und Spalten, damit dazwischen gemittelt werden kann
  const rows = Math.max(2, Math.ceil(north / step) - row0 + 1);
  const cols = Math.max(2, Math.ceil(bounds.east / lonStep) - col0 + 1);
  return { step, lonStep, row0, col0, rows, cols };
}

/**
 * Feinster Gitterausschnitt mit höchstens `maxPoints` Punkten.
 * @param {Bounds} bounds
 * @param {number[]} steps Punktabstände in Grad Breite, feinster zuerst
 */
export function latticeFor(bounds, steps, maxPoints) {
  const step = steps.find((s) => sizeOf(latticeWithStep(bounds, s)) <= maxPoints) ?? steps[steps.length - 1];
  return latticeWithStep(bounds, step);
}

/** Kurve durch b und c, die nie über die beiden hinausschießt; a und d sind die Nachbarn davor und dahinter. */
function curve(a, b, c, d, t) {
  const before = Number.isNaN(a) ? b : a;
  const after = Number.isNaN(d) ? c : d;
  const value = b + 0.5 * t * (c - before + t * (2 * before - 5 * b + 4 * c - after + t * (3 * (b - c) + after - before)));
  return Math.max(Math.min(b, c), Math.min(Math.max(b, c), value));
}

/**
 * Verfeinert eine Reihe zwischen den Punkten mit Kurven statt Geraden. Sonst bekäme ein einzelner nasser Punkt die Form
 * einer Raute. An den Punkten selbst und in den Grenzen dazwischen ändert sich nichts.
 */
function refine(data, rows, cols) {
  const fineCols = (cols - 1) * FINE + 1;
  const fineRows = (rows - 1) * FINE + 1;
  const wide = new Float32Array(rows * fineCols);
  for (let r = 0; r < rows; r++) {
    for (let x = 0; x < fineCols; x++) {
      const c = Math.min(cols - 2, Math.floor(x / FINE));
      const i = r * cols + c;
      wide[r * fineCols + x] = curve(c > 0 ? data[i - 1] : NaN, data[i], data[i + 1], c < cols - 2 ? data[i + 2] : NaN, x / FINE - c);
    }
  }
  const fine = new Float32Array(fineRows * fineCols);
  for (let y = 0; y < fineRows; y++) {
    const r = Math.min(rows - 2, Math.floor(y / FINE));
    for (let x = 0; x < fineCols; x++) {
      const i = r * fineCols + x;
      fine[y * fineCols + x] = curve(r > 0 ? wide[i - fineCols] : NaN, wide[i], wide[i + fineCols], r < rows - 2 ? wide[i + 2 * fineCols] : NaN, y / FINE - r);
    }
  }
  return fine;
}

/** @type {WeakMap<object, Record<string, Float32Array>>} verfeinerte Reihen je Zeitpunkt, erst bei Bedarf berechnet */
const refined = new WeakMap();
function fineLayer(field, name) {
  let layers = refined.get(field);
  if (!layers) refined.set(field, layers = {});
  return layers[name] ??= refine(field.layers[name], field.lattice.rows, field.lattice.cols);
}

/**
 * Wert einer Reihe zwischen den umliegenden Punkten; NaN außerhalb und wo ein Punkt fehlt.
 * @param {ModelField} field
 */
export function sampleLayer(field, name, lat, lon) {
  return samplerOf(field, name)(lat, lon);
}

/** Wie `sampleLayer`, für viele Stellen derselben Reihe. @param {ModelField} field @returns {(lat: number, lon: number) => number} */
export function samplerOf(field, name) {
  const { step, lonStep, row0, col0 } = field.lattice;
  const rows = (field.lattice.rows - 1) * FINE + 1;
  const cols = (field.lattice.cols - 1) * FINE + 1;
  const data = fineLayer(field, name);
  return (lat, lon) => {
    const y = (lat / step - row0) * FINE;
    const x = (lon / lonStep - col0) * FINE;
    const r = Math.min(rows - 2, Math.floor(y));
    const c = Math.min(cols - 2, Math.floor(x));
    if (r < 0 || c < 0 || y > rows - 1 || x > cols - 1) return NaN;
    const fy = y - r;
    const fx = x - c;
    const i = r * cols + c;
    return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + cols] * (1 - fx) + data[i + cols + 1] * fx) * fy;
  };
}

/** Nächster Gitterpunkt zu einem Ort oder null. */
export function nearestPoint(field, lat, lon) {
  const { step, lonStep, row0, col0, rows, cols } = field.lattice;
  const r = Math.round(lat / step - row0);
  const c = Math.round(lon / lonStep - col0);
  return r < 0 || c < 0 || r >= rows || c >= cols ? null : field.points[r * cols + c];
}

export class PointGrid {
  /**
   * @param {{ label: string, endpoint: string, hourly: string[], layers: string[], steps: number[], maxPoints: number | ((bounds: Bounds) => number), onLoad?: (points: number) => void, ttlMs: number, staleMs: number,
   *   valuesAt: (point: any, ms: number) => Record<string, any> | null,
   *   packs?: { source: typeof import('./valuePackSource.js').ValuePacks, maxPoints: number, needs: () => { groups: import('./valuePack.js').ValueGroup[], place: { lat: number, lon: number } | null } } }} config
   *   `layers` sind die Zahlenwerte aus `valuesAt`, aus denen gezeichnet wird; `packs` nennt eigene Dateien und was davon gerade gebraucht wird
   */
  constructor(config) {
    this.config = config;
    /** @type {Map<string, any>} */
    this.points = new Map();
    /** @type {Map<string, any>} */
    this.fields = new Map();
    this.version = 0;
    this.isLoading = false;
    this.failedAt = 0;
    /** @type {{ bounds: Bounds, ms: number } | null} Ausschnitt und Zeit, für die zuletzt Werte gebraucht wurden */
    this.wanted = null;
    this.isOutdated = false;
    this.timer = null;
    /** @type {null | (() => void)} */
    this.onChange = null;
    /** @type {{ key: string, lattice: Lattice } | null} */
    this.chosen = null;
    config.packs?.source.setOnChange(() => {
      this.announce();
      // Fallen die eigenen Dateien aus, springt der Dienst ein
      if (config.packs.source.hasFailed && this.wanted) this.load();
    });
  }

  /** true, wenn der letzte Abruf fehlschlug */
  get hasFailed() {
    return this.failedAt > 0;
  }

  maxPoints(bounds) {
    const { maxPoints } = this.config;
    return typeof maxPoints === 'function' ? maxPoints(bounds) : maxPoints;
  }

  /**
   * Gitter des Ausschnitts: das feinste, das ganz in eigenen Dateien steht, sonst eines, für das nur wenige Punkte abzufragen sind.
   * @param {Bounds} bounds
   * @returns {Lattice}
   */
  latticeFor(bounds, ms = Date.now()) {
    const { steps, packs } = this.config;
    const limit = this.maxPoints(bounds);
    const packSteps = packs ? packs.source.stepsAt(ms) : [];
    const key = [bounds.south, bounds.north, bounds.west, bounds.east, limit, ...packSteps].join('|');
    if (this.chosen?.key === key) return this.chosen.lattice;
    const own = packSteps.map((step) => latticeWithStep(bounds, step)).filter((lattice) => sizeOf(lattice) <= packs.maxPoints)
      .map((lattice) => ({ lattice, open: packs.source.openPoints(lattice, ms) }));
    const best = own.find(({ open }) => open === 0)
      ?? own.find(({ lattice, open }) => lattice.step >= steps[0] && open <= limit && open < sizeOf(lattice));
    this.chosen = { key, lattice: best?.lattice ?? latticeFor(bounds, steps, limit) };
    return this.chosen.lattice;
  }

  /**
   * Lädt, was dem Ausschnitt fehlt oder abgelaufen ist, sobald die Karte ruht. Beim Abspielen und Ziehen (`isFast`) ruht sie nie, dann
   * wird in festem Takt geladen.
   * @param {Bounds} bounds
   */
  request(bounds, { ms = Date.now(), delayMs = 450, isFast = false } = {}) {
    this.wanted = { bounds, ms };
    if (isFast && this.timer) return;
    this.cancelRequest();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.load();
    }, delayMs);
  }

  cancelRequest() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Punkte, die der Dienst liefern muss. */
  missingPoints(lattice, ms) {
    const { packs, ttlMs } = this.config;
    const list = [];
    for (let r = 0; r < lattice.rows; r++) {
      for (let c = 0; c < lattice.cols; c++) {
        const [row, col] = [lattice.row0 + r, lattice.col0 + c];
        const key = pointKey(lattice.step, row, col);
        const lat = row * lattice.step;
        if (Math.abs(lat) > 90) continue;
        const known = this.points.get(key);
        if (known && Date.now() - known.fetchedAt <= ttlMs) continue;
        if (!packs?.source.covers(lattice.step, row, col, ms)) list.push({ key, lat, lon: col * lattice.lonStep });
      }
    }
    return list;
  }

  /** Antwort des Dienstes je Punkt; alle Orte einer Antwort haben dieselben Zeiten. */
  readResponse(json, wanted) {
    const fetchedAt = Date.now();
    const read = new Map();
    let times = [];
    (Array.isArray(json) ? json : [json]).forEach((place, i) => {
      if (!place?.hourly?.time?.length || !wanted[i]) return;
      if (!times.length) times = place.hourly.time.map((t) => t * 1000);
      const hourly = Object.fromEntries(this.config.hourly.map((key) => [key, place.hourly[key] || []]));
      read.set(wanted[i].key, { lat: wanted[i].lat, lon: wanted[i].lon, elevation: place.elevation ?? null, times, hourly, fetchedAt });
    });
    return read;
  }

  announce() {
    this.version++;
    this.fields.clear();
    this.onChange?.();
  }

  /** @param {Bounds} [bounds] ohne Angabe gilt, was zuletzt gewünscht war */
  async load(bounds, ms = Date.now()) {
    if (bounds) this.wanted = { bounds, ms };
    if (this.isLoading) {
      this.isOutdated = true;
      return;
    }
    this.isLoading = true;
    try {
      const { packs } = this.config;
      await packs?.source.check();
      const now = this.wanted;
      this.isOutdated = false;
      const lattice = this.latticeFor(now.bounds, now.ms);
      packs?.source.request({ lattice, ms: now.ms, ...packs.needs() });
      await this.loadPoints(this.missingPoints(lattice, now.ms));
    } finally {
      this.isLoading = false;
      if (this.isOutdated) this.load();
    }
  }

  async loadPoints(wanted) {
    if (!wanted.length || Date.now() - this.failedAt < RETRY_MS) return;
    this.config.onLoad?.(wanted.length);
    try {
      const url = `${this.config.endpoint}?latitude=${wanted.map((p) => rounded(p.lat)).join(',')}&longitude=${wanted.map((p) => rounded(wrapLon(p.lon))).join(',')}` +
        `&hourly=${this.config.hourly.join(',')}&past_hours=2&forecast_hours=50&timeformat=unixtime&timezone=GMT`;
      const read = await resilientFetch(url, { ttlMs: 0, persist: false, timeoutMs: 12000, optional: true, transformResponse: (json) => this.readResponse(json, wanted) });
      for (const [key, point] of read) {
        this.points.delete(key);
        this.points.set(key, point);
      }
      while (this.points.size > MAX_STORED) this.points.delete(this.points.keys().next().value);
      this.failedAt = 0;
    } catch (err) {
      this.failedAt = Date.now();
      console.warn(`[Karte] ${this.config.label} nicht erreichbar:`, err?.message || err);
    }
    this.announce();
  }

  /** Punkte eines Gitterausschnitts, soweit vorhanden. */
  collect(lattice, ms) {
    const { packs } = this.config;
    const readPack = packs?.source.reader(lattice.step, ms, packs.needs().groups);
    const found = [];
    let count = 0;
    for (let r = 0; r < lattice.rows; r++) {
      for (let c = 0; c < lattice.cols; c++) {
        const own = readPack?.(lattice.row0 + r, lattice.col0 + c);
        const point = own ?? this.points.get(pointKey(lattice.step, lattice.row0 + r, lattice.col0 + c));
        const isUsable = Boolean(own || (point && Date.now() - point.fetchedAt <= this.config.staleMs));
        if (isUsable) count++;
        found.push(isUsable ? point : null);
      }
    }
    return { found, share: count / found.length };
  }

  /**
   * Werte des Ausschnitts zu einem Zeitpunkt. Solange die passende Gitterweite lädt, springt eine schon geladene ein.
   * @param {number} ms
   * @param {Bounds} bounds
   * @returns {ModelField | null}
   */
  fieldAt(ms, bounds) {
    const { steps, valuesAt, layers, packs } = this.config;
    const best = this.latticeFor(bounds, ms);
    const key = `${this.version}|${packs?.needs().groups ?? ''}|${best.step}:${best.row0}:${best.col0}:${best.rows}:${best.cols}|${Math.round(ms / 1000)}`;
    const known = this.fields.get(key);
    if (known !== undefined) return known;

    let chosen = { lattice: best, ...this.collect(best, ms) };
    if (chosen.share < 1) {
      for (const step of new Set([...(packs?.source.stepsAt(ms) ?? []), ...steps])) {
        const lattice = latticeWithStep(bounds, step);
        if (step === best.step || sizeOf(lattice) > MAX_STORED) continue;
        const other = this.collect(lattice, ms);
        if (other.share > chosen.share) chosen = { lattice, ...other };
      }
    }

    const points = chosen.found.map((point) => (point ? valuesAt(point, ms) : null));
    const field = points.some(Boolean) ? {
      lattice: chosen.lattice,
      points,
      layers: Object.fromEntries(layers.map((name) => [name, Float32Array.from(points, (p) => (p ? num(p[name]) : NaN))])),
      isComplete: chosen.share === 1
    } : null;
    if (this.fields.size >= 12) this.fields.delete(this.fields.keys().next().value);
    this.fields.set(key, field);
    return field;
  }
}
