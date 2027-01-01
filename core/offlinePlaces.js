/**
 * BEST WEATHER — Orte für unterwegs speichern
 *
 * Holt Vorhersage, Luftwerte, Lawinenbericht und Schneestationen auf das Gerät. Kartenkacheln gehören nicht dazu: Die
 * Kartendienste erlauben nur, bereits angesehene Kacheln zu behalten.
 */

import { AlpineStorage } from '../storage.js';
import { fetchAirQuality } from './airQuality.js';
import { isSamePlace, validateLocation } from './contracts.js';
import { applyLocalTemperature, loadLocalTemperature } from './localTemperature.js';
import { fetchNearbyMeasurement } from './measurements.js';
import { loadAlpineSources, loadPlaceForecast } from './placeWeather.js';
import { LEARNS_LOCAL_TEMPERATURE } from './platformFeatures.js';

const MAX_PLACES = 6;

/** Der geöffnete Ort und die ersten Favoriten, jeder nur einmal. */
export function placesForOffline(current, favorites = []) {
  const places = [current, ...favorites].filter(Boolean).map(validateLocation);
  return places.filter((place, i) => places.findIndex((p) => isSamePlace(p, place)) === i).slice(0, MAX_PLACES);
}

/** Speichert einen Ort; false, wenn der Wetterdienst keine frische Vorhersage liefert. */
async function savePlace(place, pollenProfile) {
  const forecast = loadPlaceForecast(place, { forceRefresh: true });
  const [{ terrain, weatherData: fromService }, alpine, airQuality, adjustment] = await Promise.all([
    forecast,
    loadAlpineSources(place),
    fetchAirQuality(place, { profile: pollenProfile, forecast }).catch(() => null),
    // Dieselbe Temperatur wie beim Öffnen des Ortes mit Netz; Modelle und Vorhersage laden zusammen neu
    LEARNS_LOCAL_TEMPERATURE ? fetchNearbyMeasurement(place).then((measured) => loadLocalTemperature(place, measured, { forceRefresh: true })).catch(() => null) : null
  ]);
  if (fromService._stale) return false;
  const weatherData = applyLocalTemperature(fromService, adjustment);
  if (place.elevation === null && Number.isFinite(weatherData.elevation)) place.elevation = Math.round(weatherData.elevation);
  return AlpineStorage.savePlaceWeather({ loc: place, timestamp: weatherData._fetchedAt, weatherData, terrain, ...alpine, airQuality });
}

/**
 * @param {import('./contracts.js').Place[]} places
 * @param {{ pollenProfile?: any, onProgress?: (index: number, place: import('./contracts.js').Place) => void }} [options]
 * @returns {Promise<string[]>} Namen der Orte, die sich nicht speichern ließen
 */
export async function downloadForOffline(places, { pollenProfile, onProgress } = {}) {
  const failed = [];
  for (const [index, place] of places.entries()) {
    onProgress?.(index, place);
    const isSaved = await savePlace(place, pollenProfile).catch((err) => {
      console.warn(`${place.name} nicht gespeichert:`, err?.message || err);
      return false;
    });
    if (!isSaved) failed.push(place.name);
  }
  return failed;
}
