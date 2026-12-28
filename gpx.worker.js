/**
 * BEST WEATHER — liest GPX-Dateien außerhalb des Hauptthreads (Berechnung: engines/gpx.js)
 */

import { parseGpx } from './engines/gpx.js';

self.onmessage = ({ data: { id, xml, fallbackName } }) => {
  try {
    self.postMessage({ id, track: parseGpx(xml, { fallbackName }) });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
