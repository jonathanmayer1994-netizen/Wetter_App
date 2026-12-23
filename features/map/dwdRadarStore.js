/**
 * BEST WEATHER — DWD Radar Store
 * Keeps the compressed frames of the current radar run and decodes them on demand.
 * Outside the DWD coverage `hasTile` is false, so the map shows the model forecast there.
 */

import {
  RADAR_COLS,
  RADAR_GRID,
  RADAR_RATE_LUT,
  RADAR_ROWS,
  decodeRadarFrame,
  getRadarCoverageMask,
  isInRadarCoverage,
  latLonToRadarGrid,
  radarRho
} from '../../core/dwdRadar.js';

const NO_TILE = Object.freeze({ hasTile: false, rateMmH: 0, rvSnowMask: 0 });
const LUT_N = 1024;

function normToLat(ny) {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * ny))) * 180) / Math.PI;
}

export const DwdRadarStore = {
  /** 1.3 MB per decoded frame; one full timeline has 25 of them. */
  MAX_CACHE: 32,
  _frames: new Map(), // path -> base64
  _decoded: new Map(), // path -> Uint8Array
  _queue: [],
  _timer: null,
  _onReady: null,

  setOnReady(fn) {
    this._onReady = typeof fn === 'function' ? fn : null;
  },

  /** Replaces the available frames; decoded grids of frames that are still listed are kept. */
  setFrames(frames) {
    this._frames = new Map(frames.map((f) => [f.path, f.data]));
    for (const path of [...this._decoded.keys()]) if (!this._frames.has(path)) this._decoded.delete(path);
    this._queue = this._queue.filter((p) => this._frames.has(p));
  },

  latLonToNormXY(lat, lon) {
    const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
    const sinLat = Math.sin((clampedLat * Math.PI) / 180);
    const nx = (((lon + 180) / 360) % 1 + 1) % 1;
    const ny = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
    return { nx, ny: Math.max(0, Math.min(0.999999, ny)) };
  },

  /** Decodes one frame per task so scrubbing stays responsive. */
  request(path) {
    if (!path || !this._frames.has(path)) return false;
    const ready = this._decoded.get(path);
    if (ready) {
      this._decoded.delete(path);
      this._decoded.set(path, ready);
      return true;
    }
    if (!this._queue.includes(path)) this._queue.push(path);
    if (!this._timer) this._timer = setTimeout(() => this._decodeNext(), 0);
    return false;
  },

  _decodeNext() {
    this._timer = null;
    const path = this._queue.shift();
    if (path && this._frames.has(path) && !this._decoded.has(path)) {
      try {
        this._decoded.set(path, decodeRadarFrame(this._frames.get(path)));
        if (this._decoded.size > this.MAX_CACHE) this._decoded.delete(this._decoded.keys().next().value);
        if (this._onReady) this._onReady(path);
      } catch (err) {
        this._frames.delete(path);
        console.warn('DWD-Radarbild nicht lesbar:', err?.message || err);
      }
    }
    if (this._queue.length > 0) this._timer = setTimeout(() => this._decodeNext(), 16);
  },

  _sampleGrid(grid, col, row) {
    const c0 = Math.floor(col);
    const r0 = Math.floor(row);
    if (c0 < 0 || r0 < 0 || c0 >= RADAR_COLS - 1 || r0 >= RADAR_ROWS - 1) return NO_TILE;
    const i = r0 * RADAR_COLS + c0;
    const mask = getRadarCoverageMask();
    if (!(mask[i] && mask[i + 1] && mask[i + RADAR_COLS] && mask[i + RADAR_COLS + 1])) return NO_TILE;
    const v00 = grid[i], v10 = grid[i + 1], v01 = grid[i + RADAR_COLS], v11 = grid[i + RADAR_COLS + 1];
    let rateMmH = 0;
    if (v00 | v10 | v01 | v11) {
      const fc = col - c0;
      const fr = row - r0;
      const top = RADAR_RATE_LUT[v00] * (1 - fc) + RADAR_RATE_LUT[v10] * fc;
      const bottom = RADAR_RATE_LUT[v01] * (1 - fc) + RADAR_RATE_LUT[v11] * fc;
      rateMmH = top * (1 - fr) + bottom * fr;
    }
    return { hasTile: true, rateMmH, rvSnowMask: 0 };
  },

  /**
   * Per-render lookup: in this projection the distance to the pole depends only on the
   * latitude and the angle only on the longitude, so two small tables replace all trigonometry.
   */
  buildViewportTileMatrix(path, nxMin, nxMax, nyMin, nyMax) {
    const grid = this._decoded.get(path);
    if (!grid) return null;
    const nxSpan = Math.max(1e-9, nxMax - nxMin);
    const nySpan = Math.max(1e-9, nyMax - nyMin);
    const sin = new Float64Array(LUT_N + 1);
    const cos = new Float64Array(LUT_N + 1);
    const rho = new Float64Array(LUT_N + 1);
    for (let i = 0; i <= LUT_N; i++) {
      const theta = (((nxMin + (nxSpan * i) / LUT_N) * 360 - 180 - RADAR_GRID.LON_0) * Math.PI) / 180;
      sin[i] = Math.sin(theta);
      cos[i] = Math.cos(theta);
      rho[i] = radarRho(normToLat(nyMin + (nySpan * i) / LUT_N));
    }
    return { grid, nxMin, nyMin, kx: LUT_N / nxSpan, ky: LUT_N / nySpan, sin, cos, rho };
  },

  sampleAtNormXYWithMatrix(m, nx, ny) {
    if (!m) return NO_TILE;
    const x = Math.max(0, Math.min(LUT_N - 1e-6, (nx - m.nxMin) * m.kx));
    const y = Math.max(0, Math.min(LUT_N - 1e-6, (ny - m.nyMin) * m.ky));
    const xi = x | 0;
    const yi = y | 0;
    const fx = x - xi;
    const rho = m.rho[yi] + (m.rho[yi + 1] - m.rho[yi]) * (y - yi);
    const s = m.sin[xi] + (m.sin[xi + 1] - m.sin[xi]) * fx;
    const c = m.cos[xi] + (m.cos[xi + 1] - m.cos[xi]) * fx;
    return this._sampleGrid(m.grid, rho * s + RADAR_GRID.X_0, rho * c - RADAR_GRID.Y_0);
  },

  /** @returns {{hasTile:boolean, rateMmH:number, rvSnowMask:number, dbz:number}} */
  sampleAtLatLon(lat, lon, path) {
    if (!path || !isInRadarCoverage(lat, lon) || !this.request(path)) return { ...NO_TILE, dbz: 0 };
    const { col, row } = latLonToRadarGrid(lat, lon);
    const res = this._sampleGrid(this._decoded.get(path), col, row);
    const dbz = res.rateMmH > 0 ? Math.max(0, Math.round(23.01 + 16 * Math.log10(res.rateMmH))) : 0;
    return { ...res, dbz };
  }
};
