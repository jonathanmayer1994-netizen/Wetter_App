/**
 * BEST WEATHER — Pollenflug für den Kartenausschnitt (Copernicus-Vorhersage CAMS, nur Europa)
 *
 * Die Werte kommen aus den eigenen Dateien (pollenTiles.js). Fallen sie aus, liefert Open-Meteo dieselbe Vorhersage an wenigen Punkten.
 */

import { ALL_POLLEN_KEYS, POLLEN_SPECIES, classifySpeciesLevel, pollenRatioForSpecies } from '../../core/pollenEngine.js';
import { PointGrid, num, sampleLayer } from './pointGrid.js';
import { PollenTiles } from './pollenTiles.js';

const HOUR = 60 * 60 * 1000;

function pollenValuesAt(point, ms) {
  const i = point.times.findIndex((t) => Math.abs(t - ms) <= HOUR / 2);
  if (i < 0) return null;
  return { lat: point.lat, lon: point.lon, ...Object.fromEntries(POLLEN_SPECIES.map((s) => [s.key, num(point.hourly[s.apiField][i])])) };
}

const points = new PointGrid({
  label: 'Pollenvorhersage',
  endpoint: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  hourly: POLLEN_SPECIES.map((s) => s.apiField),
  layers: ALL_POLLEN_KEYS,
  steps: [0.25, 0.5, 1, 2, 4, 8],
  maxPoints: 20,
  // CAMS rechnet einmal am Tag neu
  ttlMs: 3 * HOUR,
  staleMs: 24 * HOUR,
  valuesAt: pollenValuesAt
});
const tiles = new PollenTiles(POLLEN_SPECIES.map((s) => s.apiField), ALL_POLLEN_KEYS);

export const PollenGrid = {
  /** @param {() => void} notify nach jeder Änderung der geladenen Werte */
  set onChange(notify) {
    points.onChange = notify;
    tiles.onChange = notify;
  },

  /** @param {import('./pointGrid.js').Bounds} bounds */
  async request(bounds) {
    if (!tiles.covers(bounds)) return;
    await tiles.load(bounds);
    if (tiles.hasFailed) points.request(bounds, { delayMs: 280 });
  },

  /** @param {number} ms @param {import('./pointGrid.js').Bounds} bounds */
  fieldAt(ms, bounds) {
    return tiles.fieldAt(ms, bounds) ?? points.fieldAt(ms, bounds);
  }
};

/** Arten, die eine Auswahl auf der Karte umfasst: eine einzelne, alle oder die des eigenen Profils. */
function selectedSpecies(mode, profile) {
  if (ALL_POLLEN_KEYS.includes(mode)) return [mode];
  return mode === 'personal' && profile?.allergens?.length ? profile.allergens : ALL_POLLEN_KEYS;
}

/**
 * Belastung an einem Punkt, die stärkste Art zuerst; null, wo es keine Pollenvorhersage gibt.
 * @param {import('./pointGrid.js').ModelField | null} field
 * @returns {Array<{ key: string, name: string, value: number, ratio: number, level: number, label: string, color: string }> | null}
 */
export function pollenAt(field, lat, lon, mode, profile) {
  if (!field) return null;
  const keys = selectedSpecies(mode, profile);
  const sensitivity = profile?.sensitivity || 'normal';
  const found = [];
  for (const { key, name } of POLLEN_SPECIES) {
    if (!keys.includes(key)) continue;
    const value = sampleLayer(field, key, lat, lon);
    if (!Number.isNaN(value)) {
      found.push({ key, name, value: Math.round(value), ratio: pollenRatioForSpecies(key, value, sensitivity), ...classifySpeciesLevel(key, value, sensitivity) });
    }
  }
  return found.length ? found.sort((a, b) => b.level - a.level || b.ratio - a.ratio) : null;
}
