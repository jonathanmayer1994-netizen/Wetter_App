/**
 * BEST WEATHER — Stündliche Raster der Regenvorhersage
 *
 * Sie zeichnen den Regen außerhalb des Gebiets von ICON-D2 und springen ein, wenn dessen feine Läufe fehlen (rainPackSource.js).
 * Sie liegen übereinander, von grob nach fein: ICON-EU für Europa (rund 7 km), das Ensemble ICON-D2 für Deutschland und seine
 * Nachbarn (2 km) und das Modell von GeoSphere Austria für den Alpenraum (1 km). Alle nennen Mengen der Stunde, die zum Zeitstempel
 * endet. Aus den 20 Läufen des Ensembles macht rainPattern.js ein Bild.
 *
 * Geprüft am 27. und 28.12.2026 am geeichten Radar des DWD: Zwischen Bodensee und Hessen lag die Mischung aus 1-km-Modell und
 * Ensemble um 6 bis 11 % näher an der gemessenen Menge als das 1-km-Modell allein. Es war eine einzige Wetterlage; die Anteile
 * sind deshalb rund gewählt.
 */

import { RAIN_RASTER } from './rainFile.js';
import { withPatternMargin } from './rainPattern.js';
import { fetchMapFile, readRain } from './rainReader.js';

const HOUR = 60 * 60 * 1000;
const GEOSPHERE_URL = 'https://dataset.api.hub.geosphere.at/v1/grid/forecast/nwp-v2-1h-1km';
const DWD_URL = 'https://maps.dwd.de/geoserver/dwd/ows';
/** So viele Stunden des DWD werden gleichzeitig geladen. */
const PARALLEL = 4;
const GEOSPHERE_TIMEOUT_MS = 25 * 1000;
/** Eine Stunde kommt sonst in unter einer Sekunde; hängt der Dienst, hilft ein zweiter Versuch mehr als Warten. */
const DWD_TIMEOUT_MS = 8 * 1000;
/** So lange gilt der gefundene jüngste Lauf, bevor nach einem neueren gefragt wird. */
const RUN_CHECK_MS = 10 * 60 * 1000;
/** So viele ältere Läufe werden versucht. */
const MAX_RUNS_BACK = 3;

const lastOf = (start, step, count) => start + (count - 1) * step;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * Anteil eines Rasters an einem Ort: 0 am Rand, 1 im Inneren, damit es ohne Kante in das gröbere übergeht.
 * @param {{ south: number, north: number, west: (lat: number) => number, east: (lat: number) => number, edge: number }} region `edge` in Grad
 */
const shareIn = ({ south, north, west, east, edge }) => (lat, lon) => (
  clamp01(Math.min(lat - south, north - lat, (lon - west(lat)) / 1.5, (east(lat) - lon) / 1.5) / edge)
);
/** Dasselbe für ein Raster, dessen Ränder entlang der Breiten- und Längengrade verlaufen. */
const shareInRaster = ({ lat0, lon0, latStep, lonStep, rows, cols }, edge) => shareIn({
  south: lat0, north: lastOf(lat0, latStep, rows), west: () => lon0, east: () => lastOf(lon0, lonStep, cols), edge
});

const EU_RASTER = Object.freeze({ lat0: 29.5, lon0: -23.5, latStep: 0.0625, lonStep: 0.0625, rows: 657, cols: 1377 });
export const D2_RASTER = Object.freeze({ lat0: 43.2, lon0: -3.8, latStep: 0.02, lonStep: 0.03, rows: 740, cols: 800 });

// --- GeoSphere Austria --------------------------------------------------------------------------------------------

/** Adresse für die Stunden von `startMs` bis `endMs`; der Dienst stempelt jede mit ihrem Ende. */
export function geosphereUrl({ row0, row1, col0, col1 }, startMs, endMs) {
  const { lat0, lon0, latStep, lonStep } = RAIN_RASTER;
  // Eine Drittelzelle Zugabe, damit die Randzellen trotz Rundung dabei sind
  const lat = (row, extra) => (lat0 + (row + extra) * latStep).toFixed(3);
  const lon = (col, extra) => (lon0 + (col + extra) * lonStep).toFixed(3);
  const time = (ms) => new Date(ms).toISOString().slice(0, 16);
  const box = [lat(row0, -1 / 3), lon(col0, -1 / 3), lat(row1, 1 / 3), lon(col1, 1 / 3)].join();
  return `${GEOSPHERE_URL}?parameters=tp&bbox=${box}&output_format=netcdf&start=${time(startMs + HOUR)}&end=${time(endMs)}`;
}

/** @type {RainSource['load']} */
async function loadGeosphere({ area, startMs, endMs }, keep) {
  const res = await fetchMapFile(geosphereUrl(area, startMs, endMs), GEOSPHERE_TIMEOUT_MS);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const file = await readRain([await res.arrayBuffer()]);
  for (let ms = startMs; ms < endMs; ms += HOUR) keep(ms, file);
}

// --- Deutscher Wetterdienst ---------------------------------------------------------------------------------------

/**
 * Adresse für eine Stunde aus einem bestimmten Lauf. Ohne den Lauf schickt der Dienst alle Läufe der letzten Tage.
 * @param {{ coverage: string, raster: import('./rainFile.js').Raster }} model
 * @param {import('./rainFile.js').RasterArea} area
 * @param {{ startMs: number, runMs: number, product?: string }} when `product` nennt die Auswertung eines Ensembles
 */
export function dwdUrl({ coverage, raster }, { row0, row1, col0, col1 }, { startMs, runMs, product }) {
  const time = (ms) => `"${new Date(ms).toISOString()}"`;
  const lat = (row) => (raster.lat0 + row * raster.latStep).toFixed(3);
  const lon = (col) => (raster.lon0 + col * raster.lonStep).toFixed(3);
  const subsets = [
    `Lat(${lat(row0 - 1)},${lat(row1 + 1)})`, `Long(${lon(col0 - 1)},${lon(col1 + 1)})`,
    `time(${time(startMs + HOUR)})`, `REFERENCE_TIME(${time(runMs)})`, ...(product ? [`ENSEMBLE_PRODUCT("${product}")`] : [])
  ];
  return `${DWD_URL}?service=WCS&version=2.0.1&request=GetCoverage&coverageId=${coverage}&format=image/tiff&geotiff:compression=DEFLATE`
    + subsets.map((subset) => `&subset=${encodeURIComponent(subset)}`).join('');
}

/**
 * @param {{ coverage: string, products?: string[], raster: import('./rainFile.js').Raster, runEveryMs: number, runReadyMs: number }} model
 *   `products`: Auswertungen eines Ensembles; aus Mittel und Regenwahrscheinlichkeit zusammen wird ein Regenbild
 * @returns {RainSource['load']}
 */
function dwdLoader(model) {
  /** @type {{ newestMs: number, runMs: number, checkedAt: number } | null} */
  let known = null;

  /** Eine Datei oder null, wenn der Lauf sie nicht enthält; das meldet der Dienst als Text statt als Bild. */
  async function loadFile(url, triesLeft = 1) {
    try {
      const res = await fetchMapFile(url, DWD_TIMEOUT_MS);
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      return res.ok && (res.headers.get('content-type') || '').startsWith('image/tiff') ? await res.arrayBuffer() : null;
    } catch (err) {
      if (!triesLeft) throw err;
      return loadFile(url, triesLeft - 1);
    }
  }

  async function loadHour(area, startMs, runMs) {
    const wanted = model.products?.length > 1 ? withPatternMargin(area) : area;
    const buffers = await Promise.all((model.products || [undefined]).map((product) => loadFile(dwdUrl(model, wanted, { startMs, runMs, product }))));
    return buffers.every(Boolean) ? readRain(buffers, { raster: model.raster, area, startMs }) : null;
  }

  return async ({ area, startMs, endMs }, keep) => {
    const now = Date.now();
    const newestMs = Math.floor((now - model.runReadyMs) / model.runEveryMs) * model.runEveryMs;
    const open = [];
    for (let ms = startMs; ms < endMs; ms += HOUR) open.push(ms);
    if (known?.newestMs !== newestMs || (known.runMs !== newestMs && now - known.checkedAt >= RUN_CHECK_MS)) {
      // Der jüngste Lauf, der diese Stunde schon enthält
      const probeMs = Math.min(endMs - HOUR, Math.max(startMs, newestMs));
      let file = null;
      let runMs = newestMs + model.runEveryMs;
      for (let tries = 0; !file && tries <= MAX_RUNS_BACK; tries++) {
        runMs -= model.runEveryMs;
        file = await loadHour(area, probeMs, runMs);
      }
      if (!file) throw new Error('kein Modelllauf gefunden');
      known = { newestMs, runMs, checkedAt: now };
      open.splice(open.indexOf(probeMs), 1);
      keep(probeMs, file);
    }
    const { runMs } = known;
    let failure = null;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      // Eine ausgefallene Stunde hält die anderen nicht auf; nach dem zweiten Versuch wäre Weiterfragen sinnlos
      for (let ms = open.shift(); ms !== undefined && !failure; ms = open.shift()) {
        try {
          keep(ms, await loadHour(area, ms, ms < runMs ? runMs - model.runEveryMs : runMs));
        } catch (err) {
          failure = err;
        }
      }
    }));
    if (failure) throw failure;
  };
}

/** @typedef {(hourMs: number, file: import('./rainFile.js').RainFile | null) => void} KeepHour */
/**
 * @typedef {object} RainSource
 * @property {string} id
 * @property {number} cellKm
 * @property {import('./rainFile.js').Raster} raster
 * @property {number} tile Zeilen und Spalten eines Felds
 * @property {number} maxHours Stunden je Ladeschritt
 * @property {boolean} [hasOneFile] Alle Stunden kommen in einer Datei: Schon Geladenes dazwischen kostet weniger als ein zweiter Abruf
 * @property {number} maxFullCells so groß darf ein Ausschnitt sein, damit alle Stunden kommen, sonst nur die um die Zeit der Leiste
 * @property {number} [stepMs] Länge eines Zeitschritts, sonst eine Stunde
 * @property {number} [centerMs] So lange nach Beginn des Zeitschritts gilt sein Wert, sonst zu dessen Mitte
 * @property {Uint16Array} [values] Übersetzt Bytes in 0,01 mm/h
 * @property {() => number} [edition] Kennung des jüngsten Laufs; Felder eines älteren werden neu geladen
 * @property {number} blend Gewicht gegenüber den gröberen Rastern
 * @property {(lat: number, lon: number) => number} shareAt
 * @property {(task: { area: import('./rainFile.js').RasterArea, startMs: number, endMs: number }, keep: KeepHour) => Promise<void>} load
 *   übergibt jede Stunde an `keep`, sobald sie da ist; null heißt, der Dienst hat dafür keine Angabe
 */

/** @type {RainSource} */
export const ICON_EU = {
  id: 'icon-eu', cellKm: 7, raster: EU_RASTER, tile: 32, maxHours: 12, maxFullCells: 60000, blend: 1,
  shareAt: shareInRaster(EU_RASTER, 1),
  load: dwdLoader({ coverage: 'dwd__Icon-eu_reg00625_fd_sl_TOTPREC01H', raster: EU_RASTER, runEveryMs: 6 * HOUR, runReadyMs: 3 * HOUR })
};

const D2_ENSEMBLE = { coverage: 'dwd__Icon-d2-eps_reg002_fd_sl_TOTPREC01H', raster: D2_RASTER, runEveryMs: 3 * HOUR, runReadyMs: 1.5 * HOUR };
const RAIN_PROBABILITY = 'Probabilities:>0.1mm';

/** @type {RainSource} Das Modellgebiet ist gegen die Längengrade gedreht, seine Ränder verlaufen deshalb schräg. */
export const ICON_D2 = {
  id: 'icon-d2', cellKm: 2, raster: D2_RASTER, tile: 48, maxHours: 12, maxFullCells: 150000, blend: 1,
  shareAt: shareIn({ south: 43.6, north: 57.6, west: (lat) => 0.1 - (lat - 43.5) * 0.245, east: (lat) => 17.3 + (lat - 43.5) * 0.18, edge: 0.4 }),
  load: dwdLoader({ ...D2_ENSEMBLE, products: ['Products:Unweighted mean of all members', RAIN_PROBABILITY] })
};

/** @type {RainSource} Anteil der 20 Läufe mit Regen in 0,01 %, für einen einzelnen Punkt; deshalb nur die Stunden um die Zeit der Leiste */
export const D2_PROBABILITY = {
  id: 'icon-d2-chance', cellKm: 2, raster: D2_RASTER, tile: 48, maxHours: 12, maxFullCells: 0, blend: 1, shareAt: ICON_D2.shareAt,
  load: dwdLoader({ ...D2_ENSEMBLE, products: [RAIN_PROBABILITY] })
};

/** @type {RainSource} */
export const GEOSPHERE = {
  id: 'geosphere', cellKm: 1, raster: RAIN_RASTER, tile: 64, maxHours: 52, hasOneFile: true, maxFullCells: 450000, blend: 0.5,
  shareAt: shareInRaster(RAIN_RASTER, 0.27),
  load: loadGeosphere
};
