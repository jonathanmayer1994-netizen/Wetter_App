/**
 * BEST WEATHER — Grundkarte: Vektorkacheln von OpenFreeMap und eigene Schummerung
 *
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
const FONT = '-apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif';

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

/** @type {Record<string, Record<string, string>>} Farben der Kartenteile je Darstellung */
const THEMES = Object.freeze({
  dark: {
    land: '#38445a', water: '#16294a', wood: '#33493f', grass: '#3a4c4c', ice: '#6d83a6', rock: '#434f63',
    urban: '#465470', roadMajor: '#94a4c0', roadMinor: '#65748f', rail: '#6c7a94', path: '#7f8ea8',
    border: '#c3d0e4', borderMinor: '#8494ae',
    text: '#f1f5fb', textMinor: '#c9d4e4', textPeak: '#e4d7bd', textWater: '#8fb4e0', halo: '#0b1220'
  },
  light: {
    land: '#f3f1ea', water: '#a9cdea', wood: '#cfe3c1', grass: '#e1ecd0', ice: '#eaf4fb', rock: '#e4e0d8',
    urban: '#e6e2da', roadMajor: '#f0b765', roadMinor: '#ffffff', rail: '#a9a9ad', path: '#b59b7c',
    border: '#6b5a7d', borderMinor: '#a99bb5',
    text: '#1c2430', textMinor: '#3d4858', textPeak: '#5b4326', textWater: '#2b5f92', halo: '#ffffff'
  }
});

const isClass = (...names) => (_z, f) => names.includes(f.props.class);
const rampWidth = (stops) => (z) => {
  if (z <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z0, w0] = stops[i - 1];
    const [z1, w1] = stops[i];
    if (z <= z1) return w0 + (w1 - w0) * ((z - z0) / (z1 - z0));
  }
  return stops[stops.length - 1][1];
};

function borderRules(P, c) {
  const line = (color, width, dash) => new P.LineSymbolizer({ color, width, ...(dash ? { dash, dashColor: color, dashWidth: width } : {}) });
  return [
    { dataLayer: 'boundary', minzoom: 6, symbolizer: line(c.borderMinor, 0.8, [3, 3]), filter: (_z, f) => f.props.admin_level === 4 && !f.props.maritime },
    { dataLayer: 'boundary', symbolizer: line(c.border, rampWidth([[4, 0.8], [9, 1.5], [14, 2.4]])), filter: (_z, f) => f.props.admin_level === 2 && !f.props.maritime }
  ];
}

function paintRules(P, c) {
  const fill = (color, opacity = 1) => new P.PolygonSymbolizer({ fill: color, opacity });
  const line = (color, stops) => new P.LineSymbolizer({ color, width: rampWidth(stops), lineCap: 'round', lineJoin: 'round' });
  return [
    { dataLayer: 'landcover', symbolizer: fill(c.grass), filter: isClass('grass', 'farmland', 'wetland') },
    { dataLayer: 'landcover', symbolizer: fill(c.wood), filter: isClass('wood') },
    { dataLayer: 'landcover', symbolizer: fill(c.rock), filter: isClass('rock', 'sand') },
    { dataLayer: 'landcover', symbolizer: fill(c.ice), filter: isClass('ice') },
    { dataLayer: 'landuse', symbolizer: fill(c.urban), filter: isClass('residential', 'suburb', 'commercial', 'industrial', 'retail') },
    { dataLayer: 'water', symbolizer: fill(c.water) },
    { dataLayer: 'waterway', minzoom: 8, symbolizer: line(c.water, [[8, 0.8], [14, 2.6]]), filter: isClass('river', 'canal') },
    { dataLayer: 'waterway', minzoom: 12, symbolizer: line(c.water, [[12, 0.6], [16, 1.6]]), filter: isClass('stream') },
    { dataLayer: 'building', minzoom: 14, symbolizer: fill(c.roadMinor, 0.55) },
    { dataLayer: 'transportation', minzoom: 13, symbolizer: new P.LineSymbolizer({ color: c.path, width: 0.9, dash: [3, 2], dashColor: c.path, dashWidth: 0.9 }), filter: isClass('path', 'track') },
    { dataLayer: 'transportation', minzoom: 10, symbolizer: line(c.rail, [[10, 0.6], [15, 1.4]]), filter: isClass('rail') },
    { dataLayer: 'transportation', minzoom: 12, symbolizer: line(c.roadMinor, [[12, 0.7], [15, 3], [18, 8]]), filter: isClass('minor', 'service') },
    { dataLayer: 'transportation', minzoom: 9, symbolizer: line(c.roadMinor, [[9, 0.6], [12, 1.6], [15, 4.5], [18, 11]]), filter: isClass('secondary', 'tertiary') },
    { dataLayer: 'transportation', minzoom: 7, symbolizer: line(c.roadMajor, [[7, 0.5], [10, 1.2], [14, 4], [18, 13]]), filter: isClass('trunk', 'primary') },
    { dataLayer: 'transportation', minzoom: 6, symbolizer: line(c.roadMajor, [[6, 0.7], [10, 2], [14, 5], [18, 15]]), filter: isClass('motorway') }
  ];
}

const NAME_PROPS = ['name:de', 'name:latin', 'name'];

function labelRules(P, c) {
  const byRank = (a, b) => (Number(a.rank) || 99) - (Number(b.rank) || 99);
  const text = (fill, fontSize, fontWeight, extra = {}) => new P.CenteredTextSymbolizer({
    labelProps: NAME_PROPS, fontFamily: FONT, fill, stroke: c.halo, width: 1.4, fontSize, fontWeight, lineHeight: 1.35, ...extra
  });
  // „Zugspitze 2962 m“
  const peakText = new P.CenteredTextSymbolizer({
    labelProps: ['bwPeak'], fontFamily: FONT, fill: c.textPeak, stroke: c.halo, width: 1.4, fontSize: 11, fontWeight: 600, lineHeight: 1.35, maxLineChars: 14
  });
  const peakSymbolizer = {
    place(layout, geom, feature) {
      const p = feature.props;
      const name = p['name:de'] || p['name:latin'] || p.name;
      if (!name) return undefined;
      const ele = Math.round(Number(p.ele));
      const isSpotHeight = /^P\.?\s*\d+/.test(name);
      p.bwPeak = `▲\u00a0${name}${ele > 0 && !isSpotHeight ? ` ${ele}\u00a0m` : ''}`;
      return peakText.place(layout, geom, feature);
    }
  };
  return [
    { dataLayer: 'place', maxzoom: 6, symbolizer: text(c.textMinor, 12, 600, { textTransform: 'uppercase', letterSpacing: 1 }), filter: isClass('country'), sort: byRank },
    { dataLayer: 'place', minzoom: 5, symbolizer: text(c.text, (z) => (z >= 11 ? 16 : 13), 700), filter: (z, f) => f.props.class === 'city' && (z >= 7 || Number(f.props.rank) <= 6), sort: byRank },
    { dataLayer: 'place', minzoom: 8, symbolizer: text(c.text, (z) => (z >= 12 ? 14 : 12), 600), filter: (z, f) => f.props.class === 'town' && (z >= 9 || Number(f.props.rank) <= 11), sort: byRank },
    { dataLayer: 'mountain_peak', minzoom: 10, symbolizer: peakSymbolizer, filter: (z, f) => ['peak', 'volcano'].includes(f.props.class) && (z >= 12 || Number(f.props.rank) <= 2), sort: byRank },
    { dataLayer: 'place', minzoom: 10, symbolizer: text(c.textMinor, (z) => (z >= 13 ? 13 : 11), 600), filter: isClass('village'), sort: byRank },
    { dataLayer: 'place', minzoom: 13, symbolizer: text(c.textMinor, 11, 500), filter: isClass('hamlet', 'suburb', 'neighbourhood', 'quarter'), sort: byRank },
    { dataLayer: 'water_name', minzoom: 9, symbolizer: text(c.textWater, 11, 500, { fontStyle: 'italic' }), filter: isClass('lake', 'sea', 'ocean') }
  ];
}

/**
 * Ebene für Leaflet, die schon da ist, während der Zeichner noch lädt.
 * @param {'dark'|'light'} themeName
 * @param {{labels: boolean, pane: string, maxZoom?: number, className?: string, onError?: (e: Error) => void}} opts
 */
export function createVectorLayer(themeName, { labels, pane, maxZoom = 20, className = '', onError }) {
  const theme = THEMES[themeName];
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
      backgroundColor: labels ? undefined : theme.land,
      devicePixelRatio: Math.min(2, window.devicePixelRatio || 1),
      paintRules: labels ? borderRules(P, theme) : paintRules(P, theme),
      labelRules: labels ? labelRules(P, theme) : [],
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
