/**
 * BEST WEATHER — Gitter aus Vorhersagepunkten für die Karte
 *
 * Ein festes, weltweites Gitter: Beim Verschieben der Karte werden nur fehlende Punkte geladen. Zwischen den Punkten
 * wird gemittelt; wo ein Wert fehlt, bleibt er NaN und die Karte leer.
 */

import { resilientFetch } from '../../httpClient.js';

const RETRY_MS = 60 * 1000;
const MAX_STORED = 700;
/** Nach Osten ist der Punktabstand größer als nach Norden, weil die Längenkreise zusammenlaufen. */
const LON_FACTOR = 1.5;
const MAX_LAT = 84;

/** @typedef {{ south: number, north: number, west: number, east: number }} Bounds */
/** @typedef {{ step: number, lonStep: number, row0: number, col0: number, rows: number, cols: number }} Lattice */
/** @typedef {{ lattice: Lattice, points: any[], layers: Record<string, Float32Array>, isComplete: boolean }} ModelField */

export const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : NaN);
const sizeOf = (lattice) => lattice.rows * lattice.cols;
const pointKey = (step, row, col) => `${step}:${row}:${col}`;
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

/**
 * Wert einer Reihe zwischen den vier umliegenden Punkten; NaN außerhalb und wo ein Punkt fehlt.
 * @param {ModelField} field
 */
export function sampleLayer(field, name, lat, lon) {
  const { step, lonStep, row0, col0, rows, cols } = field.lattice;
  const y = lat / step - row0;
  const x = lon / lonStep - col0;
  const r = Math.min(rows - 2, Math.floor(y));
  const c = Math.min(cols - 2, Math.floor(x));
  if (r < 0 || c < 0 || y > rows - 1 || x > cols - 1) return NaN;
  const data = field.layers[name];
  const fy = y - r;
  const fx = x - c;
  const i = r * cols + c;
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + cols] * (1 - fx) + data[i + cols + 1] * fx) * fy;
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
   * @param {{ label: string, endpoint: string, hourly: string[], layers: string[], steps: number[], maxPoints: number, ttlMs: number, staleMs: number,
   *   valuesAt: (point: any, ms: number) => Record<string, any> | null }} config `layers` sind die Zahlenwerte aus `valuesAt`, aus denen gezeichnet wird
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
    /** @type {Bounds | null} */
    this.next = null;
    this.timer = null;
    /** @type {null | (() => void)} */
    this.onChange = null;
  }

  /** true, wenn der letzte Abruf fehlschlug */
  get hasFailed() {
    return this.failedAt > 0;
  }

  latticeFor(bounds) {
    return latticeFor(bounds, this.config.steps, this.config.maxPoints);
  }

  /** Lädt fehlende oder abgelaufene Punkte des Ausschnitts, sobald die Karte ruht. */
  request(bounds, delayMs = 450) {
    this.cancelRequest();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.load(bounds);
    }, delayMs);
  }

  cancelRequest() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  missingPoints(lattice) {
    const list = [];
    for (let r = 0; r < lattice.rows; r++) {
      for (let c = 0; c < lattice.cols; c++) {
        const [row, col] = [lattice.row0 + r, lattice.col0 + c];
        const key = pointKey(lattice.step, row, col);
        const lat = row * lattice.step;
        if (Math.abs(lat) > 90) continue;
        const known = this.points.get(key);
        if (!known || Date.now() - known.fetchedAt > this.config.ttlMs) list.push({ key, lat, lon: col * lattice.lonStep });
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

  async load(bounds) {
    if (this.isLoading) {
      this.next = bounds;
      return;
    }
    if (Date.now() - this.failedAt < RETRY_MS) return;
    const wanted = this.missingPoints(this.latticeFor(bounds));
    if (!wanted.length) return;
    this.isLoading = true;
    try {
      const url = `${this.config.endpoint}?latitude=${wanted.map((p) => p.lat).join(',')}&longitude=${wanted.map((p) => wrapLon(p.lon)).join(',')}` +
        `&hourly=${this.config.hourly.join(',')}&past_hours=2&forecast_hours=50&timeformat=unixtime&timezone=GMT`;
      const read = await resilientFetch(url, { ttlMs: 0, persist: false, timeoutMs: 12000, transformResponse: (json) => this.readResponse(json, wanted) });
      for (const [key, point] of read) {
        this.points.delete(key);
        this.points.set(key, point);
      }
      while (this.points.size > MAX_STORED) this.points.delete(this.points.keys().next().value);
      this.failedAt = 0;
    } catch (err) {
      this.failedAt = Date.now();
      console.warn(`[Karte] ${this.config.label} nicht erreichbar:`, err?.message || err);
    } finally {
      this.isLoading = false;
      this.version++;
      this.fields.clear();
      this.onChange?.();
      const next = this.next;
      this.next = null;
      if (next) this.request(next, 0);
    }
  }

  /** Punkte eines Gitterausschnitts, soweit vorhanden. */
  collect(lattice) {
    const found = [];
    let count = 0;
    for (let r = 0; r < lattice.rows; r++) {
      for (let c = 0; c < lattice.cols; c++) {
        const point = this.points.get(pointKey(lattice.step, lattice.row0 + r, lattice.col0 + c));
        const isUsable = Boolean(point && Date.now() - point.fetchedAt <= this.config.staleMs);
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
    const { steps, maxPoints, valuesAt, layers } = this.config;
    const best = this.latticeFor(bounds);
    const key = `${this.version}|${best.step}:${best.row0}:${best.col0}:${best.rows}:${best.cols}|${Math.round(ms / 1000)}`;
    const known = this.fields.get(key);
    if (known !== undefined) return known;

    let chosen = { lattice: best, ...this.collect(best) };
    if (chosen.share < 1) {
      const start = steps.indexOf(best.step);
      for (const step of [steps[start + 1], steps[start - 1], steps[start + 2]].filter(Boolean)) {
        const lattice = latticeWithStep(bounds, step);
        if (sizeOf(lattice) > maxPoints * 6) continue;
        const other = this.collect(lattice);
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
