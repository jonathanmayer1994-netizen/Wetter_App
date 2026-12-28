/**
 * BEST WEATHER — Radarbilder der Karte
 *
 * Hält die gepackten Bilder des aktuellen DWD-Laufs und entpackt sie erst, wenn sie gebraucht werden. Wo kein Radar
 * misst, ist die Rate NaN; dort zeigt die Karte das Wettermodell.
 */

import {
  RADAR_COLS, RADAR_GRID, RADAR_RATE_LUT, RADAR_ROWS, decodeRadarFrame, getRadarCoverageMask, isInRadarCoverage, latLonToRadarGrid, radarRho
} from '../../core/dwdRadar.js';
import { normXToLon, normYToLat } from './mapMercator.js';

/** Ein entpacktes Bild braucht 1,3 MB, eine ganze Zeitleiste hat 25. */
const MAX_DECODED = 32;
const VIEW_STEPS = 1024;
const HOUR = 60 * 60 * 1000;

/** @type {Map<string, string>} Kennung → gepacktes Bild */
let packed = new Map();
/** @type {{ last: { path: string, timeMs: number }, before: { path: string, timeMs: number } } | null} */
let end = null;
/** @type {Map<string, Uint8Array>} Kennung → entpacktes Bild, zuletzt benutzte am Ende */
const decoded = new Map();
let queue = [];
let timer = null;
let onReady = null;

function decodeNext() {
  timer = null;
  const path = queue.shift();
  if (packed.has(path) && !decoded.has(path)) {
    try {
      decoded.set(path, decodeRadarFrame(packed.get(path)));
      if (decoded.size > MAX_DECODED) decoded.delete(decoded.keys().next().value);
      onReady?.(path);
    } catch (err) {
      packed.delete(path);
      console.warn('DWD-Radarbild nicht lesbar:', err?.message || err);
    }
  }
  if (queue.length) timer = setTimeout(decodeNext, 16);
}

/** Rate zwischen vier Rasterpunkten; NaN, sobald einer davon außerhalb der Radarabdeckung liegt. */
function rateOnGrid(grid, col, row) {
  const c = Math.floor(col);
  const r = Math.floor(row);
  if (c < 0 || r < 0 || c >= RADAR_COLS - 1 || r >= RADAR_ROWS - 1) return NaN;
  const i = r * RADAR_COLS + c;
  const mask = getRadarCoverageMask();
  if (!(mask[i] && mask[i + 1] && mask[i + RADAR_COLS] && mask[i + RADAR_COLS + 1])) return NaN;
  const topLeft = grid[i];
  const topRight = grid[i + 1];
  const lowLeft = grid[i + RADAR_COLS];
  const lowRight = grid[i + RADAR_COLS + 1];
  if (!(topLeft | topRight | lowLeft | lowRight)) return 0;
  const x = col - c;
  const y = row - r;
  const top = RADAR_RATE_LUT[topLeft] * (1 - x) + RADAR_RATE_LUT[topRight] * x;
  const low = RADAR_RATE_LUT[lowLeft] * (1 - x) + RADAR_RATE_LUT[lowRight] * x;
  return top * (1 - y) + low * y;
}

export const DwdRadarStore = {
  /** @param {(path: string) => void} callback meldet jedes entpackte Bild */
  setOnReady(callback) {
    onReady = callback;
  },

  /** Ersetzt die Bilder; schon entpackte bleiben, solange sie noch dazugehören. */
  setFrames(frames) {
    packed = new Map(frames.map((frame) => [frame.path, frame.data]));
    for (const path of [...decoded.keys()]) if (!packed.has(path)) decoded.delete(path);
    queue = queue.filter((path) => packed.has(path));
    const last = frames.filter((frame) => frame.isNowcast).at(-1);
    const before = last && frames.find((frame) => frame.timeMs === last.timeMs - HOUR);
    end = before ? { last, before } : null;
  },

  /** Letztes Bild der Radar-Vorhersage und das eine Stunde davor oder null. */
  forecastEnd: () => (end && packed.has(end.last.path) && packed.has(end.before.path) ? end : null),

  /** true, wenn das Bild bereit ist; sonst wird es entpackt, eines nach dem anderen, damit die Karte flüssig bleibt. */
  request(path) {
    if (!packed.has(path)) return false;
    const ready = decoded.get(path);
    if (ready) {
      decoded.delete(path);
      decoded.set(path, ready);
      return true;
    }
    if (!queue.includes(path)) queue.push(path);
    timer ??= setTimeout(decodeNext, 0);
    return false;
  },

  /** Regenrate in mm/h oder NaN ohne Radar */
  rateAt(lat, lon, path) {
    if (!isInRadarCoverage(lat, lon) || !this.request(path)) return NaN;
    const { col, row } = latLonToRadarGrid(lat, lon);
    return rateOnGrid(decoded.get(path), col, row);
  },

  /**
   * Bereitet einen Kartenausschnitt vor: Der Abstand zum Pol hängt nur von der Breite ab und der Winkel nur von der
   * Länge, deshalb ersetzen kleine Tabellen beim Zeichnen die Winkelfunktionen.
   */
  prepareView(path, nxMin, nxMax, nyMin, nyMax) {
    const grid = decoded.get(path);
    if (!grid) return null;
    const width = Math.max(1e-9, nxMax - nxMin);
    const height = Math.max(1e-9, nyMax - nyMin);
    const sin = new Float64Array(VIEW_STEPS + 1);
    const cos = new Float64Array(VIEW_STEPS + 1);
    const rho = new Float64Array(VIEW_STEPS + 1);
    for (let i = 0; i <= VIEW_STEPS; i++) {
      const angle = ((normXToLon(nxMin + (width * i) / VIEW_STEPS) - RADAR_GRID.LON_0) * Math.PI) / 180;
      sin[i] = Math.sin(angle);
      cos[i] = Math.cos(angle);
      rho[i] = radarRho(normYToLat(nyMin + (height * i) / VIEW_STEPS));
    }
    return { grid, nxMin, nyMin, stepsX: VIEW_STEPS / width, stepsY: VIEW_STEPS / height, sin, cos, rho };
  },

  /** Wie `rateAt`, aber schnell genug für jedes Bildkästchen eines vorbereiteten Ausschnitts. */
  rateInView(view, nx, ny) {
    const x = Math.max(0, Math.min(VIEW_STEPS - 1e-6, (nx - view.nxMin) * view.stepsX));
    const y = Math.max(0, Math.min(VIEW_STEPS - 1e-6, (ny - view.nyMin) * view.stepsY));
    const xi = x | 0;
    const yi = y | 0;
    const rho = view.rho[yi] + (view.rho[yi + 1] - view.rho[yi]) * (y - yi);
    const sin = view.sin[xi] + (view.sin[xi + 1] - view.sin[xi]) * (x - xi);
    const cos = view.cos[xi] + (view.cos[xi + 1] - view.cos[xi]) * (x - xi);
    return rateOnGrid(view.grid, rho * sin + RADAR_GRID.X_0, rho * cos - RADAR_GRID.Y_0);
  }
};
