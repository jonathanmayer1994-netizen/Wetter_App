/**
 * BEST WEATHER — wählt den Leser für eine Rasterdatei; läuft im Worker und in den Tests
 */

import { readRainFile } from './rainFile.js';
import { readRainImage } from './rainImage.js';
import { readPackBlock } from './rainPack.js';
import { readRainPattern } from './rainPattern.js';

/**
 * Ohne `target` eine NetCDF-Datei von GeoSphere Austria, mit `tiles` Felder der aufbereiteten Regenkarte, sonst GeoTIFF des DWD: eine
 * Menge oder Mittel und Wahrscheinlichkeit.
 * @param {ArrayBuffer[]} buffers
 * @param {Parameters<typeof readRainImage>[1] | Parameters<typeof readPackBlock>[1]} [target]
 */
export function readRainBuffers(buffers, target) {
  const [first, second] = buffers;
  if (!target) return readRainFile(first);
  if ('tiles' in target) return readPackBlock(buffers, target);
  return second ? readRainPattern(first, second, target) : readRainImage(first, target);
}
