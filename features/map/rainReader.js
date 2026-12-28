/**
 * BEST WEATHER — holt die Rasterdateien der Regenvorhersage und lässt sie im Worker lesen
 */

import { spendRequest } from '../../core/apiBudget.js';
import { readRainBuffers } from './rainBuffers.js';


/** @type {Worker | null} */
let worker = null;
let lastId = 0;
/** @type {Map<number, { resolve: (rain: import('./rainFile.js').RainFile) => void, reject: (err: Error) => void }>} */
const waiting = new Map();

function readInWorker(buffers, target) {
  if (!worker) {
    worker = new Worker(new URL('../../rain.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, rain, error } }) => {
      const task = waiting.get(id);
      waiting.delete(id);
      if (error) task?.reject(new Error(error));
      else task?.resolve(rain);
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
    worker.postMessage({ id: lastId, buffers, target }, buffers);
  });
}

/**
 * Liest die Dateien im Worker, ohne Worker direkt.
 * @param {ArrayBuffer[]} buffers
 * @param {Parameters<typeof readRainBuffers>[1]} [target]
 * @returns {Promise<import('./rainFile.js').RainFile>}
 */
export async function readRain(buffers, target) {
  return typeof Worker === 'undefined' ? readRainBuffers(buffers, target) : readInWorker(buffers, target);
}

/**
 * Lädt eine Datei, sofern die eigene Abrufgrenze es erlaubt.
 * @returns {Promise<Response>}
 */
export async function fetchRain(url, timeoutMs) {
  if (!spendRequest(url, { optional: true }).ok) throw new Error('eigene Abrufgrenze erreicht');
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}
