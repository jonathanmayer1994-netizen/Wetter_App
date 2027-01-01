/**
 * BEST WEATHER — welche Modellzelle ein Ort bekommt
 *
 * Dieselbe Wahl wie bei Open-Meteo: die nächste Zelle, außer sie liegt viel höher oder tiefer als der Ort oder im Meer. Dann gewinnt in der Umgebung
 * die Zelle mit dem kleinsten Höhenunterschied, wobei ein Kilometer Entfernung so viel zählt wie 30 Meter Höhe.
 */

/** @typedef {import('./files.js').Cell} Cell */
/** @typedef {{ lat: number, lon: number, elevation: number }} Place */

const RAD = Math.PI / 180;
const EARTH_KM = 6371.229;
const KM_PER_DEGREE = 111;
const SEA = -999;
/** Bis zu diesem Höhenunterschied bleibt es bei der nächsten Zelle. Auch Schnee und Wettercode richten sich danach. */
export const SIMILAR_HEIGHT_M = 100;
const METERS_PER_KM = 30;
const WORST_SCORE = 1500;
const NEIGHBOURS = 10;
const MAX_KM = 50;

/** Gitter aus Dreiecken. Die übrigen haben Zeilen. */
const NATIVE = new Set(['d2', 'eu', 'global', 'eueps', 'globaleps']);

const toXyz = (lat, lon) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];

/** Zelle mit der kleinsten Punktzahl an Land, sonst null. */
function bestOf(options, elevation) {
  const scored = options.filter(({ cell }) => cell.height > SEA)
    .map(({ cell, km }) => ({ cell, score: Math.abs(cell.height - elevation) + km * METERS_PER_KM }));
  const best = scored.reduce((a, b) => (a && a.score <= b.score ? a : b), /** @type {any} */ (null));
  return best && best.score <= WORST_SCORE ? best : null;
}

function pickNative(cells, place) {
  const from = toXyz(place.lat, place.lon);
  const near = cells
    .map((cell) => ({ cell, km: Math.hypot(...toXyz(cell.lat, cell.lon).map((v, i) => v - from[i])) * EARTH_KM }))
    .sort((a, b) => a.km - b.km).slice(0, NEIGHBOURS);
  if (!near.length) return null;
  if (Math.abs(near[0].cell.height - place.elevation) <= SIMILAR_HEIGHT_M) return near[0].cell;
  return (bestOf(near, place.elevation) || near[0]).cell;
}

/** Drei mal drei Zellen um den Ort: aus den drei nächsten Zeilen je die drei nächsten */
function pickFromRows(cells, place, isIfs) {
  /** @type {Map<number, Cell[]>} */
  const rows = new Map();
  for (const cell of cells) rows.set(cell.lat, [...(rows.get(cell.lat) || []), cell]);
  const near = [...rows.keys()].sort((a, b) => Math.abs(a - place.lat) - Math.abs(b - place.lat)).slice(0, 3)
    .flatMap((lat) => (rows.get(lat) || []).sort((a, b) => Math.abs(a.lon - place.lon) - Math.abs(b.lon - place.lon)).slice(0, 3))
    .map((cell) => ({ cell, km: Math.hypot(cell.lat - place.lat, cell.lon - place.lon) * KM_PER_DEGREE }))
    .sort((a, b) => a.km - b.km);
  if (!near.length) return null;
  const difference = Math.abs(near[0].cell.height - place.elevation);
  if (difference <= SIMILAR_HEIGHT_M) return near[0].cell;
  const best = bestOf(near.filter(({ km }) => km < MAX_KM), place.elevation);
  // Außer bei IFS muss eine andere Zelle auch mit ihrer Entfernung besser sein als der reine Höhenunterschied der nächsten
  return best && (isIfs || best.score < difference) ? best.cell : near[0].cell;
}

/**
 * @param {string} grid
 * @param {Cell[]} cells
 * @param {Place} place
 * @returns {Cell | null}
 */
export const pickCell = (grid, cells, place) => (NATIVE.has(grid) ? pickNative(cells, place) : pickFromRows(cells, place, grid === 'ifs'));
