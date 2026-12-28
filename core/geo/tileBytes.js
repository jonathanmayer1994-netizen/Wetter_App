/**
 * BEST WEATHER — Kacheln für Grundkarte und Gelände
 *
 * Angesehene Kacheln liegen 30 Tage in der Gerätedatenbank: Sie sind sofort da, auch ohne Empfang.
 */

import { tileCache } from '../database.js';

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * @param {string} key bleibt gleich, auch wenn der Anbieter die Adresse ändert
 * @param {() => string | Promise<string>} getUrl
 * @returns {Promise<ArrayBuffer>}
 */
export async function loadTileBytes(key, getUrl) {
  const stored = await tileCache.get(key);
  if (stored) return stored.data;
  const res = await fetch(await getUrl());
  if (!res.ok) throw new Error(`Kachel ${key}: HTTP ${res.status}`);
  const data = await res.arrayBuffer();
  tileCache.set(key, data, { size: data.byteLength, keepMs: KEEP_MS });
  return data;
}
