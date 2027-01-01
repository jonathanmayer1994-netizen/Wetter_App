/**
 * BEST WEATHER — Radarbild „RV“ des DWD (1 km, 5 Minuten, Messung und 2 Stunden Kurzvorhersage)
 * Quelle: Deutscher Wetterdienst (CC BY 4.0), ausgeliefert über Bright Sky.
 * Raster: https://brightsky.dev/docs/#/operations/getRadar
 */

import { inflateZlib } from './inflate.js';

export const RADAR_COLS = 1100;
export const RADAR_ROWS = 1200;
/** @typedef {{ top: number, left: number, bottom: number, right: number }} RadarBox Ausschnitt in Bildpunkten, Ränder eingeschlossen */
/** @type {Readonly<RadarBox>} */
export const FULL_RADAR_BOX = Object.freeze({ top: 0, left: 0, bottom: RADAR_ROWS - 1, right: RADAR_COLS - 1 });
export const RADAR_STEP_MS = 5 * 60 * 1000;
const RADAR_NOWCAST_MIN = 120;
export const RADAR_ATTRIBUTION = '© DWD (Radar via Bright Sky)';

const DEG = Math.PI / 180;
const A = 6378137;
const B = 6356752.3142451802;
const E = Math.sqrt(1 - (B * B) / (A * A));
const LON_0 = 10;
const X_0 = 543.196835217764;
const Y_0 = 3622.588861931;

function conformalT(latDeg) {
  const phi = latDeg * DEG;
  const es = E * Math.sin(phi);
  return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - es) / (1 + es), E / 2);
}
const SIN_60 = Math.sin(60 * DEG);
const RHO_SCALE = (A / 1000) * (Math.cos(60 * DEG) / Math.sqrt(1 - E * E * SIN_60 * SIN_60)) / conformalT(60);

/** Abstand vom Pol in Gitter-km; hängt nur von der Breite ab. */
export function radarRho(lat) {
  return RHO_SCALE * conformalT(lat);
}

/** Lage im Gitter mit Nachkommastellen; ganze Zahlen sind Bildpunktmitten. */
export function latLonToRadarGrid(lat, lon) {
  const rho = radarRho(lat);
  const theta = (lon - LON_0) * DEG;
  return { col: rho * Math.sin(theta) + X_0, row: rho * Math.cos(theta) - Y_0 };
}

export const RADAR_GRID = Object.freeze({ LON_0, X_0, Y_0 });

/** Die 17 Standorte des Verbunds; jeder deckt 150 km im Umkreis ab. */
const RADAR_SITES = [
  [54.0044, 10.0469], [54.1757, 12.0580], [53.5640, 6.7483], [52.4601, 9.6945], [52.1601, 11.1761],
  [52.6487, 13.8582], [51.4056, 6.9669], [51.3112, 8.8020], [51.1246, 13.7686], [50.5001, 11.1350],
  [50.1097, 6.5485], [49.9847, 8.7129], [49.5407, 12.4028], [48.5853, 9.7827], [48.1747, 12.1018],
  [48.0421, 10.2192], [47.8736, 8.0036]
];
const SITE_RANGE_KM = 150;

let coverageMask = null;
/** 1, wo mindestens ein Radar misst. Außerhalb meldet Bright Sky 0 mm, das heißt nicht „trocken“. */
export function getRadarCoverageMask() {
  if (coverageMask) return coverageMask;
  const mask = new Uint8Array(RADAR_COLS * RADAR_ROWS);
  for (const [lat, lon] of RADAR_SITES) {
    const { col, row } = latLonToRadarGrid(lat, lon);
    const pxPerKm = Math.abs(latLonToRadarGrid(lat + 0.5, lon).row - latLonToRadarGrid(lat - 0.5, lon).row) / 111.2;
    const r = SITE_RANGE_KM * pxPerKm;
    for (let y = Math.max(0, Math.ceil(row - r)); y <= Math.min(RADAR_ROWS - 1, row + r); y++) {
      const half = Math.sqrt(Math.max(0, r * r - (y - row) * (y - row)));
      const from = Math.max(0, Math.ceil(col - half));
      const to = Math.min(RADAR_COLS - 1, Math.floor(col + half));
      if (to >= from) mask.fill(1, y * RADAR_COLS + from, y * RADAR_COLS + to + 1);
    }
  }
  coverageMask = mask;
  return mask;
}

export function isInRadarCoverage(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const { col, row } = latLonToRadarGrid(lat, lon);
  const c = Math.round(col);
  const r = Math.round(row);
  if (c < 0 || r < 0 || c >= RADAR_COLS || r >= RADAR_ROWS) return false;
  return getRadarCoverageMask()[r * RADAR_COLS + c] === 1;
}

/** Ein Byte je Bildpunkt statt zwei: genau bis 1 mm in 5 Minuten, darüber in Schritten von 0,08 mm. */
function quantize(raw) {
  return raw <= 100 ? raw : Math.min(255, 100 + Math.round((raw - 100) / 8));
}
/** Byte → mm/h (Rohwert: 0,01 mm in 5 Minuten). */
export const RADAR_RATE_LUT = Float32Array.from({ length: 256 }, (_, q) => (q <= 100 ? q : 100 + (q - 100) * 8) * 0.12);

/** @param {string} base64 @param {RadarBox} [box] @returns {Uint8Array} verdichtetes Gitter, siehe RADAR_RATE_LUT */
export function decodeRadarFrame(base64, box = FULL_RADAR_BOX) {
  const bin = atob(base64);
  const packed = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) packed[i] = bin.charCodeAt(i);
  const n = (box.bottom - box.top + 1) * (box.right - box.left + 1);
  const raw = inflateZlib(packed, n * 2);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const lo = raw[2 * i];
    const hi = raw[2 * i + 1];
    if (lo | hi) out[i] = quantize(lo | (hi << 8));
  }
  return out;
}

/** Adresse für 1 Stunde Messung und 2 Stunden Kurzvorhersage; gerundet, damit gleiche Abfragen sich einen Speicher teilen. */
export function buildRadarUrl(nowMs = Date.now(), box = FULL_RADAR_BOX) {
  const base = Math.floor(nowMs / RADAR_STEP_MS) * RADAR_STEP_MS;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';
  const { top, left, bottom, right } = box;
  const isWhole = Object.keys(FULL_RADAR_BOX).every((side) => box[side] === FULL_RADAR_BOX[side]);
  const area = isWhole ? '' : `&bbox=${top},${left},${bottom},${right}`;
  return `https://api.brightsky.dev/radar?format=compressed${area}&date=${iso(base - 65 * 60000)}&last_date=${iso(base + (RADAR_NOWCAST_MIN + 5) * 60000)}`;
}

/** @param {any} json @param {RadarBox} [box] angefragter Ausschnitt @returns {Array<{path:string,timeMs:number,isNowcast:boolean,data:string,box:RadarBox}>} */
export function parseRadarResponse(json, box = FULL_RADAR_BOX) {
  const area = [box.top, box.left, box.bottom, box.right].join();
  const list = json && Array.isArray(json.radar) ? json.radar : [];
  return list.map((r) => {
    const timeMs = Date.parse(r?.timestamp);
    const runMs = Date.parse(String(r?.source || '').split('::').pop());
    return {
      path: `dwd-rv:${r?.source}:${r?.timestamp}:${area}`,
      timeMs,
      isNowcast: Number.isFinite(runMs) && timeMs > runMs,
      data: r?.precipitation_5,
      box
    };
  }).filter((f) => Number.isFinite(f.timeMs) && typeof f.data === 'string' && f.data.length > 0)
    .sort((a, b) => a.timeMs - b.timeMs);
}

/** Nächstes Bild innerhalb eines halben Schritts, sonst null statt eines alten oder geratenen. */
export function closestRadarFrame(frames, targetMs, toleranceMs = RADAR_STEP_MS) {
  let best = null;
  for (const f of frames) {
    if (!best || Math.abs(f.timeMs - targetMs) < Math.abs(best.timeMs - targetMs)) best = f;
  }
  return best && Math.abs(best.timeMs - targetMs) <= toleranceMs ? best : null;
}
