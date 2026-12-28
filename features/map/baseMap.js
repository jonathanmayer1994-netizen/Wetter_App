/**
 * BEST WEATHER — Grundkarte: Vektorkacheln von OpenFreeMap und eigene Schummerung
 *
 * Beide Karten der App benutzen sie; wie sie aussehen, steht in mapStyle.js und in features/tour/topoStyle.js.
 * Straßen, Gewässer, Orte und Grenzen: OpenFreeMap (Schema von OpenMapTiles, © OpenStreetMap-Mitwirkende), frei und ohne
 * Schlüssel. Das Relief rechnet die App aus öffentlichen Höhenkacheln. Zeichnen: protomaps-leaflet (BSD-3-Clause), erst beim
 * ersten Öffnen geladen.
 */

import { loadTerrainTile } from '../../core/geo/terrainTiles.js';
import { loadTileBytes } from '../../core/geo/tileBytes.js';
import { AlpineStorage } from '../../storage.js';

const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const TILEJSON_KEY = 'bw_ofm_tilejson_v1';
const TILEJSON_TTL_MS = 24 * 3600000;
const VENDOR_SRC = './vendor/protomaps-leaflet/protomaps-leaflet.js';
const MAX_DATA_ZOOM = 14;

/* ---------- Vector tiles ---------- */

/** @type {Promise<any>|null} */
let vendorPromise = null;

function loadRenderer() {
  const w = /** @type {any} */ (window);
  if (w.protomapsL) return Promise.resolve(w.protomapsL);
  if (!vendorPromise) {
    vendorPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = VENDOR_SRC;
      script.onload = () => (w.protomapsL ? resolve(w.protomapsL) : reject(new Error('Kartenmodul unvollständig')));
      script.onerror = () => {
        vendorPromise = null;
        script.remove();
        reject(new Error('Kartenmodul nicht ladbar'));
      };
      document.head.appendChild(script);
    });
  }
  return vendorPromise;
}

/** Only accept tile templates from the provider itself. */
export function pickTileTemplate(tileJson) {
  const tpl = tileJson && Array.isArray(tileJson.tiles) ? String(tileJson.tiles[0] || '') : '';
  return /^https:\/\/tiles\.openfreemap\.org\/[\w./-]+\/\{z\}\/\{x\}\/\{y\}\.pbf$/.test(tpl) ? tpl : null;
}

/** @type {Promise<string>|null} */
let templatePromise = null;

/** Der Anbieter benennt den Ordner der Kacheln mit jeder Aktualisierung um. Deshalb wird die Adresse täglich nachgefragt. */
async function findTileTemplate() {
  const saved = AlpineStorage.safeGetItem(TILEJSON_KEY, null);
  const known = pickTileTemplate({ tiles: [saved?.template] });
  if (known && Date.now() - saved.ts < TILEJSON_TTL_MS) return known;
  const latest = await fetch(TILEJSON_URL).then((res) => (res.ok ? res.json() : null)).then(pickTileTemplate).catch(() => null);
  if (latest) AlpineStorage.safeSetItem(TILEJSON_KEY, { template: latest, ts: Date.now() });
  if (!latest && !known) throw new Error('Kartenadresse nicht verfügbar');
  return latest || known;
}

function resolveTileTemplate() {
  templatePromise ??= findTileTemplate().catch((err) => {
    templatePromise = null;
    throw err;
  });
  return templatePromise;
}

const TILE_MEMORY_LIMIT = 48;
/** @type {Map<string, Promise<ArrayBuffer>>} */
const tileMemory = new Map();

const tileUrl = async (z, x, y) => (await resolveTileTemplate()).replace('{z}', z).replace('{x}', x).replace('{y}', y);

/** Shared by the base and the label layer, so every tile is fetched once. */
const tileSource = {
  async getZxy(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let pending = tileMemory.get(key);
    if (pending) tileMemory.delete(key);
    else pending = loadTileBytes(`ofm/${key}`, () => tileUrl(z, x, y));
    tileMemory.set(key, pending);
    if (tileMemory.size > TILE_MEMORY_LIMIT) tileMemory.delete(tileMemory.keys().next().value);
    try {
      return { data: await pending };
    } catch (_) {
      tileMemory.delete(key);
      // Mit diesem Namen meldet der Zeichner keinen Fehler und merkt sich keine leere Kachel.
      throw Object.assign(new Error('Kartenkachel nicht verfügbar'), { name: 'AbortError' });
    }
  }
};

/**
 * Ebene für Leaflet, die schon da ist, während der Zeichner noch lädt.
 * @param {(P: any) => { paintRules?: any[], labelRules?: any[], backgroundColor?: string }} buildStyle bekommt den Zeichner
 * @param {{pane: string, maxZoom?: number, className?: string, onError?: (e: Error) => void}} opts
 */
export function createVectorLayer(buildStyle, { pane, maxZoom = 20, className = '', onError }) {
  const group = L.layerGroup();
  loadRenderer().then((P) => {
    const layer = P.leafletLayer({
      url: tileSource,
      maxDataZoom: MAX_DATA_ZOOM,
      maxZoom,
      pane,
      className,
      attribution: '',
      lang: 'de',
      devicePixelRatio: Math.min(2, window.devicePixelRatio || 1),
      ...buildStyle(P),
      keepBuffer: 2,
      updateWhenZooming: false,
      updateWhenIdle: true
    });
    group.addLayer(layer);
    const retry = () => { if (layer._map) layer.rerenderTiles(); };
    group.on('add', () => window.addEventListener('online', retry));
    group.on('remove', () => window.removeEventListener('online', retry));
    window.addEventListener('online', retry);
  }).catch((err) => { if (onError) onError(err); });
  return group;
}

/* ---------- Relief ---------- */

/**
 * Schummerung mit Licht aus Nordwesten.
 * @returns {Uint8ClampedArray<ArrayBuffer>} RGBA; 'tint' = black/white with alpha, 'multiply' = opaque grey
 */
export function shadeRelief(elev, size, metersPerPixel, exaggeration, mode) {
  const out = new Uint8ClampedArray(size * size * 4);
  const k = exaggeration / metersPerPixel;
  const height = (x, y) => Math.max(0, elev[y * size + x]); // The tiles include the sea floor
  const flat = Math.SQRT1_2;
  for (let y = 0; y < size; y++) {
    const y0 = y > 0 ? y - 1 : y;
    const y1 = y < size - 1 ? y + 1 : y;
    for (let x = 0; x < size; x++) {
      const x0 = x > 0 ? x - 1 : x;
      const x1 = x < size - 1 ? x + 1 : x;
      const dx = ((height(x1, y) - height(x0, y)) * k) / (x1 - x0);
      const dy = ((height(x, y1) - height(x, y0)) * k) / (y1 - y0);
      // Richtung des Lichts: 45° über dem Horizont aus Nordwesten
      const lit = (0.5 * dx + 0.5 * dy + flat) / Math.sqrt(dx * dx + dy * dy + 1);
      const rel = (lit - flat) / flat; // < 0 shadow, 0 flat, > 0 sunlit
      const o = (y * size + x) * 4;
      if (mode === 'multiply') {
        out[o] = out[o + 1] = out[o + 2] = 255 * Math.min(1, 1 + Math.max(-0.85, rel));
        out[o + 3] = 255;
      } else {
        const v = rel > 0 ? 255 : 0;
        out[o] = out[o + 1] = out[o + 2] = v;
        out[o + 3] = 255 * (rel > 0 ? Math.min(0.42, rel * 0.9) : Math.min(0.72, -rel * 0.85));
      }
    }
  }
  return out;
}

/** @param {{pane: string, mode: 'tint'|'multiply', opacity?: number, className?: string, maxZoom?: number}} opts */
export function createReliefLayer({ pane, mode, opacity = 1, className = '', maxZoom = 20 }) {
  const Relief = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 256;
      const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (coords.y + 0.5)) / 2 ** coords.z))) * 180 / Math.PI;
      const metersPerPixel = 156543.034 * Math.cos(lat * Math.PI / 180) / 2 ** coords.z;
      const exaggeration = Math.max(1, Math.min(4, 1 + (12 - coords.z) * 0.45));
      loadTerrainTile(coords.z, coords.x, coords.y).then((elev) => {
        const ctx = tile.getContext('2d');
        if (ctx && elev) ctx.putImageData(new ImageData(shadeRelief(elev, 256, metersPerPixel, exaggeration, mode), 256, 256), 0, 0);
        done(elev ? null : new Error('Höhenkachel fehlt'), tile);
      });
      return tile;
    }
  });
  return new Relief({ pane, opacity, className, maxNativeZoom: 12, maxZoom, keepBuffer: 1, updateWhenZooming: false, updateWhenIdle: true });
}
