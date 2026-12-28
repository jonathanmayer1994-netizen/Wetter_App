/**
 * BEST WEATHER — liest die Rasterdateien der Regenvorhersage außerhalb des Hauptthreads
 * (Berechnung: features/map/rainFile.js, features/map/rainImage.js und features/map/rainPattern.js)
 */

import { readRainBuffers } from './features/map/rainBuffers.js';

self.onmessage = ({ data: { id, buffers, target } }) => {
  try {
    const rain = readRainBuffers(buffers, target);
    self.postMessage({ id, rain }, { transfer: [rain.rates.buffer] });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
