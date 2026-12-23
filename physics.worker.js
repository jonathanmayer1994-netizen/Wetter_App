/**
 * BEST WEATHER — Dedicated Alpine Physics & Microclimate Web Worker
 * Offloads vertical altitude profile interpolation from the main UI thread.
 */

import { computeAltitudeProfileFull } from './core/physics/altitudeProfile.js';

self.onmessage = function (e) {
  const { id, action, payload } = e.data;

  try {
    let result = null;
    if (action === 'computeAltitudeProfileFull') {
      result = computeAltitudeProfileFull(payload);
    } else {
      throw new Error(`Unsupported physics worker action: ${String(action)}`);
    }

    self.postMessage({ id, status: 'success', data: result });
  } catch (err) {
    self.postMessage({ id, status: 'error', error: err.message });
  }
};
