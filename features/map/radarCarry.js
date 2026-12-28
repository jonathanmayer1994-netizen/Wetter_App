/**
 * BEST WEATHER — Radar über seine letzte Vorhersage hinaus
 *
 * Die Radar-Vorhersage des DWD endet nach zwei Stunden. Ihr letztes Bild zieht danach auf seiner Bahn weiter und gibt sein Gewicht
 * nach und nach an die Raster des Wettermodells ab. So springt das Bild nicht von einer Quelle zur anderen.
 *
 * Geprüft am 28.12.2026 an sieben Startzeiten mit gemessenem Radar zwischen 48 und 54° Nord: Gegenüber dem Modell allein sank der
 * Fehler nach 15 Minuten um rund 18 %, nach einer Stunde um rund 7 %; nach zwei Stunden war er etwa gleich, die nassen Gebiete
 * lagen aber weiter besser. Es war eine einzige Wetterlage; der Verlauf des Gewichts ist deshalb rund gewählt.
 */

import { DwdRadarStore } from './dwdRadarStore.js';
import { lonToNormX, latToNormY } from './mapMercator.js';
import { NO_RAIN_VALUE, RAIN_UNIT } from './rainFile.js';
import { rainAtCell } from './rainGrid.js';
import { findMotion, motionAtCell } from './rainMotion.js';

const HOUR = 60 * 60 * 1000;
/** So lange nach dem letzten Radarbild zählt es noch mit; das Gewicht ist nach einer Stunde etwa die Hälfte. */
const CARRY_HOURS = 3;
const FADE_POWER = 1.7;
/** Deckt die Reichweite aller 17 Radare ab, Zellen von rund 1,1 km */
const RASTER = Object.freeze({ lat0: 46.4, lon0: 4.3, latStep: 0.01, lonStep: 0.015, rows: 920, cols: 800 });
const CELL_KM = 1.1;

/** Darunter bliebe nur ein unsichtbarer Rest, der Trockenes als „unter 0,1 mm“ erscheinen ließe. */
const MIN_SHARE = 0.05;

/** Gewicht des mitgezogenen Radarbilds: 1 direkt am letzten Bild, nach gut zweieinhalb Stunden 0. */
export function carryShare(hours) {
  const share = hours >= 0 && hours < CARRY_HOURS ? (1 - hours / CARRY_HOURS) ** FADE_POWER : 0;
  return share < MIN_SHARE ? 0 : share;
}

/** @typedef {{ window: import('./rainGrid.js').RainWindow, motion: import('./rainMotion.js').RainMotion | null }} CarryBase letztes Bild und seine Zugbahn */
/** @typedef {{ base: CarryBase, hours: number, share: number }} RadarCarry `hours` seit dem letzten Bild */

/** @type {{ key: string, base: CarryBase } | null} */
let known = null;

const axis = (start, step, count, toNorm) => Float64Array.from({ length: count }, (_, i) => toNorm(start + i * step));

/** Radarbild auf ein Gitter in Grad umgerechnet, wie es Zugbahn und Raster brauchen. */
function windowOf(path) {
  const { lat0, lon0, latStep, lonStep, rows, cols } = RASTER;
  const normX = axis(lon0, lonStep, cols, lonToNormX);
  const normY = axis(lat0, latStep, rows, latToNormY);
  const view = DwdRadarStore.prepareView(path, normX[0], normX[cols - 1], normY[rows - 1], normY[0]);
  const values = new Uint16Array(rows * cols);
  for (let r = 0, i = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++, i++) {
      const rate = DwdRadarStore.rateInView(view, normX[c], normY[r]);
      values[i] = rate === rate ? Math.min(NO_RAIN_VALUE - 1, Math.round(rate / RAIN_UNIT)) : NO_RAIN_VALUE;
    }
  }
  return { row0: 0, col0: 0, rows, cols, values };
}

/** Das letzte Radarbild für eine Zeit danach oder null, solange es fehlt oder nicht mehr zählt. @returns {RadarCarry | null} */
export function radarCarryAt(ms) {
  const ends = DwdRadarStore.forecastEnd();
  const hours = ends ? (ms - ends.last.timeMs) / HOUR : -1;
  const share = carryShare(hours);
  if (share === 0) return null;
  const key = `${ends.before.path}|${ends.last.path}`;
  if (known?.key !== key) {
    // Beide anfordern, damit das zweite nicht erst nach dem ersten entpackt wird
    const isReady = [ends.last, ends.before].map(({ path }) => DwdRadarStore.request(path)).every(Boolean);
    if (!isReady) return null;
    const window = windowOf(ends.last.path);
    known = { key, base: { window, motion: findMotion(windowOf(ends.before.path), window, CELL_KM) } };
  }
  return { base: known.base, hours, share };
}

/** Zählt dieses Radarbild zur Zeit `ms` als mitgezogenes Bild? */
export function isCarryFrame(path, ms) {
  const ends = DwdRadarStore.forecastEnd();
  return Boolean(ends) && [ends.last.path, ends.before.path].includes(path) && carryShare((ms - ends.last.timeMs) / HOUR) > 0;
}

function placeCarry({ window, motion }, lats, lons) {
  const rows = Float64Array.from(lats, (lat) => (lat - RASTER.lat0) / RASTER.latStep);
  const cols = Float64Array.from(lons, (lon) => (lon - RASTER.lon0) / RASTER.lonStep);
  const [dRow, dCol] = [new Float32Array(rows.length * cols.length), new Float32Array(rows.length * cols.length)];
  for (let r = 0, i = 0; motion && r < rows.length; r++) {
    for (let c = 0; c < cols.length; c++, i++) {
      dRow[i] = motionAtCell(motion, motion.dRow, rows[r], cols[c]);
      dCol[i] = motionAtCell(motion, motion.dCol, rows[r], cols[c]);
    }
  }
  return { window, rows, cols, dRow, dCol };
}

/**
 * Rate des mitgezogenen Bilds je Rechenpunkt, NaN ohne Radar.
 * @param {RadarCarry} carry
 * @param {ArrayLike<number>} lats
 * @param {ArrayLike<number>} lons
 * @param {Map<any, any>} cache siehe `rainSampler`
 * @returns {(r: number, c: number) => number}
 */
export function carrySampler({ base, hours }, lats, lons, cache) {
  if (cache.get('carry')?.window !== base.window) cache.set('carry', placeCarry(base, lats, lons));
  const { window, rows, cols, dRow, dCol } = cache.get('carry');
  return (r, c) => {
    const i = r * cols.length + c;
    return rainAtCell(window, rows[r] - hours * dRow[i], cols[c] - hours * dCol[i]);
  };
}
