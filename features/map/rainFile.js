/**
 * BEST WEATHER — Regenvorhersage von GeoSphere Austria im 1-km-Raster
 * Modell „nwp-v2-1h-1km“: https://data.hub.geosphere.at/ (CC BY 4.0), alle drei Stunden neu, 60 Stunden voraus
 */

import { openNetcdf } from '../../core/netcdf.js';

const HOUR = 60 * 60 * 1000;
/** Raster des Modells: Mitte der südwestlichen Zelle, Abstand in Grad, Zahl der Zeilen und Spalten */
export const RAIN_RASTER = Object.freeze({ lat0: 43.002, lon0: 5.0317, latStep: 0.009, lonStep: 0.0135, rows: 945, cols: 1300 });
/** Gespeichert wird in 0,01 mm/h; dieser Wert steht für „keine Angabe“. */
export const RAIN_UNIT = 0.01;
export const NO_RAIN_VALUE = 0xffff;

/** @typedef {{ lat0: number, lon0: number, latStep: number, lonStep: number, rows: number, cols: number }} Raster */
/** @typedef {{ row0: number, row1: number, col0: number, col1: number }} RasterArea */
/**
 * @typedef {{ row0: number, col0: number, rows: number, cols: number, startMs: number, hours: number, rates: Uint16Array | Uint8Array }} RainFile
 *   `hours` ist die Zahl der Zeitschritte; Bytes übersetzt `values` der Quelle (rainSources.js)
 */

/**
 * Niederschlag je Stunde. Die Datei nennt zu jedem Zeitpunkt die Menge der Stunde, die dann endet: Der Wert von 15 Uhr
 * gilt für die Zeit ab 14 Uhr. `startMs` ist der Beginn der ersten Stunde.
 * @param {ArrayBuffer} buffer
 * @returns {RainFile}
 */
export function readRainFile(buffer) {
  const file = openNetcdf(buffer);
  const { shape: [times, rows, cols], data: amounts } = file.read('tp');
  const [lat, lon] = [file.read('lat').data, file.read('lon').data];
  const steps = Array.from(file.read('time').data, Number);
  const since = file.attributes('units').map((unit) => /^hours since (\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)/.exec(String(unit))).find(Boolean);
  const factor = Number(file.attributes('scale_factor')[0]);
  if (!since || !(factor > 0) || lat.length !== rows || lon.length !== cols || steps.length !== times) throw new Error('Regenvorhersage: unerwarteter Aufbau');
  if (steps.some((step, i) => i > 0 && step - steps[i - 1] !== 1)) throw new Error('Regenvorhersage: Stunden fehlen');

  const { lat0, lon0, latStep, lonStep } = RAIN_RASTER;
  const row = (Number(lat[0]) - lat0) / latStep;
  const col = (Number(lon[0]) - lon0) / lonStep;
  const isOnRaster = [row, col, row + rows - 1 - (Number(lat[rows - 1]) - lat0) / latStep, col + cols - 1 - (Number(lon[cols - 1]) - lon0) / lonStep]
    .every((value, i) => Math.abs(i < 2 ? value - Math.round(value) : value) < 0.05);
  if (!isOnRaster) throw new Error('Regenvorhersage: anderes Raster');

  const rates = new Uint16Array(amounts.length);
  for (let i = 0; i < rates.length; i++) {
    const amount = Number(amounts[i]);
    // Fehlwerte sind negativ
    rates[i] = amount < 0 ? NO_RAIN_VALUE : Math.min(NO_RAIN_VALUE - 1, Math.round((amount * factor) / RAIN_UNIT));
  }
  const startMs = Date.parse(`${since[1]}T${since[2]}:00Z`) + (steps[0] - 1) * HOUR;
  return { row0: Math.round(row), col0: Math.round(col), rows, cols, startMs, hours: times, rates };
}
