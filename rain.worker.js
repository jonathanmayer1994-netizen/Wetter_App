/**
 * BEST WEATHER — rechnet für die Regenvorhersage der Karte außerhalb des Hauptthreads: Dateien lesen und Zugbahnen suchen
 * (Berechnung: features/map/rainBuffers.js und features/map/rainMotion.js)
 */

import { readRainBuffers } from './features/map/rainBuffers.js';
import { findMotion } from './features/map/rainMotion.js';

self.onmessage = ({ data: { id, buffers, target, motion } }) => {
  try {
    if (motion) {
      self.postMessage({ id, result: findMotion(motion.from, motion.to, motion.cellKm) });
      return;
    }
    const rain = readRainBuffers(buffers, target);
    self.postMessage({ id, result: rain }, { transfer: [rain.rates.buffer] });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
