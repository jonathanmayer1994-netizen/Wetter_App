/**
 * BEST WEATHER — Pollenflug für den Kartenausschnitt (Copernicus-Vorhersage CAMS, nur Europa)
 */

import { ALL_POLLEN_KEYS, POLLEN_SPECIES, classifySpeciesLevel, pollenRatioForSpecies } from '../../core/pollenEngine.js';
import { PointGrid, num, sampleLayer } from './pointGrid.js';

const HOUR = 60 * 60 * 1000;

function pollenValuesAt(point, ms) {
  const i = point.times.findIndex((t) => Math.abs(t - ms) <= HOUR / 2);
  if (i < 0) return null;
  return { lat: point.lat, lon: point.lon, ...Object.fromEntries(POLLEN_SPECIES.map((s) => [s.key, num(point.hourly[s.apiField][i])])) };
}

export const PollenGrid = new PointGrid({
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
