/**
 * BEST WEATHER — Regenvorhersage der Karte aus allen Rastern
 *
 * In Deutschland und seinen Nachbarn zeichnen die Läufe aus rainPackSource.js: erst ICON-D2-RUC, dann ICON-D2. Fehlen sie,
 * und überall sonst, gelten die stündlichen Raster aus rainSources.js; das feinste, das eine Angabe hat, zählt.
 *
 * Eine Menge gilt für die Mitte ihres Zeitraums: Die Summe von 14 bis 15 Uhr zeigt den Regen von 14:30 Uhr. Dazwischen zieht er auf
 * seiner Bahn weiter (rainMotion.js). Kurz nach dem Ende der Radar-Vorhersage zählt ihr letztes Bild noch mit (radarCarry.js),
 * der Übergang bleibt scharf (rainBlend.js). Den Wert einer Stelle rechnet rainSampler.js.
 */

import { radarCarryAt } from './radarCarry.js';
import { blendWindows, carryNodes, handoverShare } from './rainBlend.js';
import { RainRaster, centerOf, rasterWindow, stepOf } from './rainGrid.js';
import { findMotion } from './rainMotion.js';
import { PACK_D2, PACK_RUC, PACK_STEP_MS, RainPacks } from './rainPackSource.js';
import { searchMotion } from './rainReader.js';
import { GEOSPHERE, ICON_D2, ICON_EU } from './rainSources.js';

const HOUR = 60 * 60 * 1000;
/** So weit reicht das Ensemble auch kurz vor dem nächsten Lauf; die Stunden danach kommen aus ICON-EU. */
const D2_REACH_MS = 42 * HOUR;

/** @type {null | (() => void)} */
let notify = null;

/** Kommt so lange nichts, hängt der Dienst: Dann ist das grobe Punktgitter besser als eine leere Karte. */
const MAX_WAIT_MS = 6 * 1000;
const MAX_BLENDS = 12;

/** Liegt der Ausschnitt ganz im Inneren eines Rasters? @param {import('./rainSources.js').RainSource} source */
const isInside = ({ shareAt }, { south, north, west, east }) => (
  [[south, west], [south, east], [north, west], [north, east]].every(([lat, lon]) => shareAt(lat, lon) === 1)
);

/** Hat der Ausschnitt überall Regen aus einem Raster? Dann braucht er kein dichtes Punktgitter. */
export const hasRainRaster = (bounds) => isInside(ICON_EU, bounds);

// --- Welches Raster welche Zeit zeichnet -----------------------------------------------------------------------------

/** Lauf eines feinen Modells, solange er sich laden lässt */
const workingRun = (id, raster) => (raster.failedAt ? null : RainPacks.runOf(id));
const isInRun = (run, startMs) => Boolean(run) && startMs >= run.runMs && startMs < run.endMs;

const ruc = new RainRaster(PACK_RUC, (bounds, startMs) => isInRun(RainPacks.runOf('ruc'), startMs));
const d2 = new RainRaster(PACK_D2, (bounds, startMs) => {
  const quick = workingRun('ruc', ruc);
  // Was vor dem Beginn von ICON-D2-RUC lag, zeigt das Radar
  return isInRun(RainPacks.runOf('d2'), startMs) && !(quick && handoverShare(startMs + PACK_STEP_MS, quick.endMs) === 1);
});

/**
 * Übernehmen die feinen Läufe diese Stunde? ICON-D2 deckt die ganze Leiste ab: Seine Läufe erscheinen erst mehr als eine Stunde
 * nach ihrem Beginn, so weit reicht der Rückblick, und an ihrem Ende hört auch die Leiste auf.
 */
const isPacked = (startMs) => Boolean(workingRun('d2', d2)) || isInRun(workingRun('ruc', ruc), startMs);
/** Vor der Antwort des Dienstes wird nichts Gröberes geladen, das gleich darauf niemand braucht. */
const needsHourly = (bounds, startMs) => RainPacks.isKnown() && !(isPacked(startMs) && isInside(ICON_D2, bounds));

/** Anteil eines Rasters in der Mitte des Ausschnitts. @param {import('./rainSources.js').RainSource} source */
const shareInCenter = (source, { south, north, west, east }) => source.shareAt((south + north) / 2, (west + east) / 2);
/** Neben den feinen Läufen lohnt das 1-km-Modell nur, wenn die Karte auf Ungarn oder die Slowakei blickt. */
const isBesideD2 = (bounds) => shareInCenter(ICON_D2, bounds) < 1;

const fine = new RainRaster(GEOSPHERE, (bounds, startMs) => needsHourly(bounds, startMs) && (!isPacked(startMs) || isBesideD2(bounds)));
const middle = new RainRaster(ICON_D2, (bounds, startMs) => RainPacks.isKnown() && !isPacked(startMs));
const coarse = new RainRaster(ICON_EU, (bounds, startMs) => needsHourly(bounds, startMs)
  && (!isInside(ICON_D2, bounds) || startMs >= Date.now() + D2_REACH_MS || middle.failedAt > 0));
/** Stündliche Raster von grob nach fein, danach die feinen Läufe */
const RASTERS = [coarse, middle, fine, d2, ruc];

// --- Zeitpunkt zusammensetzen ----------------------------------------------------------------------------------------

/** @typedef {import('./rainGrid.js').RainWindow} RainWindow */
/** @typedef {import('./rainPattern.js').PatternNodes} PatternNodes */
/**
 * @typedef {object} RainLayer
 * @property {import('./rainSources.js').RainSource} source
 * @property {RainWindow} now Zeitschritt, dessen Mitte zuletzt vorbei war
 * @property {RainWindow | null} next der Zeitschritt danach
 * @property {number} part Weg von der Mitte des einen zur Mitte des anderen, 0 bis 1
 * @property {number} startMs Beginn von `now`
 */
/**
 * @typedef {object} RainMoment Vorhersage eines Zeitpunkts
 * @property {RainLayer[]} layers von grob nach fein
 * @property {{ raster: import('./rainFile.js').Raster, field: import('./rainMotion.js').RainMotion, hours: number } | null} motion
 *   Weg des Regens in `hours` Stunden
 * @property {import('./radarCarry.js').RadarCarry | null} [carry] letztes Radarbild, solange es noch zählt
 * @property {{ now: PatternNodes | null, next: PatternNodes | null, part: number } | null} [seam] hält die Mischung mit dem Radarbild scharf
 */

/**
 * Die beiden Zeitschritte, zwischen deren Mitten `ms` liegt. Fehlt einer, gilt der andere nur für seinen eigenen Zeitraum.
 * @param {import('./rainSources.js').RainSource} source
 * @param {(startMs: number) => RainWindow | null} windowAt
 * @returns {RainLayer | null}
 */
export function layerAt(source, windowAt, ms) {
  const stepMs = stepOf(source);
  const steps = (ms - centerOf(source)) / stepMs;
  const startMs = Math.floor(steps) * stepMs;
  const part = steps - Math.floor(steps);
  const now = windowAt(startMs);
  const next = part > 0 ? windowAt(startMs + stepMs) : null;
  // Hier beginnt der Zeitraum des zweiten Bilds
  const border = 1 - centerOf(source) / stepMs;
  if (now && (next || part <= border)) return { source, now, next, part: next ? part : 0, startMs };
  return next && part >= border ? { source, now: next, next: null, part: 0, startMs: startMs + stepMs } : null;
}

/** @type {Map<string, { a: RainWindow, b: RainWindow, window: RainWindow }>} */
const blends = new Map();

/** Bild eines Zeitschritts; am Ende von ICON-D2-RUC geht es scharf in ICON-D2 über. @returns {RainWindow | null} */
function packWindowAt(startMs, bounds) {
  const run = RainPacks.runOf('ruc');
  const share = isInRun(run, startMs) ? handoverShare(startMs + centerOf(PACK_D2), run.endMs) : 0;
  const a = share > 0 ? ruc.windowAt(startMs, bounds) : null;
  const b = share < 1 || !a ? d2.windowAt(startMs, bounds) : null;
  if (!a || !b) return a || b;
  const known = blends.get(String(startMs));
  if (known?.a === a && known.b === b) return known.window;
  const window = blendWindows(a, b, share);
  blends.delete(String(startMs));
  if (blends.size >= MAX_BLENDS) blends.delete(blends.keys().next().value);
  blends.set(String(startMs), { a, b, window });
  return window;
}

/** @type {WeakMap<RainWindow, { base: object, startMs: number, nodes: PatternNodes }>} */
const knownNodes = new WeakMap();

/** Stützstellen für die Mitte eines Zeitschritts oder null, wenn dort nur eine der beiden Quellen zählt. */
function nodesFor(window, startMs, source) {
  const carry = window && radarCarryAt(startMs + centerOf(source));
  if (!carry) return null;
  let known = knownNodes.get(window);
  if (known?.base !== carry.base || known.startMs !== startMs) {
    known = { base: carry.base, startMs, nodes: carryNodes(window, source.raster, carry) };
    knownNodes.set(window, known);
  }
  return known.nodes;
}

function seamOf({ source, now, next, part, startMs }) {
  return { now: nodesFor(now, startMs, source), next: nodesFor(next, startMs + stepOf(source), source), part };
}

/** @typedef {{ to: RainWindow, field: import('./rainMotion.js').RainMotion | null }} KnownMotion */
/** @type {WeakMap<RainWindow, KnownMotion>} */
const knownMotion = new WeakMap();
/**
 * Ab dieser Fenstergröße dauert die Suche auf dem Handy länger als ein Bild. Dann sucht der Worker in doppelt so großen Zellen; bis er
 * fertig ist, gilt die Zugbahn davor. Gemessen an 5-Minuten-Werten von ICON-D2-RUC (28. und 29.12.2026) liegt das Bild so um 4 bis 9 %
 * weiter daneben als mit der genauen Suche und um 25 bis 30 % näher als ohne Zugbahn.
 */
const WIDE_CELLS = 120000;
/** @type {{ field: import('./rainMotion.js').RainMotion, hours: number } | null} */
let lastWide = null;

function wideMotion(from, to, cellKm, hours) {
  if (knownMotion.get(from)?.to !== to) {
    const known = { to, field: null };
    knownMotion.set(from, known);
    searchMotion(from, to, cellKm / 2).then((field) => {
      known.field = field;
      notify?.();
    }, (err) => console.warn('[Karte] Zugbahn nicht berechnet:', err?.message || err));
  }
  const { field } = knownMotion.get(from);
  if (field) lastWide = { field, hours };
  return lastWide;
}

/** Zugbahn zwischen den beiden Zeitschritten. @param {RainLayer[]} layers @returns {RainMoment['motion']} */
function motionOf(layers, bounds) {
  const moving = layers.filter(({ next }) => next);
  const isHere = ({ source }) => shareInCenter(source, bounds) > 0;
  // Das 1-km-Modell zeigt einen einzelnen Lauf je Stunde; für die Zugbahn sind die feinen Läufe und das ruhigere Ensemble besser
  const best = [PACK_D2, ICON_D2].map((source) => moving.find((layer) => layer.source === source && isHere(layer))).find(Boolean) || moving[0];
  if (!best) return null;
  const { source: { raster, cellKm }, now, next } = best;
  const hours = stepOf(best.source) / HOUR;
  if (best.source === PACK_D2 && now.values.length > WIDE_CELLS) {
    const wide = wideMotion(now, next, cellKm, hours);
    return wide && { raster, ...wide };
  }
  let known = knownMotion.get(now);
  if (known?.to !== next) {
    known = { to: next, field: findMotion(now, next, cellKm) };
    knownMotion.set(now, known);
  }
  return known.field && { raster, field: known.field, hours };
}

/**
 * @param {RainLayer[]} layers von grob nach fein
 * @param {import('./pointGrid.js').Bounds} bounds
 * @param {import('./radarCarry.js').RadarCarry | null} [carry] letztes Radarbild, solange es noch zählt
 * @returns {RainMoment | null}
 */
export function buildRainMoment(layers, bounds, carry = null) {
  if (!layers.length && !carry) return null;
  const packed = carry ? layers.find(({ source }) => source === PACK_D2) : null;
  return { layers, motion: motionOf(layers, bounds), carry, seam: packed ? seamOf(packed) : null };
}

/** @returns {RainLayer[]} von grob nach fein */
function layersAt(ms, bounds) {
  const packed = layerAt(PACK_D2, (startMs) => packWindowAt(startMs, bounds), ms);
  const hourly = (packed ? [coarse, fine] : [coarse, middle, fine]).map((raster) => layerAt(raster.source, (startMs) => raster.windowAt(startMs, bounds), ms));
  return [...hourly, packed].filter(Boolean);
}

let waitTimer = null;

export const RainField = {
  /** Lädt, was für Ausschnitt und Zeit fehlt. */
  request(bounds, ms, delayMs) {
    const checking = RainPacks.check();
    for (const raster of RASTERS) raster.request(bounds, ms, delayMs);
    // Erst mit der Antwort steht fest, welche Raster gebraucht werden
    checking?.then(() => {
      for (const raster of RASTERS) if (raster.wanted) raster.request(raster.wanted.bounds, raster.wanted.ms, 0);
      notify?.();
    });
    clearTimeout(waitTimer);
    waitTimer = this.isPending(ms, bounds) ? setTimeout(() => notify?.(), MAX_WAIT_MS + 100) : null;
  },

  /** @param {() => void} onChange */
  setOnChange(onChange) {
    notify = onChange;
    for (const raster of RASTERS) {
      raster.onChange = () => {
        // Fällt ein Raster aus, übernehmen die gröberen
        if (RASTERS.some(({ failedAt }) => failedAt)) for (const other of RASTERS) if (other !== raster) other.load();
        onChange();
      };
    }
  },

  /**
   * Fehlt der Regen nur, weil ein Raster noch lädt? Dann zeichnet die Karte nichts, statt für einen Moment grobe Flächen aus dem
   * Punktgitter zu zeigen.
   */
  isPending(ms, bounds) {
    if (!coarse.wanted || !hasRainRaster(bounds) || layersAt(ms, bounds).length) return false;
    if (Date.now() - Math.max(...RASTERS.map(({ progressAt }) => progressAt)) > MAX_WAIT_MS) return false;
    const startMs = Math.floor(ms / PACK_STEP_MS) * PACK_STEP_MS;
    return !RainPacks.isKnown() || RASTERS.some((raster) => !raster.failedAt && raster.isNeeded(bounds, startMs));
  },

  /** Quellen für den Ausschnitt; schon vor dem Laden genannt, damit die Zeile darunter nicht wächst und die Leiste verschiebt. */
  sourcesFor(bounds) {
    const now = Date.now();
    return RASTERS.filter((raster) => rasterWindow(raster.source.raster, bounds) && (raster.source.edition || (RainPacks.isKnown() && raster.isNeeded(bounds, now))))
      .map(({ source }) => source.id);
  },

  /** Ende der feinen Vorhersage in der Mitte des Ausschnitts; dort endet auch die Leiste, statt zum Schluss grob zu werden. */
  reachMs(bounds) {
    const run = workingRun('d2', d2);
    return run && shareInCenter(ICON_D2, bounds) > 0 ? run.endMs : Infinity;
  },

  /** @returns {RainMoment | null} */
  momentAt: (ms, bounds) => buildRainMoment(layersAt(ms, bounds), bounds, radarCarryAt(ms))
};
