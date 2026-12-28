/**
 * BEST WEATHER — wählt den Leser für eine Rasterdatei; läuft im Worker und in den Tests
 */

import { readRainFile } from './rainFile.js';
import { readRainImage } from './rainImage.js';
import { readRainPattern } from './rainPattern.js';

/**
 * Ohne `target` eine NetCDF-Datei von GeoSphere Austria, sonst GeoTIFF des DWD: eine Menge oder Mittel und Wahrscheinlichkeit.
 * @param {ArrayBuffer[]} buffers
 * @param {Parameters<typeof readRainImage>[1]} [target]
 */
export function readRainBuffers([first, second], target) {
  if (!target) return readRainFile(first);
  return second ? readRainPattern(first, second, target) : readRainImage(first, target);
}
