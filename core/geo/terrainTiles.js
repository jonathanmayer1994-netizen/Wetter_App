/**
 * BEST WEATHER — Geländehöhen aus "Terrain Tiles" (Terrarium-Format, Open Data bei AWS)
 *
 * Eine Quelle für Karte, Tourprofil und Hangneigung. Im Alpenraum stammen die Höhen aus Geländemodellen mit
 * etwa 10 bis 30 m Raster: Kleine Felsstufen und Rinnen fehlen darin.
 */

import { loadTileBytes } from './tileBytes.js';

const TILE_URL = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';
const SIZE = 256;
const MAX_TILES = 96;
const RETRY_AFTER_MS = 30 * 1000;
/** Feinste Stufe: rund 13 m je Bildpunkt in den Alpen, darunter wäre es nur noch hochgerechnet. */
const TERRAIN_MAX_ZOOM = 13;

/** @type {Map<string, { data: Float32Array | null, promise: Promise<Float32Array | null> | null, failedAt: number }>} */
const tiles = new Map();
let canvas = null;

/** Höhe in Metern je Bildpunkt aus den Farbwerten einer Kachel. */
export function decodeTerrarium(rgba) {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  }
  return heights;
}

async function loadImage(key) {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([await loadTileBytes(`terrain/${key}`, () => `${TILE_URL}/${key}.png`)], { type: 'image/png' }));
  try {
    img.src = url;
    await img.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.drawImage(img, 0, 0);
  return decodeTerrarium(ctx.getImageData(0, 0, SIZE, SIZE).data);
}

const tileKey = (z, x, y) => `${z}/${x}/${y}`;

/** Lädt eine Höhenkachel; null, wenn es sie nicht gibt oder das Netz fehlt. */
export function loadTerrainTile(z, x, y) {
  const count = 2 ** z;
  if (typeof Image === 'undefined' || y < 0 || y >= count) return Promise.resolve(null);
  const col = ((x % count) + count) % count;
  const key = tileKey(z, col, y);
  const known = tiles.get(key);
  if (known && !(known.failedAt && Date.now() - known.failedAt > RETRY_AFTER_MS)) {
    tiles.delete(key);
    tiles.set(key, known);
    return known.promise || Promise.resolve(known.data);
  }
  if (tiles.size >= MAX_TILES) tiles.delete(tiles.keys().next().value);
  const entry = { data: null, promise: null, failedAt: 0 };
  entry.promise = loadImage(key)
    .then((data) => { entry.data = data; }, () => { entry.failedAt = Date.now(); })
    .then(() => {
      entry.promise = null;
      return entry.data;
    });
  tiles.set(key, entry);
  return entry.promise;
}

/** Kachel und Bildpunkt eines Ortes in der Web-Mercator-Projektion. */
export function tilePositionOf(lat, lon, z) {
  const count = 2 ** z;
  const rad = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  const gx = (((lon + 180) / 360) % 1) * count;
  const gy = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * count;
  const x = Math.floor(gx);
  const y = Math.floor(gy);
  return { x, y, px: (gx - x) * SIZE - 0.5, py: (gy - y) * SIZE - 0.5 };
}

export const metresPerPixel = (lat, z) => (40075016.7 * Math.cos((lat * Math.PI) / 180)) / (SIZE * 2 ** z);

/** Höhe zwischen den vier umliegenden Bildpunkten. */
export function sampleHeight(data, px, py) {
  const x0 = Math.max(0, Math.min(SIZE - 2, Math.floor(px)));
  const y0 = Math.max(0, Math.min(SIZE - 2, Math.floor(py)));
  const fx = Math.max(0, Math.min(1, px - x0));
  const fy = Math.max(0, Math.min(1, py - y0));
  const at = (x, y) => data[y * SIZE + x];
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

/** Hangneigung und Ausrichtung (Verfahren nach Horn, 3 × 3 Bildpunkte). `aspectDeg` ist die Richtung, in die der Hang abfällt. */
export function slopeAt(data, col, row, metres) {
  const x = Math.max(0, Math.min(SIZE - 1, col));
  const y = Math.max(0, Math.min(SIZE - 1, row));
  const west = Math.max(0, x - 1);
  const east = Math.min(SIZE - 1, x + 1);
  const north = Math.max(0, y - 1);
  const south = Math.min(SIZE - 1, y + 1);
  const at = (cx, cy) => data[cy * SIZE + cx];
  const dzdx = ((at(east, north) + 2 * at(east, y) + at(east, south)) - (at(west, north) + 2 * at(west, y) + at(west, south))) / (4 * (east - west) * metres);
  const dzdy = ((at(west, south) + 2 * at(x, south) + at(east, south)) - (at(west, north) + 2 * at(x, north) + at(east, north))) / (4 * (south - north) * metres);
  const slopeDeg = Math.atan(Math.hypot(dzdx, dzdy)) * (180 / Math.PI);
  // Bildzeilen laufen nach Süden: positives dzdy heißt, das Gelände steigt nach Süden an und fällt nach Norden ab
  const aspectDeg = (Math.atan2(-dzdx, dzdy) * (180 / Math.PI) + 360) % 360;
  return { slopeDeg, aspectDeg };
}

/** Höhe eines Ortes aus schon geladenen Kacheln, feinste Stufe zuerst; null, wenn noch keine geladen ist. */
export function heightFromLoadedTiles(lat, lon) {
  for (let z = TERRAIN_MAX_ZOOM; z >= 4; z--) {
    const { x, y, px, py } = tilePositionOf(lat, lon, z);
    const data = tiles.get(tileKey(z, x, y))?.data;
    if (data) return sampleHeight(data, px, py);
  }
  return null;
}

/**
 * Höhe, Hangneigung und Ausrichtung entlang eines Weges. Sehr lange Strecken nutzen eine gröbere Stufe, um Daten
 * zu sparen; die Hangneigung fehlt dann, weil sie zu flach ausfiele.
 * @param {Array<{ lat: number, lon: number }>} points
 * @returns {Promise<Array<{ elevation: number, slopeDeg: number | null, aspectDeg: number | null } | null>>}
 */
export async function terrainAlong(points, { maxTiles = 16 } = {}) {
  let zoom = TERRAIN_MAX_ZOOM;
  let places = [];
  let wanted = new Map();
  for (; zoom >= 8; zoom--) {
    const z = zoom;
    places = points.map((p) => tilePositionOf(p.lat, p.lon, z));
    wanted = new Map(places.map((p) => [`${p.x}/${p.y}`, p]));
    if (wanted.size <= maxTiles) break;
  }
  const loaded = new Map(await Promise.all([...wanted].map(async ([key, p]) => /** @type {[string, Float32Array | null]} */ ([key, await loadTerrainTile(zoom, p.x, p.y)]))));
  return places.map((p, i) => {
    const data = loaded.get(`${p.x}/${p.y}`);
    if (!data) return null;
    const slope = zoom === TERRAIN_MAX_ZOOM ? slopeAt(data, Math.round(p.px), Math.round(p.py), metresPerPixel(points[i].lat, zoom)) : null;
    return { elevation: sampleHeight(data, p.px, p.py), slopeDeg: slope?.slopeDeg ?? null, aspectDeg: slope?.aspectDeg ?? null };
  });
}

/** Klassen der Hangneigung, wie sie in Lawinenkarten üblich sind. */
export const SLOPE_CLASSES = Object.freeze([
  { from: 45, label: 'über 45°', rgb: [126, 87, 194] },
  { from: 40, label: '40 bis 45°', rgb: [211, 47, 47] },
  { from: 35, label: '35 bis 40°', rgb: [245, 124, 0] },
  { from: 30, label: '30 bis 35°', rgb: [253, 216, 53] }
]);

/** Leaflet-Ebene, die Hänge ab 30° einfärbt. */
export function createSlopeLayer(L, options = {}) {
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('canvas');
      tile.width = SIZE;
      tile.height = SIZE;
      loadTerrainTile(coords.z, coords.x, coords.y).then((data) => {
        if (!data) {
          done(new Error('Höhenkachel fehlt'), tile);
          return;
        }
        const ctx = tile.getContext('2d');
        const image = ctx.createImageData(SIZE, SIZE);
        const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (coords.y + 0.5)) / 2 ** coords.z))) * 180) / Math.PI;
        const metres = metresPerPixel(lat, coords.z);
        for (let y = 0; y < SIZE; y++) {
          for (let x = 0; x < SIZE; x++) {
            const { slopeDeg } = slopeAt(data, x, y, metres);
            const hit = SLOPE_CLASSES.find((c) => slopeDeg >= c.from);
            if (hit) image.data.set([...hit.rgb, 165], (y * SIZE + x) * 4);
          }
        }
        ctx.putImageData(image, 0, 0);
        done(null, tile);
      });
      return tile;
    }
  });
  return new Layer({ minZoom: 11, maxNativeZoom: TERRAIN_MAX_ZOOM, tileSize: SIZE, updateWhenZooming: false, ...options });
}
