/**
 * BEST WEATHER — holt die Rasterdateien der Regenvorhersage und lässt den Worker rechnen
 */

import { spendRequest } from '../../core/apiBudget.js';
import { readRainBuffers } from './rainBuffers.js';
import { findMotion } from './rainMotion.js';

/** @type {Worker | null} */
let worker = null;
let lastId = 0;
/** @type {Map<number, { resolve: (result: any) => void, reject: (err: Error) => void }>} */
const waiting = new Map();

/** @param {object} task siehe rain.worker.js @param {ArrayBuffer[]} [transfer] */
function runInWorker(task, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL('../../rain.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, result, error } }) => {
      const open = waiting.get(id);
      waiting.delete(id);
      if (error) open?.reject(new Error(error));
      else open?.resolve(result);
    };
    worker.onerror = () => {
      for (const { reject } of waiting.values()) reject(new Error('Regenvorhersage nicht lesbar'));
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    waiting.set(++lastId, { resolve, reject });
    worker.postMessage({ id: lastId, ...task }, transfer);
  });
}

/**
 * Liest die Dateien im Worker, ohne Worker direkt.
 * @param {ArrayBuffer[]} buffers
 * @param {Parameters<typeof readRainBuffers>[1]} [target]
 * @returns {Promise<import('./rainFile.js').RainFile>}
 */
export async function readRain(buffers, target) {
  return typeof Worker === 'undefined' ? readRainBuffers(buffers, target) : runInWorker({ buffers, target }, buffers);
}

/**
 * Sucht die Zugbahn im Worker, ohne Worker direkt.
 * @param {import('./rainGrid.js').RainWindow} from
 * @param {import('./rainGrid.js').RainWindow} to
 * @param {number} cellKm
 * @returns {Promise<import('./rainMotion.js').RainMotion | null>}
 */
export async function searchMotion(from, to, cellKm) {
  return typeof Worker === 'undefined' ? findMotion(from, to, cellKm) : runInWorker({ motion: { from, to, cellKm } });
}

/**
 * Lädt eine Datei, sofern die eigene Abrufgrenze es erlaubt.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<Response>}
 */
export async function fetchMapFile(url, timeoutMs) {
  if (!spendRequest(url, { optional: true }).ok) throw new Error('eigene Abrufgrenze erreicht');
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}
