/**
 * BEST WEATHER — Ausschnitt des Radarbilds für die Karte
 *
 * Die Bilder des ganzen Verbunds wiegen bei verbreitetem Regen 11 MB, die 400 km rund um die Karte gut 3 MB. Die Mitte rastet
 * auf 50 km ein: So zieht nicht jeder Ort seinen eigenen Ausschnitt, und der Dienst erfährt nur die Gegend.
 */

import { RADAR_COLS, RADAR_GRID, RADAR_ROWS, getRadarCoverageMask, latLonToRadarGrid } from '../../core/dwdRadar.js';

/** @typedef {import('../../core/dwdRadar.js').RadarBox} RadarBox */
/** @typedef {import('./pointGrid.js').Bounds} Bounds */

/** Alles in Bildpunkten, also rund 1 km */
const SNAP = 50;
const MIN_HALF = 200;
/** So weit reicht der Ausschnitt mindestens über die Karte hinaus; von dort zieht der nächste Regen herein. */
const MARGIN = 40;
const PROBE_STEP = 5;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Sichtbarer Teil des Radargitters oder null, wenn die Karte ganz daneben liegt. @param {Bounds} bounds @returns {RadarBox | null} */
function seenPart({ south, north, west, east }) {
  // Weit außerhalb des Gitters gilt die Umrechnung nicht mehr
  const [lon0, lon1] = [west, east].map((lon) => clamp(lon, -10, 30));
  const lats = [south, north].map((lat) => clamp(lat, 40, 62));
  // Breitenkreise sind im Gitter gebogen und liegen am Mittelmeridian am tiefsten
  const lons = [lon0, clamp(RADAR_GRID.LON_0, lon0, lon1), lon1];
  const points = lats.flatMap((lat) => lons.map((lon) => latLonToRadarGrid(lat, lon)));
  const [rows, cols] = [points.map((p) => p.row), points.map((p) => p.col)];
  const part = {
    top: Math.max(0, Math.floor(Math.min(...rows))), left: Math.max(0, Math.floor(Math.min(...cols))),
    bottom: Math.min(RADAR_ROWS - 1, Math.ceil(Math.max(...rows))), right: Math.min(RADAR_COLS - 1, Math.ceil(Math.max(...cols)))
  };
  return part.top <= part.bottom && part.left <= part.right ? part : null;
}

function isMeasured({ top, left, bottom, right }) {
  const mask = getRadarCoverageMask();
  for (let row = top; row <= bottom; row += PROBE_STEP) {
    for (let col = left; col <= right; col += PROBE_STEP) if (mask[row * RADAR_COLS + col]) return true;
  }
  return false;
}

function widen(from, to, size) {
  const middle = Math.round((from + to) / 2 / SNAP) * SNAP;
  const reach = Math.max(middle - from, to - middle) + MARGIN;
  const half = Math.max(MIN_HALF, Math.ceil(reach / SNAP) * SNAP);
  return [Math.max(0, middle - half), Math.min(size - 1, middle + half)];
}

/**
 * Ausschnitt für die sichtbare Karte: mindestens 400 × 400 km, am Rand des Gitters weniger; null, wo kein Radar misst.
 * @param {Bounds} bounds
 * @returns {RadarBox | null}
 */
export function radarBoxFor(bounds) {
  const seen = seenPart(bounds);
  if (!seen || !isMeasured(seen)) return null;
  const [top, bottom] = widen(seen.top, seen.bottom, RADAR_ROWS);
  const [left, right] = widen(seen.left, seen.right, RADAR_COLS);
  return { top, left, bottom, right };
}

/** Liegt alles, was die Karte vom Radargitter zeigt, in diesem Ausschnitt? @param {RadarBox} box @param {Bounds} bounds */
export function holdsView(box, bounds) {
  const seen = seenPart(bounds);
  return !seen || (seen.top >= box.top && seen.left >= box.left && seen.bottom <= box.bottom && seen.right <= box.right);
}

/** @param {RadarBox} box @param {number} lat @param {number} lon */
export function isInBox({ top, left, bottom, right }, lat, lon) {
  const { col, row } = latLonToRadarGrid(lat, lon);
  return row >= top && row <= bottom && col >= left && col <= right;
}
