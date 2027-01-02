/**
 * BEST WEATHER — einen Ort für unterwegs speichern
 *
 * Holt Vorhersage, Luftwerte, Lawinenbericht und Schneestationen auf das Gerät. Kartenkacheln gehören nicht dazu: Die
 * Kartendienste erlauben nur, bereits angesehene Kacheln zu behalten.
 */

import { AlpineStorage } from '../storage.js';
import { fetchAirQuality } from './airQuality.js';
import { validateLocation } from './contracts.js';
import { applyLocalTemperature, loadLocalTemperature } from './localTemperature.js';
import { fetchNearbyMeasurement } from './measurements.js';
import { loadAlpineSources, loadPlaceForecast } from './placeWeather.js';
import { LEARNS_LOCAL_TEMPERATURE } from './platformFeatures.js';

/**
 * Lädt und speichert genau diesen Ort; false, wenn der Wetterdienst keine frische Vorhersage liefert.
 * @param {import('./contracts.js').Place} favorite
 * @param {{ pollenProfile?: any }} [options]
 */
export async function savePlaceForOffline(favorite, { pollenProfile } = {}) {
  const place = validateLocation(favorite);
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
