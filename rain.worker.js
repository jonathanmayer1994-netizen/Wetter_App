/**
 * BEST WEATHER — liest die Rasterdateien der Regenvorhersage außerhalb des Hauptthreads (Berechnung: features/map/rainFile.js)
 */

import { readRainFile } from './features/map/rainFile.js';

self.onmessage = ({ data: { id, buffer } }) => {
  try {
    const rain = readRainFile(buffer);
    self.postMessage({ id, rain }, { transfer: [rain.rates.buffer] });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
