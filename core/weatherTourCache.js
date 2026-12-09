/**
 * BEST WEATHER — Offline Storage & Cache Layer for Locations, Telemetry, and Tours
 */

import { AlpineStorage } from '../storage.js';

export const WeatherTourCache = {
  LOCATION_KEY: 'alpine_offline_last_location',
  WEATHER_KEY: 'alpine_offline_weather_data',
  SPORTS_TOUR_KEY: 'alpine_offline_sports_tour',

  async saveLocationAndWeather(loc, weatherData, microData, extras = {}) {
    if (!loc) return;
    AlpineStorage.safeSetItem(this.LOCATION_KEY, loc);
    if (weatherData) {
      await AlpineStorage.saveWeatherCache(loc, weatherData, microData, extras);
    }
  },

  getCachedLocation() {
    return AlpineStorage.safeGetItem(this.LOCATION_KEY, null);
  },

  async getCachedWeather(locKey = null, options = {}) {
    return await AlpineStorage.getCachedWeather(locKey, options);
  },

  async findNearestCachedWeather(lat, lon, maxKm = 25) {
    return await AlpineStorage.findNearestCachedWeather(lat, lon, maxKm);
  },

  async getOfflineCacheInventory() {
    return await AlpineStorage.getOfflineCacheInventory();
  },

  getOfflineRetentionHours() {
    return AlpineStorage.getOfflineRetentionHours();
  },

  setOfflineRetentionHours(hours) {
    return AlpineStorage.setOfflineRetentionHours(hours);
  },

  async clearOfflineWeatherCache() {
    return await AlpineStorage.clearOfflineWeatherCache();
  },

  async measureOfflineDbBytes() {
    return await AlpineStorage.measureOfflineDbBytes();
  },

  async saveTour(tourName, gpxXml, parsedGPX, timeline, stats) {
    const payload = {
      id: 'current_tour',
      timestamp: Date.now(),
      tourName,
      gpxXml,
      parsedGPX,
      timeline,
      stats
    };
    await AlpineStorage.queueSaveTour(payload, 600);
  },

  async getCachedTour() {
    return await AlpineStorage.getTour('current_tour');
  }
};
