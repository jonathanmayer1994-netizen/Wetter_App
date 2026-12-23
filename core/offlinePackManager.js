/**
 * BEST WEATHER — Offline Tour-Pack Manager
 * Pre-caches weather bundles (10-day, 24h, micro-climate, AQI) for the current
 * location and up to five favorites before heading into the mountains.
 * Map tiles are not bulk-downloaded: the map providers only allow caching of viewed tiles.
 */

import { state } from './state.js';
import { WeatherTourCache } from './weatherTourCache.js';
import { MicroEngine } from '../microEngine.js';
import { AlpineStorage } from '../storage.js';
import { isNativeIosApp, isNativeNetworkOnline } from './nativeBridge.js';
import { CACHE_CONFIG } from './cacheConfig.js';

const OFFLINE_DATA_CACHES = CACHE_CONFIG.offlineDataCaches;

export async function cacheLocationBundleForOffline(loc) {
  if (!loc || !Number.isFinite(Number(loc.lat ?? loc.latitude)) || !Number.isFinite(Number(loc.lon ?? loc.longitude))) {
    return false;
  }
  const lat = Number(loc.lat ?? loc.latitude);
  const lon = Number(loc.lon ?? loc.longitude);
  const hasExplicitElev = loc.elevation !== null && loc.elevation !== undefined && loc.elevation !== '' && Number.isFinite(Number(loc.elevation));
  const elevation = hasExplicitElev ? Number(loc.elevation) : 500;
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

export async function downloadOfflineTourPack({ onProgress = null } = {}) {
  const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false) ||
    (isNativeIosApp() && isNativeNetworkOnline() === false);
  if (isOffline) {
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
    state.favorites.slice(0, 5).forEach(addTarget);
  }

  let locationsCached = 0;
  for (let i = 0; i < targets.length; i++) {
    if (onProgress) onProgress({ stage: 'weather', done: i, total: targets.length, label: `Lade ${targets[i].name || 'Standort'}...` });
    const ok = await cacheLocationBundleForOffline(targets[i]);
    if (ok) locationsCached++;
  }

  return { locationsCached, totalTargets: targets.length };
}

export async function getOfflinePackSummary() {
  const items = await WeatherTourCache.getOfflineCacheInventory();
  const timestamps = items.map(i => i.timestamp).filter(Boolean);
  const retentionHours = WeatherTourCache.getOfflineRetentionHours();

  let tileCount = 0;
  let cacheBytes = 0;
  if (typeof caches !== 'undefined') {
    for (const cName of OFFLINE_DATA_CACHES) {
      try {
        const hasCache = await caches.has(cName);
        if (!hasCache) continue;
        const cache = await caches.open(cName);
        const keys = await cache.keys();
        if (cName.includes('tiles')) tileCount += keys.length;
        for (const req of keys.slice(0, 400)) {
          try {
            const res = await cache.match(req);
            if (!res) continue;
            const len = Number(res.headers?.get('content-length'));
            if (Number.isFinite(len) && len > 0) {
              cacheBytes += len;
            } else {
              const buf = await res.clone().arrayBuffer();
              cacheBytes += buf.byteLength;
            }
          } catch (_) {}
        }
      } catch (_) {}
    }
  } else {
    try {
      tileCount = await AlpineStorage.countMapTiles();
    } catch (_) {}
  }

  let hasTour = false;
  try {
    const tour = await WeatherTourCache.getCachedTour?.();
    hasTour = Boolean(tour);
  } catch (_) {}

  let dbBytes = 0;
  try {
    dbBytes = await WeatherTourCache.measureOfflineDbBytes();
  } catch (_) {}

  const storageUsedBytes = dbBytes + cacheBytes;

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
  await AlpineStorage.clearMapTiles();
  if (typeof caches !== 'undefined') {
    for (const cName of OFFLINE_DATA_CACHES) {
      try { await caches.delete(cName); } catch (_) {}
    }
    // Entferne evtl. ältere CacheStorage-Einträge für externe APIs/Tiles aus App-Caches
    try {
      const allKeys = await caches.keys();
      for (const k of allKeys) {
        if (k.startsWith('best-weather-v')) {
          const c = await caches.open(k);
          const reqs = await c.keys();
          for (const r of reqs) {
            if (/open-meteo\.com|openfreemap|eox\.at|openstreetmap|opentopomap|arcgisonline|elevation-tiles/i.test(r.url)) {
              await c.delete(r);
            }
          }
        }
      }
    } catch (_) {}
  }
  return true;
}
