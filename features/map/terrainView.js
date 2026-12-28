/**
 * BEST WEATHER — Geländehöhen des Kartenausschnitts
 * Eine feste Zoomstufe mit höchstens 20 Kacheln, damit die Karte die Höhe jedes Bildpunkts sofort ablesen kann.
 */

import { loadTerrainTile } from '../../core/geo/terrainTiles.js';
import { latToNormY, lonToNormX } from './mapMercator.js';

const MAX_TILES = 20;
const SIZE = 256;

/** @type {{ count: number, z: number, x0: number, y0: number, cols: number, rows: number, tiles: Array<Float32Array | null> } | null} */
let view = null;
let requestId = 0;
/** Zählt jede Änderung der geladenen Höhen */
export const terrainState = { version: 0 };

/** Kachelausschnitt: die feinste Stufe bis 12, die mit wenigen Kacheln auskommt. */
function terrainTilesFor(bounds, mapZoom) {
  const west = lonToNormX(bounds.west);
  const east = lonToNormX(bounds.east);
  const north = latToNormY(bounds.north);
  const south = latToNormY(bounds.south);
  for (let z = Math.max(2, Math.min(12, Math.round(mapZoom))); ; z--) {
    const count = 2 ** z;
    const x0 = Math.floor(west * count);
    const y0 = Math.max(0, Math.floor(north * count));
    const cols = Math.floor(east * count) - x0 + 1;
    const rows = Math.min(count - 1, Math.floor(south * count)) - y0 + 1;
    if (cols * rows <= MAX_TILES || z <= 0) return { z, count, x0, y0, cols, rows };
  }
}

/** Lädt die Höhen des Ausschnitts; bis alle da sind, gilt der bisherige. */
export async function updateTerrainView(bounds, mapZoom, onReady) {
  const next = terrainTilesFor(bounds, mapZoom);
  const covers = view && view.z === next.z && view.x0 <= next.x0 && view.y0 <= next.y0 &&
    view.x0 + view.cols >= next.x0 + next.cols && view.y0 + view.rows >= next.y0 + next.rows && !view.tiles.includes(null);
  if (covers) return;
  const id = ++requestId;
  const tiles = await Promise.all(Array.from({ length: next.cols * next.rows }, (_, i) =>
    loadTerrainTile(next.z, next.x0 + (i % next.cols), next.y0 + Math.floor(i / next.cols))));
  if (id !== requestId || tiles.every((t) => t === null)) return;
  view = { ...next, tiles };
  terrainState.version++;
  onReady?.();
}

/** Höhe in Metern an einer Stelle der Mercator-Karte (0 bis 1); NaN, wenn die Kachel fehlt. */
export function heightAt(normX, normY) {
  if (!view) return NaN;
  const gx = normX * view.count - view.x0;
  const gy = normY * view.count - view.y0;
  if (gx < 0 || gy < 0 || gx >= view.cols || gy >= view.rows) return NaN;
  const col = Math.floor(gx);
  const row = Math.floor(gy);
  const data = view.tiles[row * view.cols + col];
  return data ? data[Math.floor((gy - row) * SIZE) * SIZE + Math.floor((gx - col) * SIZE)] : NaN;
}

/**
 * Höhe für die Wetterberechnung. Das Geländemodell enthält auch den Meeresboden; dort und ohne Kachel gilt die Höhe,
 * mit der das Wettermodell rechnet.
 */
export function surfaceHeight(terrain, modelElevation) {
  if (Number.isNaN(terrain)) return modelElevation;
  return terrain < 0 && !(modelElevation < 0) ? 0 : terrain;
}
