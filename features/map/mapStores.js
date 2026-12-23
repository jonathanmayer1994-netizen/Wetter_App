/**
 * BEST WEATHER — Map Stores Module (v2.0)
 * 1. DwdRadarStore (DWD-Radarkomposit RV, siehe dwdRadarStore.js)
 * 2. ViewportDemStore (AWS Terrarium High-Res Elevation Tiles ~30-100m + 12x12 Open-Meteo Bicubic Fallback)
 * 3. ViewportForecastGridStore (5x5 Open-Meteo NWP-Grid incl. CAPE, Wind, Pressure für alle Overlays weltweit)
 */

import { state } from '../../core/state.js';
import { MicroEngine } from '../../microEngine.js';
import {
  getApiCooldownUntil,
  setApiCooldownUntil,
  clearApiCooldown,
  tripCircuitBreakerFromResponse,
  recordExternalNetworkCall
} from '../../httpClient.js';
import { DwdRadarStore } from './dwdRadarStore.js';
import { lonToNormX, latToNormY } from './mapMercator.js';
import { POLLEN_SPECIES, ALL_POLLEN_KEYS, classifySpeciesLevel, pollenRatioForSpecies, applyAltitudeAndRainPhysics } from '../../core/pollenEngine.js';

let _storeRenderHook = null;
export function setMapStoresRenderHook(fn) {
  _storeRenderHook = typeof fn === 'function' ? fn : null;
}

function triggerOverlayRefresh(overlays, radarPath = null) {
  if (_storeRenderHook) {
    _storeRenderHook(overlays, radarPath);
  }
}

DwdRadarStore.setOnReady((path) => triggerOverlayRefresh(['precip'], path));

// =============================================================================
// 2. VIEWPORT DEM ELEVATION STORE (AWS Terrarium High-Res Tiles + 12x12 Fallback)
// =============================================================================
export const ViewportDemStore = {
  GRID_N: 12,
  MAX_GRIDS: 24,
  TERRARIUM_MAX_TILES: 64,
  STORAGE_KEY: 'viewport_dem_cache_v2',
  STORAGE_TTL: 30 * 24 * 60 * 60 * 1000,
  COOLDOWN_MS: 90 * 1000,
  _storageHydrated: false,
  __cooldownUntil: 0,
  _terrariumDisabled: false,
  _terrariumCanvas: null,
  _terrariumCtx: null,
  terrariumTiles: new Map(), // key `${z}|${x}|${y}` -> { status, z, data: Float32Array(256*256) }
  grids: new Map(),
  inFlight: new Set(),
  _debounceTimer: null,
  _terrariumTimer: null,

  get _cooldownUntil() {
    return Math.max(this.__cooldownUntil || 0, getApiCooldownUntil('https://api.open-meteo.com'));
  },
  set _cooldownUntil(val) {
    this.__cooldownUntil = Number(val) || 0;
    if (!val || val <= Date.now()) {
      clearApiCooldown('https://api.open-meteo.com');
    } else {
      setApiCooldownUntil('https://api.open-meteo.com', val, { reason: 'ViewportDemStore Cooldown' });
    }
  },

  hydrateFromStorage() {
    if (this._storageHydrated) return;
    this._storageHydrated = true;
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.entries)) return;
      const now = Date.now();
      for (const item of parsed.entries) {
        if (!item || !item.key || !Array.isArray(item.data) || item.data.length !== this.GRID_N * this.GRID_N) continue;
        if (item.ts && (now - item.ts) > this.STORAGE_TTL) continue;
        this.grids.set(item.key, {
          south: item.south,
          north: item.north,
          west: item.west,
          east: item.east,
          spanArea: item.spanArea,
          ts: item.ts || now,
          data: new Float32Array(item.data)
        });
      }
    } catch (_) {}
  },

  persistToStorage() {
    try {
      const entries = [];
      for (const [key, g] of this.grids.entries()) {
        entries.push({
          key,
          south: g.south,
          north: g.north,
          west: g.west,
          east: g.east,
          spanArea: g.spanArea,
          ts: g.ts || Date.now(),
          data: Array.from(g.data, v => Math.round(v))
        });
      }
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify({ entries: entries.slice(-this.MAX_GRIDS) }));
    } catch (_) {}
  },

  getQuantizedKey(b) {
    const q = (v) => Math.round(v / 0.35) * 0.35;
    const s = q(b.south).toFixed(2);
    const n = q(b.north).toFixed(2);
    const w = q(b.west).toFixed(2);
    const e = q(b.east).toFixed(2);
    return `${s},${n},${w},${e}`;
  },

  _requestTerrariumTile(z, tx, ty) {
    if (this._terrariumDisabled || typeof Image === 'undefined') return null;
    const n = 1 << z;
    const wx = ((tx % n) + n) % n;
    if (ty < 0 || ty >= n) return null;
    const key = `${z}|${wx}|${ty}`;
    const existing = this.terrariumTiles.get(key);
    if (existing) {
      if (existing.status === 'error' && existing.errorAt && (Date.now() - existing.errorAt) >= 30000) {
        this.terrariumTiles.delete(key);
      } else {
        this.terrariumTiles.delete(key);
        this.terrariumTiles.set(key, existing);
        return existing;
      }
    }

    if (this.terrariumTiles.size >= this.TERRARIUM_MAX_TILES) {
      const oldest = this.terrariumTiles.keys().next().value;
      if (oldest) this.terrariumTiles.delete(oldest);
    }

    const entry = { status: 'loading', z, x: wx, y: ty, data: null };
    this.terrariumTiles.set(key, entry);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        if (!this._terrariumCanvas) {
          this._terrariumCanvas = document.createElement('canvas');
          this._terrariumCanvas.width = 256;
          this._terrariumCanvas.height = 256;
          this._terrariumCtx = this._terrariumCanvas.getContext('2d', { willReadFrequently: true });
        }
        const ctx = this._terrariumCtx;
        ctx.clearRect(0, 0, 256, 256);
        ctx.drawImage(img, 0, 0, 256, 256);
        const rgba = ctx.getImageData(0, 0, 256, 256).data;
        const elev = new Float32Array(256 * 256);
        for (let i = 0; i < 65536; i++) {
          const o = i << 2;
          const h = (rgba[o] * 256 + rgba[o + 1] + rgba[o + 2] / 256) - 32768;
          elev[i] = Number.isFinite(h) ? h : 0;
        }
        entry.data = elev;
        entry.status = 'ready';
        if (this._terrariumTimer) clearTimeout(this._terrariumTimer);
        this._terrariumTimer = setTimeout(() => {
          triggerOverlayRefresh(['precip', 'temp', 'clouds', 'pollen']);
        }, 120);
      } catch (_) {
        entry.status = 'error';
        entry.errorAt = Date.now();
      }
    };
    img.onerror = () => {
      entry.status = 'error';
      entry.errorAt = Date.now();
    };
    img.src = `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${z}/${wx}/${ty}.png`;
    return entry;
  },

  requestTerrariumBounds(bounds, mapZoom) {
    if (!bounds || this._terrariumDisabled) return;
    const z = Math.max(7, Math.min(11, Math.round(mapZoom || 8)));
    const n = 1 << z;
    const nwX = lonToNormX(bounds.getWest());
    const seX = lonToNormX(bounds.getEast());
    const nwY = latToNormY(bounds.getNorth());
    const seY = latToNormY(bounds.getSouth());
    const x0 = Math.floor(nwX * n);
    let x1 = Math.floor(seX * n);
    if (x1 < x0) x1 += n;
    if ((x1 - x0 + 1) > n) x1 = x0 + n - 1;
    const y0 = Math.max(0, Math.floor(nwY * n));
    const y1 = Math.min(n - 1, Math.floor(seY * n));

    // Kachel-Burst auf max. 20 Terrarium-Tiles pro Viewport begrenzen
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 20) return;
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        this._requestTerrariumTile(z, tx, ty);
      }
    }
  },

  sampleTerrariumElevation(lat, lon) {
    if (!this.terrariumTiles.size) return null;
    const nx = ((lonToNormX(lon) % 1) + 1) % 1;
    const ny = latToNormY(lat);

    // Höchste verfügbare Zoomstufe (11 -> 7) zuerst prüfen
    for (let z = 11; z >= 7; z--) {
      const n = 1 << z;
      const gx = nx * n * 256 - 0.5;
      const gy = ny * n * 256 - 0.5;
      const tx = Math.floor(nx * n);
      const ty = Math.floor(ny * n);
      const entry = this.terrariumTiles.get(`${z}|${tx}|${ty}`);
      if (!entry || entry.status !== 'ready' || !entry.data) continue;

      const lx0 = Math.max(0, Math.min(254, Math.floor(gx - tx * 256)));
      const ly0 = Math.max(0, Math.min(254, Math.floor(gy - ty * 256)));
      const fx = Math.max(0, Math.min(1, (gx - tx * 256) - lx0));
      const fy = Math.max(0, Math.min(1, (gy - ty * 256) - ly0));
      const d = entry.data;
      const row0 = ly0 * 256;
      const row1 = (ly0 + 1) * 256;
      const h00 = d[row0 + lx0];
      const h10 = d[row0 + lx0 + 1];
      const h01 = d[row1 + lx0];
      const h11 = d[row1 + lx0 + 1];
      const h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
      if (Number.isFinite(h)) return Math.max(0, h);
    }
    return null;
  },

  scheduleFetchForMap(mapInstance) {
    if (!mapInstance || state.activeTab !== 'tab-map') return;
    if (mapInstance.getZoom() < 5) return;
    const sz = mapInstance.getSize ? mapInstance.getSize() : null;
    if (!sz || sz.x < 80 || sz.y < 80) return;

    // 1. Hochauflösende AWS Terrarium Tiles direkt laden (0 API-Quota, ~30–100m Alpentäler)
    this.requestTerrariumBounds(mapInstance.getBounds(), mapInstance.getZoom());

    // 2. Open-Meteo 12x12 Gitter als Fallback / Weitwinkel-Stütze (bei aktivem Cooldown überspringen)
    if (mapInstance.getZoom() < 6 || Date.now() < this._cooldownUntil) return;
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      if (state.activeTab !== 'tab-map') return;
      this.fetchBoundsDem(mapInstance.getBounds());
    }, 280);
  },

  async fetchBoundsDem(bounds) {
    if (!bounds) return;
    if (Date.now() < this._cooldownUntil) return;
    this.hydrateFromStorage();
    const rawS = bounds.getSouth();
    const rawN = bounds.getNorth();
    const rawW = bounds.getWest();
    let rawE = bounds.getEast();
    if (Number.isFinite(rawW) && Number.isFinite(rawE) && rawE < rawW) rawE += 360;
    if (!Number.isFinite(rawS) || !Number.isFinite(rawN) || (rawN - rawS) < 0.05 || (rawE - rawW) < 0.05) {
      return;
    }
    const padLat = (rawN - rawS) * 0.24;
    const padLon = (rawE - rawW) * 0.24;
    const b = {
      south: Math.max(-84, rawS - padLat),
      north: Math.min(84, rawN + padLat),
      west: rawW - padLon,
      east: rawE + padLon
    };
    const spanArea = (b.north - b.south) * (b.east - b.west);

    const key = this.getQuantizedKey(b);
    if (this.grids.has(key) || this.inFlight.has(key)) return;
    for (const g of this.grids.values()) {
      const mLat = (g.north - g.south) * 0.14;
      const mLon = (g.east - g.west) * 0.14;
      if (rawS >= g.south + mLat && rawN <= g.north - mLat && rawW >= g.west + mLon && rawE <= g.east - mLon && g.spanArea <= spanArea * 2.4) {
        return;
      }
    }
    this.inFlight.add(key);

    try {
      const N = this.GRID_N;
      const lats = [];
      const lons = [];
      for (let r = 0; r < N; r++) {
        const lat = b.south + (r / (N - 1)) * (b.north - b.south);
        for (let c = 0; c < N; c++) {
          const lonRaw = b.west + (c / (N - 1)) * (b.east - b.west);
          const lon = ((((lonRaw + 180) % 360) + 360) % 360) - 180;
          lats.push(lat.toFixed(4));
          lons.push(lon.toFixed(4));
        }
      }
      const CHUNK = 72;
      const merged = [];
      for (let start = 0; start < lats.length; start += CHUNK) {
        if (Date.now() < this._cooldownUntil) throw new Error('Cooldown');
        const subLats = lats.slice(start, start + CHUNK).join(',');
        const subLons = lons.slice(start, start + CHUNK).join(',');
        const url = `https://api.open-meteo.com/v1/elevation?latitude=${subLats}&longitude=${subLons}`;
        const res = await fetch(url);
        if (res.status === 429) {
          this._cooldownUntil = tripCircuitBreakerFromResponse('https://api.open-meteo.com/v1/elevation', res, this.COOLDOWN_MS, 'DEM 429');
          throw new Error('HTTP 429');
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        recordExternalNetworkCall(url, 1);
        const ch = await res.json();
        if (ch && Array.isArray(ch.elevation)) {
          for (let i = 0; i < ch.elevation.length; i++) merged.push(ch.elevation[i]);
        }
      }
      if (merged.length === N * N) {
        if (this.grids.size >= this.MAX_GRIDS) {
          const firstKey = this.grids.keys().next().value;
          if (firstKey) this.grids.delete(firstKey);
        }
        this.grids.set(key, {
          south: b.south,
          north: b.north,
          west: b.west,
          east: b.east,
          spanArea: (b.north - b.south) * (b.east - b.west),
          ts: Date.now(),
          data: new Float32Array(merged)
        });
        this.persistToStorage();
        triggerOverlayRefresh(['precip', 'temp', 'pollen']);
      }
    } catch (_) {
      // Stiller Fallback
    } finally {
      this.inFlight.delete(key);
    }
  },

  findBestGrid(lat, lon) {
    this.hydrateFromStorage();
    let best = null;
    for (const g of this.grids.values()) {
      if (lat >= g.south && lat <= g.north && lon >= g.west && lon <= g.east) {
        if (!best || g.spanArea < best.spanArea) best = g;
      }
    }
    return best;
  },

  _cubicDem(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  },

  _sampleGridBicubic(grid, lat, lon) {
    const N = this.GRID_N;
    const fr = Math.max(0, Math.min(N - 1.0001, ((lat - grid.south) / (grid.north - grid.south)) * (N - 1)));
    const fc = Math.max(0, Math.min(N - 1.0001, ((lon - grid.west) / (grid.east - grid.west)) * (N - 1)));
    const r0 = Math.floor(fr);
    const c0 = Math.floor(fc);
    const df = fr - r0;
    const dc = fc - c0;
    const d = grid.data;

    const getAt = (rr, cc) => {
      const cr = rr < 0 ? 0 : (rr >= N ? N - 1 : rr);
      const ccc = cc < 0 ? 0 : (cc >= N ? N - 1 : cc);
      return d[cr * N + ccc];
    };

    const row0 = this._cubicDem(getAt(r0 - 1, c0 - 1), getAt(r0 - 1, c0), getAt(r0 - 1, c0 + 1), getAt(r0 - 1, c0 + 2), dc);
    const row1 = this._cubicDem(getAt(r0,     c0 - 1), getAt(r0,     c0), getAt(r0,     c0 + 1), getAt(r0,     c0 + 2), dc);
    const row2 = this._cubicDem(getAt(r0 + 1, c0 - 1), getAt(r0 + 1, c0), getAt(r0 + 1, c0 + 1), getAt(r0 + 1, c0 + 2), dc);
    const row3 = this._cubicDem(getAt(r0 + 2, c0 - 1), getAt(r0 + 2, c0), getAt(r0 + 2, c0 + 1), getAt(r0 + 2, c0 + 2), dc);

    return Math.max(0, this._cubicDem(row0, row1, row2, row3, df));
  },

  _feather01(u) {
    const c = u <= 0 ? 0 : (u >= 0.22 ? 1 : (u / 0.22));
    return c * c * (3 - 2 * c);
  },

  getElevation(lat, lon, stations) {
    // Priorität 1: Hochauflösende AWS Terrarium Tiles (~30-100m, täler- & kammgenau)
    const terrariumElev = this.sampleTerrariumElevation(lat, lon);
    if (terrariumElev !== null && Number.isFinite(terrariumElev)) {
      return terrariumElev;
    }

    this.hydrateFromStorage();

    const defaultElev = (state.currentLocation && Number.isFinite(state.currentLocation.elevation))
      ? state.currentLocation.elevation
      : 674;
    let fallbackElev = defaultElev;
    if (stations && stations.length) {
      let sumW = 0, sumE = 0;
      for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        const dLat = lat - st.lat;
        const dLon = lon - st.lon;
        const d2 = dLat * dLat + dLon * dLon + 0.0009;
        const w = 1 / d2;
        sumW += w;
        sumE += w * (st.elevation !== undefined ? st.elevation : defaultElev);
      }
      if (sumW > 0) fallbackElev = sumE / sumW;
    }

    let totalDemW = 0;
    let totalDemVal = 0;
    let maxFeather = 0;
    for (const g of this.grids.values()) {
      if (lat <= g.south || lat >= g.north || lon <= g.west || lon >= g.east) continue;
      const uLat = (lat - g.south) / Math.max(1e-5, g.north - g.south);
      const uLon = (lon - g.west) / Math.max(1e-5, g.east - g.west);
      const edgeF =
        this._feather01(uLat) *
        this._feather01(1 - uLat) *
        this._feather01(uLon) *
        this._feather01(1 - uLon);
      if (edgeF <= 0.0005) continue;
      if (edgeF > maxFeather) maxFeather = edgeF;
      const w = edgeF / (Math.sqrt(Math.max(0.01, g.spanArea)) + 0.35);
      totalDemW += w;
      totalDemVal += w * this._sampleGridBicubic(g, lat, lon);
    }

    let baseElev = fallbackElev;
    if (totalDemW > 0.0005) {
      const demElev = totalDemVal / totalDemW;
      baseElev = fallbackElev + (demElev - fallbackElev) * maxFeather;
    }

    if (stations && stations.length) {
      let maxW = 0;
      let anchorDelta = 0;
      for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        const dLat = lat - st.lat;
        const dLon = (lon - st.lon) * 0.68;
        const d2 = dLat * dLat + dLon * dLon;
        if (d2 < 0.012) {
          let w = Math.exp(-d2 / 0.0012);
          if (st.isMountain) {
            const ridgeWave = Math.sin(lat * 44.0 + lon * 31.0) * 0.55 + Math.cos(lon * 52.0 - lat * 29.0) * 0.45;
            w *= 0.86 + 0.14 * ridgeWave;
          }
          if (w > maxW && st.elevation !== undefined) {
            maxW = w;
            anchorDelta = st.elevation - baseElev;
          }
        }
      }
      if (maxW > 0.015) {
        const strength = totalDemW > 0.0005 ? 0.56 : 0.44;
        baseElev += anchorDelta * (strength * maxW);
      }
    }
    return baseElev;
  }
};

// =============================================================================
// 3. VIEWPORT 5x5 FORECAST GRID STORE (Open-Meteo Multi-Point 48h Modellfeld)
// Verdichtet das Stationsnetz WELTWEIT für ALLE Overlays (inkl. Wind, CAPE, Luftdruck)
// =============================================================================
export const ViewportForecastGridStore = {
  GRID_N: 5,
  MAX_GRIDS: 10,
  STORAGE_KEY: 'viewport_forecast_grid_v3',
  STORAGE_TTL: 45 * 60 * 1000,
  STALE_TTL: 24 * 60 * 60 * 1000,
  COOLDOWN_MS: 90 * 1000,
  _storageHydrated: false,
  __cooldownUntil: 0,
  grids: new Map(),
  inFlight: new Set(),
  _debounceTimer: null,

  get _cooldownUntil() {
    return Math.max(this.__cooldownUntil || 0, getApiCooldownUntil('https://api.open-meteo.com'));
  },
  set _cooldownUntil(val) {
    this.__cooldownUntil = Number(val) || 0;
    if (!val || val <= Date.now()) {
      clearApiCooldown('https://api.open-meteo.com');
    } else {
      setApiCooldownUntil('https://api.open-meteo.com', val, { reason: 'ViewportForecastGridStore Cooldown' });
    }
  },

  hydrateFromStorage() {
    if (this._storageHydrated) return;
    this._storageHydrated = true;
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.entries)) return;
      const now = Date.now();
      for (const item of parsed.entries) {
        if (!item || !item.key || !Array.isArray(item.times) || !Array.isArray(item.points) || !item.points.length) continue;
        if (item.ts && (now - item.ts) > this.STALE_TTL) continue;
        this.grids.set(item.key, item);
      }
    } catch (_) {}
  },

  persistToStorage() {
    try {
      const now = Date.now();
      const entries = [];
      for (const [, g] of this.grids.entries()) {
        if (!g.ts || (now - g.ts) <= this.STALE_TTL) {
          entries.push(g);
        }
      }
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify({ entries: entries.slice(-this.MAX_GRIDS) }));
    } catch (_) {}
  },

  getQuantizedKey(b) {
    const q = (v) => Math.round(v / 0.5) * 0.5;
    return `${q(b.south).toFixed(2)},${q(b.north).toFixed(2)},${q(b.west).toFixed(2)},${q(b.east).toFixed(2)}`;
  },

  scheduleFetchForMap(mapInstance, delayMs = 650) {
    if (!mapInstance || state.activeTab !== 'tab-map') return;
    const z = mapInstance.getZoom ? mapInstance.getZoom() : 0;
    if (z < 5 || z > 14) return;
    if (Date.now() < this._cooldownUntil) return;
    const sz = mapInstance.getSize ? mapInstance.getSize() : null;
    if (!sz || sz.x < 80 || sz.y < 80) return;

    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      if (state.activeTab !== 'tab-map') return;
      this.fetchBoundsForecast(mapInstance.getBounds());
    }, delayMs);
  },

  async fetchBoundsForecast(bounds) {
    if (!bounds || typeof fetch !== 'function') return;
    if (Date.now() < this._cooldownUntil) return;
    this.hydrateFromStorage();

    const rawS = bounds.getSouth();
    const rawN = bounds.getNorth();
    const rawW = bounds.getWest();
    let rawE = bounds.getEast();
    if (Number.isFinite(rawW) && Number.isFinite(rawE) && rawE < rawW) rawE += 360;
    if (!Number.isFinite(rawS) || !Number.isFinite(rawN) || (rawN - rawS) < 0.05 || (rawE - rawW) < 0.05) {
      return;
    }

    const padLat = (rawN - rawS) * 0.15;
    const padLon = (rawE - rawW) * 0.15;
    const b = {
      south: Math.max(-84, rawS - padLat),
      north: Math.min(84, rawN + padLat),
      west: rawW - padLon,
      east: rawE + padLon
    };
    const spanArea = (b.north - b.south) * (b.east - b.west);
    const key = this.getQuantizedKey(b);
    const now = Date.now();

    const existing = this.grids.get(key);
    if ((existing && (now - existing.ts) <= this.STORAGE_TTL) || this.inFlight.has(key)) return;

    for (const g of this.grids.values()) {
      if ((now - g.ts) <= this.STORAGE_TTL &&
          rawS >= g.south && rawN <= g.north && rawW >= g.west && rawE <= g.east &&
          g.spanArea <= spanArea * 2.2) {
        return;
      }
    }

    this.inFlight.add(key);
    try {
      const N = this.GRID_N;
      const lats = [];
      const lons = [];
      for (let r = 0; r < N; r++) {
        const lat = b.south + (r / (N - 1)) * (b.north - b.south);
        for (let c = 0; c < N; c++) {
          const lonRaw = b.west + (c / (N - 1)) * (b.east - b.west);
          const lon = ((((lonRaw + 180) % 360) + 360) % 360) - 180;
          lats.push(lat.toFixed(3));
          lons.push(lon.toFixed(3));
        }
      }

      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(',')}&longitude=${lons.join(',')}&hourly=precipitation,snowfall,temperature_2m,relative_humidity_2m,freezing_level_height,cloud_cover_low,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code,cape&forecast_days=3&timezone=GMT`;
      const res = await fetch(url);
      if (res.status === 429) {
        this._cooldownUntil = tripCircuitBreakerFromResponse('https://api.open-meteo.com', res, this.COOLDOWN_MS, 'ForecastGrid 429');
        return;
      }
      if (!res.ok) {
        this._cooldownUntil = Date.now() + 30 * 1000;
        return;
      }
      recordExternalNetworkCall(url, 25);

      const rawJson = await res.json();
      const results = Array.isArray(rawJson) ? rawJson : (rawJson && rawJson.hourly ? [rawJson] : []);
      if (!results.length || !results[0] || !results[0].hourly || !Array.isArray(results[0].hourly.time)) {
        return;
      }

      const times = results[0].hourly.time.map(tStr => {
        const s = String(tStr);
        return new Date(s.endsWith('Z') ? s : `${s}Z`).getTime();
      });
      if (!times.length) return;

      const points = [];
      const defaultElev = Number.isFinite(state.currentLocation?.elevation) ? state.currentLocation.elevation : 500;
      const count = Math.min(results.length, lats.length);
      for (let i = 0; i < count; i++) {
        const item = results[i];
        const h = item && item.hourly;
        if (!h || !Array.isArray(h.precipitation)) continue;
        const elev = Number.isFinite(item.elevation) ? Math.round(item.elevation) : defaultElev;
        const pLat = Number.isFinite(item.latitude) ? item.latitude : parseFloat(lats[i]);
        const pLon = Number.isFinite(item.longitude) ? item.longitude : parseFloat(lons[i]);
        points.push({
          lat: Math.round(pLat * 10000) / 10000,
          lon: Math.round(pLon * 10000) / 10000,
          elev,
          precip: h.precipitation.map(v => Math.max(0, Math.round((Number(v) || 0) * 100) / 100)),
          snow: Array.isArray(h.snowfall) ? h.snowfall.map(v => Math.max(0, Math.round((Number(v) || 0) * 100) / 100)) : [],
          temp: Array.isArray(h.temperature_2m) ? h.temperature_2m.map(v => Math.round((Number(v) || 0) * 10) / 10) : [],
          rh: Array.isArray(h.relative_humidity_2m) ? h.relative_humidity_2m.map(v => Math.round(Number(v) || 84)) : [],
          freeze: Array.isArray(h.freezing_level_height) ? h.freezing_level_height.map(v => Math.round(Number(v) || 1400)) : [],
          cloudLow: Array.isArray(h.cloud_cover_low) ? h.cloud_cover_low.map(v => Math.round(Number(v) || 0)) : [],
          cloud: Array.isArray(h.cloud_cover) ? h.cloud_cover.map(v => Math.round(Number(v) || 0)) : [],
          press: Array.isArray(h.pressure_msl) ? h.pressure_msl.map(v => Math.round((Number(v) || 1013) * 10) / 10) : [],
          windSpd: Array.isArray(h.wind_speed_10m) ? h.wind_speed_10m.map(v => Math.round((Number(v) || 0) * 10) / 10) : [],
          windDir: Array.isArray(h.wind_direction_10m) ? h.wind_direction_10m.map(v => Math.round(Number(v) || 240)) : [],
          windGust: Array.isArray(h.wind_gusts_10m) ? h.wind_gusts_10m.map(v => Math.round((Number(v) || 0) * 10) / 10) : [],
          wCode: Array.isArray(h.weather_code) ? h.weather_code.map(v => Math.round(Number(v) || 0)) : [],
          cape: Array.isArray(h.cape) ? h.cape.map(v => Math.round(Number(v) || 0)) : []
        });
      }
      if (!points.length) return;

      if (this.grids.size >= this.MAX_GRIDS) {
        const firstKey = this.grids.keys().next().value;
        if (firstKey) this.grids.delete(firstKey);
      }

      this.grids.set(key, {
        key,
        south: b.south,
        north: b.north,
        west: b.west,
        east: b.east,
        spanArea,
        ts: Date.now(),
        times,
        points
      });
      this.persistToStorage();

      triggerOverlayRefresh(['precip', 'temp', 'wind', 'clouds', 'pressure', 'lightning']);
    } catch (_) {
      this.__cooldownUntil = Date.now() + 30 * 1000;
    } finally {
      this.inFlight.delete(key);
    }
  },

  getDenseStationsForTimestamp(timestampMs, latMin, latMax, lonMin, lonMax, avgWindSpd = 16, avgWindDir = 240) {
    this.hydrateFromStorage();
    if (!this.grids.size || !Number.isFinite(timestampMs)) return [];

    const now = Date.now();
    const maxAllowedAge = (now < this._cooldownUntil) ? this.STALE_TTL : this.STORAGE_TTL;
    const cLat = (latMin + latMax) * 0.5;
    const cLon = (lonMin + lonMax) * 0.5;
    let best = null;
    let bestCoversCenter = false;

    for (const g of this.grids.values()) {
      if (g.ts && (now - g.ts) > maxAllowedAge) continue;
      if (g.north < latMin || g.south > latMax || g.east < lonMin || g.west > lonMax) continue;
      const coversCenter = cLat >= g.south && cLat <= g.north && cLon >= g.west && cLon <= g.east;
      if (!best || (coversCenter && !bestCoversCenter) || (coversCenter === bestCoversCenter && g.spanArea < best.spanArea)) {
        best = g;
        bestCoversCenter = coversCenter;
      }
    }
    if (!best || !best.times.length) return [];

    const times = best.times;
    const lastIdx = times.length - 1;
    if (timestampMs < times[0] - 3600000 || timestampMs > times[lastIdx] + 3600000) return [];

    let i0 = 0;
    let i1 = 0;
    let frac = 0;
    if (timestampMs <= times[0]) {
      i0 = 0; i1 = 0; frac = 0;
    } else if (timestampMs >= times[lastIdx]) {
      i0 = lastIdx; i1 = lastIdx; frac = 0;
    } else {
      for (let i = 0; i < lastIdx; i++) {
        if (times[i] <= timestampMs && timestampMs <= times[i + 1]) {
          i0 = i;
          i1 = i + 1;
          frac = (timestampMs - times[i0]) / Math.max(1, times[i1] - times[i0]);
          break;
        }
      }
    }

    const out = [];
    for (let i = 0; i < best.points.length; i++) {
      const pt = best.points[i];
      const p0 = pt.precip && pt.precip[i0] !== undefined ? pt.precip[i0] : 0;
      const p1 = pt.precip && pt.precip[i1] !== undefined ? pt.precip[i1] : p0;
      const precip = Math.max(0, p0 + (p1 - p0) * frac);

      const s0 = pt.snow && pt.snow[i0] !== undefined ? pt.snow[i0] : 0;
      const s1 = pt.snow && pt.snow[i1] !== undefined ? pt.snow[i1] : s0;
      const snow = Math.max(0, s0 + (s1 - s0) * frac);

      const t0 = pt.temp && pt.temp[i0] !== undefined ? pt.temp[i0] : 8;
      const t1 = pt.temp && pt.temp[i1] !== undefined ? pt.temp[i1] : t0;
      const temp = t0 + (t1 - t0) * frac;

      const r0 = pt.rh && pt.rh[i0] !== undefined ? pt.rh[i0] : 84;
      const r1 = pt.rh && pt.rh[i1] !== undefined ? pt.rh[i1] : r0;
      const rh = r0 + (r1 - r0) * frac;

      const f0 = pt.freeze && pt.freeze[i0] !== undefined ? pt.freeze[i0] : Math.round(pt.elev + (temp / 0.65) * 100);
      const f1 = pt.freeze && pt.freeze[i1] !== undefined ? pt.freeze[i1] : f0;
      const freeze = f0 + (f1 - f0) * frac;

      const c0 = pt.cloud && pt.cloud[i0] !== undefined ? pt.cloud[i0] : (precip > 0.05 ? 85 : 35);
      const c1 = pt.cloud && pt.cloud[i1] !== undefined ? pt.cloud[i1] : c0;
      const cloudCover = Math.round(c0 + (c1 - c0) * frac);

      const cl0 = pt.cloudLow && pt.cloudLow[i0] !== undefined ? pt.cloudLow[i0] : Math.round(cloudCover * (pt.elev < 950 ? 0.72 : 0.42));
      const cl1 = pt.cloudLow && pt.cloudLow[i1] !== undefined ? pt.cloudLow[i1] : cl0;
      const cloudCoverLow = Math.round(cl0 + (cl1 - cl0) * frac);

      const pr0 = pt.press && pt.press[i0] !== undefined ? pt.press[i0] : 1013.2;
      const pr1 = pt.press && pt.press[i1] !== undefined ? pt.press[i1] : pr0;
      const pressureMsl = Math.round((pr0 + (pr1 - pr0) * frac) * 10) / 10;

      const ws0 = pt.windSpd && pt.windSpd[i0] !== undefined ? pt.windSpd[i0] : avgWindSpd;
      const ws1 = pt.windSpd && pt.windSpd[i1] !== undefined ? pt.windSpd[i1] : ws0;
      const windSpeed = ws0 + (ws1 - ws0) * frac;

      const wd0 = pt.windDir && pt.windDir[i0] !== undefined ? pt.windDir[i0] : avgWindDir;
      const wd1 = pt.windDir && pt.windDir[i1] !== undefined ? pt.windDir[i1] : wd0;
      let dDiff = wd1 - wd0;
      if (dDiff > 180) dDiff -= 360;
      else if (dDiff < -180) dDiff += 360;
      const windDirection = (wd0 + dDiff * frac + 360) % 360;

      const wg0 = pt.windGust && pt.windGust[i0] !== undefined ? pt.windGust[i0] : windSpeed * 1.4;
      const wg1 = pt.windGust && pt.windGust[i1] !== undefined ? pt.windGust[i1] : wg0;
      const windGusts = wg0 + (wg1 - wg0) * frac;

      const cp0 = pt.cape && pt.cape[i0] !== undefined ? pt.cape[i0] : 0;
      const cp1 = pt.cape && pt.cape[i1] !== undefined ? pt.cape[i1] : cp0;
      const cape = Math.round(cp0 + (cp1 - cp0) * frac);

      const wc = pt.wCode && pt.wCode[i0] !== undefined ? (frac < 0.5 ? pt.wCode[i0] : (pt.wCode[i1] ?? pt.wCode[i0])) : (precip > 0.1 ? 61 : (cloudCoverLow >= 70 ? 45 : 2));

      out.push({
        lat: pt.lat,
        lon: pt.lon,
        elevation: pt.elev,
        precip: Math.max(precip, snow * 0.85),
        snow,
        temperature: temp,
        relativeHumidity: rh,
        freezingLevelHeight: freeze,
        wetBulbC: MicroEngine.computeWetBulbTemp(temp, rh, Math.round((pressureMsl || 1013.25) * Math.pow(1 - Math.min(8000, Math.max(0, pt.elev || 0)) / 44330, 5.255))),
        cloudCover,
        cloudCoverLow,
        pressureMsl,
        windSpeed,
        windDirection,
        windGusts,
        cape,
        weatherCode: wc,
        isGridPoint: true
      });
    }
    return out;
  }
};

/**
 * 4. PollenGridStore — 4x4 Multi-Point Batch Grid von Open-Meteo Air Quality (0 API-Spam, 30m Cache)
 */
export const PollenGridStore = {
  cache: new Map(),
  activeGrid: null,
  fetchTimer: null,
  isFetching: false,
  TTL_MS: 30 * 60 * 1000,

  scheduleFetchForMap(mapInst) {
    if (!mapInst || state.pollenEnabled === false) return;
    if (state.map?.activeOverlay !== 'pollen') return;
    const b = mapInst.getBounds();
    if (!b) return;
    const south = Math.max(-80, b.getSouth() - 0.15);
    const north = Math.min(80, b.getNorth() + 0.15);
    const west = b.getWest() - 0.2;
    const east = b.getEast() + 0.2;
    const q = (v) => (Math.round(v / 0.4) * 0.4).toFixed(2);
    const key = `${q(south)},${q(north)},${q(west)},${q(east)}`;

    const cached = this.cache.get(key);
    if (cached && (Date.now() - cached.ts) < this.TTL_MS) {
      this.activeGrid = cached;
      return;
    }
    if (this.fetchTimer) clearTimeout(this.fetchTimer);
    this.fetchTimer = setTimeout(() => this._fetchGrid(key, south, north, west, east), 280);
  },

  async _fetchGrid(key, south, north, west, east) {
    if (this.isFetching || state.pollenEnabled === false) return;
    this.isFetching = true;
    try {
      const n = 4;
      const lats = [];
      const lons = [];
      for (let r = 0; r < n; r++) {
        const lat = south + (north - south) * (r / (n - 1));
        for (let c = 0; c < n; c++) {
          const lon = west + (east - west) * (c / (n - 1));
          lats.push(lat.toFixed(2));
          lons.push(lon.toFixed(2));
        }
      }
      const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats.join(',')}&longitude=${lons.join(',')}&hourly=alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,ragweed_pollen&timezone=GMT&forecast_days=3`;
      const res = await fetch(url);
      if (!res.ok) return;
      const json = await res.json();
      const arr = Array.isArray(json) ? json : [json];
      if (!arr.length || !arr[0]?.hourly?.time) return;

      const timeMs = arr[0].hourly.time.map(t => Date.parse(String(t).endsWith('Z') ? t : `${t.length === 16 ? `${t}:00` : t}Z`));
      const points = arr.map((item, idx) => ({
        lat: Number(lats[idx]),
        lon: Number(lons[idx]),
        hourly: item.hourly
      }));

      const entry = { key, south, north, west, east, n, ts: Date.now(), timeMs, points };
      if (this.cache.size >= 16) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      this.cache.set(key, entry);
      this.activeGrid = entry;
      triggerOverlayRefresh(['pollen']);
    } catch (_) {
      // silent fallback
    } finally {
      this.isFetching = false;
    }
  },

  sampleAtLatLon(lat, lon, speciesMode = 'personal', profile = null, timestampMs = Date.now(), opts = {}) {
    const g = this.activeGrid;
    if (!g || !g.points || g.points.length === 0) {
      return { hasData: false, maxVal: 0, ratio: 0, level: 0, label: 'Keine', color: '#30d158', topName: '', breakdown: [], altitudeReliefPct: 0, rainWashout: false };
    }
    let tIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < g.timeMs.length; i++) {
      const d = Math.abs(g.timeMs[i] - timestampMs);
      if (d < bestDiff) { bestDiff = d; tIdx = i; }
    }

    const keysToCheck = (speciesMode === 'all')
      ? ALL_POLLEN_KEYS
      : ((speciesMode === 'personal')
          ? (Array.isArray(profile?.allergens) && profile.allergens.length ? profile.allergens : ALL_POLLEN_KEYS)
          : [speciesMode]);
    const sensitivity = profile?.sensitivity || 'normal';

    // Inverse-distance weighting across 16 grid points for smooth bilinear feel
    let sumW = 0;
    const weightedSums = {};
    keysToCheck.forEach(k => { weightedSums[k] = 0; });

    for (const pt of g.points) {
      const d2 = (lat - pt.lat) ** 2 + (lon - pt.lon) ** 2;
      const w = 1 / (d2 + 0.01);
      sumW += w;
      for (const k of keysToCheck) {
        const spec = POLLEN_SPECIES.find(s => s.key === k);
        if (!spec) continue;
        const val = Math.max(0, Number(pt.hourly?.[spec.apiField]?.[tIdx]) || 0);
        weightedSums[k] += w * val;
      }
    }

    let maxVal = 0;
    let maxRatio = 0;
    let maxLevel = 0;
    let topName = '';
    let topLabel = 'Keine';
    let topColor = '#30d158';
    let maxReliefPct = 0;
    let anyRainWashout = false;
    const breakdown = [];
    const elev = Number.isFinite(opts?.elevation)
      ? opts.elevation
      : (ViewportDemStore.getElevation(lat, lon) ?? 500);
    const precipMm = Math.max(0, Number(opts?.precipMm) || 0);

    for (const k of keysToCheck) {
      const spec = POLLEN_SPECIES.find(s => s.key === k);
      if (!spec) continue;
      const rawVal = sumW > 0 ? Math.round(weightedSums[k] / sumW) : 0;
      const phys = applyAltitudeAndRainPhysics(rawVal, { elevation: elev, precipMm });
      const val = phys.effective;
      if (phys.altitudeReliefPct > maxReliefPct) maxReliefPct = phys.altitudeReliefPct;
      if (phys.rainWashout) anyRainWashout = true;
      const ratio = pollenRatioForSpecies(k, val, sensitivity);
      const cls = classifySpeciesLevel(k, val, sensitivity);
      if (val >= 1) breakdown.push({ key: k, name: spec.name, icon: spec.icon, value: val, ...cls });
      if (ratio > maxRatio || (ratio === maxRatio && val > maxVal)) {
        maxRatio = ratio;
        maxVal = val;
        maxLevel = cls.level;
        topName = spec.name;
        topLabel = cls.label;
        topColor = cls.color;
      }
    }

    return {
      hasData: true,
      maxVal,
      ratio: maxRatio,
      level: maxLevel,
      label: topLabel,
      color: topColor,
      topName,
      altitudeReliefPct: maxReliefPct,
      rainWashout: anyRainWashout,
      breakdown: breakdown.sort((a, b) => b.level - a.level || b.value - a.value)
    };
  }
};
