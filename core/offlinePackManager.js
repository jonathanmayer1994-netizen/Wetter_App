/**
 * BEST WEATHER — Offline Tour-Pack Manager
 * Pre-caches weather bundles (10-day, 24h, micro-climate, AQI) & basemap tiles
 * for the current location and all favorites before heading into the mountains.
 */

import { state } from './state.js';
import { WeatherTourCache } from './weatherTourCache.js';
import { MicroEngine } from '../microEngine.js';

const TILE_CACHE_NAME = 'best-weather-static-tiles-v1';

function latLonToTileXY(lat, lon, z) {
  const n = Math.pow(2, z);
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
  return { x, y };
}

function buildBasemapTileUrls(locs, zooms = [11, 12]) {
  const urls = new Set();
  for (const loc of locs) {
    const lat = Number(loc?.lat ?? loc?.latitude);
    const lon = Number(loc?.lon ?? loc?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    for (const z of zooms) {
      const center = latLonToTileXY(lat, lon, z);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const x = center.x + dx;
          const y = center.y + dy;
          if (x >= 0 && y >= 0) {
            urls.add(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`);
          }
        }
      }
    }
  }
  return Array.from(urls);
}

export async function cacheLocationBundleForOffline(loc) {
  if (!loc || !Number.isFinite(Number(loc.lat ?? loc.latitude)) || !Number.isFinite(Number(loc.lon ?? loc.longitude))) {
    return false;
  }
  const lat = Number(loc.lat ?? loc.latitude);
  const lon = Number(loc.lon ?? loc.longitude);
  const elevation = Number.isFinite(Number(loc.elevation)) ? Number(loc.elevation) : 500;
  const isMountain = Boolean(loc.isMountain);

  const [microResult, multiModel, airQuality] = await Promise.all([
    MicroEngine.getMicroScaleWeather(lat, lon, elevation, isMountain, null, null, loc.country, {}).catch(() => null),
    MicroEngine.fetchMultiModelComparison(lat, lon, elevation, isMountain, {}).catch(() => null),
    MicroEngine.fetchAirQualityAndUV(lat, lon, elevation, { pollenProfile: state.pollenProfile }).catch(() => null)
  ]);

  if (!microResult || !microResult.weatherRaw) return false;

  await WeatherTourCache.saveLocationAndWeather(
    { ...loc, lat, lon, elevation, isMountain },
    microResult.weatherRaw,
    microResult,
    {
      multiModel: multiModel || microResult.multiModel,
      airQuality
    }
  );
  return true;
}

export async function precacheBasemapTilesForLocations(locs, { zooms = [11, 12], onProgress = null } = {}) {
  if (typeof caches === 'undefined' || !Array.isArray(locs) || locs.length === 0) return 0;
  const urls = buildBasemapTileUrls(locs, zooms);
  if (urls.length === 0) return 0;

  let cachedCount = 0;
  try {
    const cache = await caches.open(TILE_CACHE_NAME);
    const BATCH = 4;
    for (let i = 0; i < urls.length; i += BATCH) {
      const slice = urls.slice(i, i + BATCH);
      await Promise.all(slice.map(async (u) => {
        try {
          const existing = await cache.match(u);
          if (existing) {
            cachedCount++;
            return;
          }
          const res = await fetch(u, { mode: 'cors' });
          if (res && res.ok) {
            await cache.put(u, res);
            cachedCount++;
          }
        } catch (_) {}
      }));
      if (onProgress) onProgress(Math.min(i + slice.length, urls.length), urls.length);
    }
  } catch (_) {}
  return cachedCount;
}

export async function downloadOfflineTourPack({ includeTiles = true, onProgress = null } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Keine Internetverbindung – Offline-Paket kann nur mit Empfang geladen werden.');
  }

  const targets = [];
  const seen = new Set();
  const addTarget = (loc) => {
    if (!loc) return;
    const lat = Number(loc.lat ?? loc.latitude);
    const lon = Number(loc.lon ?? loc.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const key = `${lat.toFixed(2)}_${lon.toFixed(2)}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ ...loc, lat, lon });
  };

  if (state.currentLocation) addTarget(state.currentLocation);
  if (Array.isArray(state.favorites)) {
    state.favorites.forEach(addTarget);
  }

  let locationsCached = 0;
  for (let i = 0; i < targets.length; i++) {
    if (onProgress) onProgress({ stage: 'weather', done: i, total: targets.length, label: `Lade ${targets[i].name || 'Standort'}...` });
    const ok = await cacheLocationBundleForOffline(targets[i]);
    if (ok) locationsCached++;
  }

  let tilesCached = 0;
  if (includeTiles && targets.length > 0) {
    if (onProgress) onProgress({ stage: 'tiles', done: 0, total: targets.length * 18, label: 'Sichere Alpen-Basiskarten...' });
    tilesCached = await precacheBasemapTilesForLocations(targets, {
      zooms: [11, 12],
      onProgress: (done, total) => {
        if (onProgress) onProgress({ stage: 'tiles', done, total, label: `Kartenkacheln ${done}/${total}...` });
      }
    });
  }

  return { locationsCached, totalTargets: targets.length, tilesCached };
}

export async function getOfflinePackSummary() {
  const items = await WeatherTourCache.getOfflineCacheInventory();
  const timestamps = items.map(i => i.timestamp).filter(Boolean);
  const retentionHours = WeatherTourCache.getOfflineRetentionHours();

  let tileCount = 0;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(TILE_CACHE_NAME);
      const keys = await cache.keys();
      tileCount = keys.length;
    } catch (_) {}
  }

  let hasTour = false;
  try {
    const tour = await WeatherTourCache.getCachedTour?.();
    hasTour = Boolean(tour);
  } catch (_) {}

  let storageUsedBytes = 0;
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      storageUsedBytes = Number(est?.usage) || 0;
    } catch (_) {}
  }

  return {
    count: items.length,
    oldestTs: timestamps.length ? Math.min(...timestamps) : 0,
    newestTs: timestamps.length ? Math.max(...timestamps) : 0,
    retentionHours,
    tileCount,
    hasTour,
    storageUsedBytes,
    items
  };
}

export async function clearAllOfflinePacks() {
  await WeatherTourCache.clearOfflineWeatherCache();
  if (typeof caches !== 'undefined') {
    try { await caches.delete(TILE_CACHE_NAME); } catch (_) {}
  }
  return true;
}
