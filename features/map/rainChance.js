/**
 * BEST WEATHER — wie viele Läufe des Ensembles an einem Punkt Regen zeigen
 *
 * Das Kartenbild ist ein einzelner Modelllauf: So sieht der Regen aus, aber wo ein Schauer fällt, bleibt offen. Wie sicher er ist,
 * sagen die 20 Läufe von ICON-D2-EPS.
 */

import { NO_RAIN_VALUE } from './rainFile.js';
import { RainRaster } from './rainGrid.js';
import { FULL_PROBABILITY } from './rainPattern.js';
import { D2_PROBABILITY } from './rainSources.js';

export const ENSEMBLE_RUNS = 20;
/** Beim Ziehen des Punktes und der Leiste wird erst nach einer Pause gefragt. */
const REQUEST_DELAY_MS = 500;
const raster = new RainRaster(D2_PROBABILITY);

export const RainChance = {
  /** @param {() => void} onChange */
  setOnChange(onChange) {
    raster.onChange = onChange;
  },

  /** Läufe mit mehr als 0,1 mm in der Stunde, die `ms` enthält; null, solange oder wo es keine Angabe gibt. */
  runsAt(lat, lon, ms) {
    if (D2_PROBABILITY.shareAt(lat, lon) === 0) return null;
    const bounds = { south: lat, north: lat, west: lon, east: lon };
    raster.request(bounds, ms, REQUEST_DELAY_MS);
    const window = raster.windowAt(ms, bounds);
    if (!window) return null;
    const { lat0, lon0, latStep, lonStep } = D2_PROBABILITY.raster;
    const [row, col] = [Math.round((lat - lat0) / latStep) - window.row0, Math.round((lon - lon0) / lonStep) - window.col0];
    const chance = window.values[row * window.cols + col];
    return chance === undefined || chance === NO_RAIN_VALUE ? null : Math.round((chance / FULL_PROBABILITY) * ENSEMBLE_RUNS);
  }
};
