/**
 * BEST WEATHER — Ort beim Öffnen der App
 * Der eigene Standort, sonst der zuletzt gewählte Ort. Wurde noch nie einer gewählt, zeigt die App ein Beispiel.
 */

import { AlpineStorage } from '../storage.js';
import { DEFAULT_FALLBACK_LOCATION } from './constants.js';
import { validateLocation } from './contracts.js';

const LOCATED_KEY = 'best_weather_last_gps';
const CHOSEN_KEY = 'best_weather_last_place';

export const lastKnownLocation = () => AlpineStorage.safeGetItem(LOCATED_KEY, null);
export const rememberLocation = (location) => AlpineStorage.safeSetItem(LOCATED_KEY, location);
/** Ohne Erlaubnis zur Ortung gilt auch der letzte Standort nicht mehr. */
export const forgetLocation = () => AlpineStorage.safeRemoveItem(LOCATED_KEY);

const lastChosenPlace = () => AlpineStorage.safeGetItem(CHOSEN_KEY, null);
export const rememberChosenPlace = (place) => AlpineStorage.safeSetItem(CHOSEN_KEY, validateLocation(place));

export const isExamplePlace = () => !lastKnownLocation() && !lastChosenPlace();

export function startPlace() {
  const saved = lastKnownLocation() || lastChosenPlace();
  return saved ? validateLocation(saved) : { ...DEFAULT_FALLBACK_LOCATION };
}
