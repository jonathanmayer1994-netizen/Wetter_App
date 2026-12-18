/**
 * BEST WEATHER — Offline Tour-Pack Manager
 * Pre-caches weather bundles (10-day, 24h, micro-climate, AQI) & basemap tiles
 * for the current location and all favorites before heading into the mountains.
 * Supports both Browser CacheStorage (PWA) and IndexedDB map_tiles fallback (iOS WKWebView).
 */

import { state } from './state.js';
import { BASE_LAYERS } from './constants.js';
import { WeatherTourCache } from './weatherTourCache.js';
import { MicroEngine } from '../microEngine.js';
import { AlpineStorage } from '../storage.js';
import { isNativeIosApp, isNativeNetworkOnline } from './nativeBridge.js';

const TILE_CACHE_NAME = 'best-weather-static-tiles-v1';
const MAX_STATIC_TILES = 480;
const OFFLINE_DATA_CACHES = [
  'best-weather-static-tiles-v1',
  'best-weather-terrarium-tiles-v1',
  'best-weather-radar-tiles-v1',
  'best-weather-api-v1'
];

function latLonToTileXY(lat, lon, z) {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const normLon = ((((lon + 180) % 360) + 360) % 360) - 180;
  const n = Math.pow(2, z);
  const x = Math.max(0, Math.min(n - 1, Math.floor(((normLon + 180) / 360) * n)));
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.max(0, Math.min(n - 1, Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n)));
  return { x, y, n };
}

function buildBasemapTileUrls(locs, zooms = [11, 12], baseKey = null, includeOverlays = true) {
  const requestedKey = BASE_LAYERS[baseKey || state.map?.activeBase] ? (baseKey || state.map?.activeBase) : 'osm-dark';
  const rawConf = BASE_LAYERS[requestedKey] || BASE_LAYERS['osm-dark'];
  // OSM Tile Usage Policy verbietet Bulk-Pre-Downloading von tile.openstreetmap.org / opentopomap.org:
  // Für Offline-Pakete immer auf Esri/nicht-OSM-Bulk-Layer ('osm-dark' / fallbackUrl) ausweichen.
  const isOsmBulkBlocked = /openstreetmap\.org|opentopomap\.org/i.test(rawConf?.url || '');
  const layerConf = isOsmBulkBlocked ? (BASE_LAYERS['osm-dark'] || rawConf) : rawConf;

  const templates = [layerConf?.url || 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'];
  if (includeOverlays && layerConf?.labelsUrl) {
    templates.push(layerConf.labelsUrl);
  }
  if (includeOverlays && layerConf?.hillshadeUrl && !templates.includes(layerConf.hillshadeUrl)) {
    templates.push(layerConf.hillshadeUrl);
  }

  const urls = new Set();
  for (const loc of locs) {
    const lat = Number(loc?.lat ?? loc?.latitude);
    const lon = Number(loc?.lon ?? loc?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    for (const z of zooms) {
      const center = latLonToTileXY(lat, lon, z);
      const n = center.n || Math.pow(2, z);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const x = ((center.x + dx) % n + n) % n;
          const y = center.y + dy;
          if (y >= 0 && y < n) {
            for (const tplUrl of templates) {
              const tileUrl = tplUrl
                .replace('{s}', 'a')
                .replace('{r}', '')
                .replace('{z}', String(z))
                .replace('{x}', String(x))
                .replace('{y}', String(y));
              urls.add(tileUrl);
            }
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

export async function precacheBasemapTilesForLocations(locs, { zooms = [11, 12], onProgress = null } = {}) {
  if (!Array.isArray(locs) || locs.length === 0) return 0;
  const urls = buildBasemapTileUrls(locs, zooms);
  if (urls.length === 0) return 0;

  const hasCaches = typeof caches !== 'undefined';
  let cachedCount = 0;

  try {
    const cache = hasCaches ? await caches.open(TILE_CACHE_NAME) : null;
    const BATCH = hasCaches ? 4 : 3;
    for (let i = 0; i < urls.length; i += BATCH) {
      const slice = urls.slice(i, i + BATCH);
      await Promise.all(slice.map(async (u) => {
        try {
          if (cache) {
            const existing = await cache.match(u);
            if (existing) {
              cachedCount++;
              return;
            }
          } else {
            const existing = await AlpineStorage.getMapTile(u);
            if (existing && existing.data) {
              cachedCount++;
              return;
            }
          }

          const res = await fetch(u, { mode: 'cors' });
          if (res && res.ok && res.type !== 'opaque') {
            const buf = await res.clone().arrayBuffer();
            const contentType = res.headers?.get('content-type') || 'image/png';
            if (cache) {
              const headers = new Headers(res.headers);
              headers.delete('content-encoding');
              headers.delete('content-length');
              headers.delete('transfer-encoding');
              headers.set('content-length', String(buf.byteLength));
              headers.set('x-bw-cached-at', String(Date.now()));
              const stampedRes = new Response(buf, {
                status: res.status,
                statusText: res.statusText,
                headers
              });
              await cache.put(u, stampedRes);
              cachedCount++;
            } else {
              const ok = await AlpineStorage.saveMapTile(u, buf, contentType, MAX_STATIC_TILES);
              if (ok) cachedCount++;
            }
          }
        } catch (_) {}
      }));
      if (onProgress) onProgress(Math.min(i + slice.length, urls.length), urls.length);
    }

    if (cache) {
      const keys = await cache.keys();
      if (keys.length > MAX_STATIC_TILES) {
        const deleteCount = keys.length - MAX_STATIC_TILES;
        for (let k = 0; k < deleteCount; k++) {
          await cache.delete(keys[k]);
        }
      }
    }
  } catch (_) {}
  return cachedCount;
}

export async function downloadOfflineTourPack({ includeTiles = true, onProgress = null } = {}) {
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

  let tilesCached = 0;
  if (includeTiles && targets.length > 0) {
    const primary = targets.slice(0, 1);
    const secondary = targets.slice(1);
    const estimatedTotal = primary.length * 36 + secondary.length * 18;
    if (onProgress) onProgress({ stage: 'tiles', done: 0, total: estimatedTotal, label: 'Sichere hochauflösende Kartenkacheln...' });
    // Hauptstandort inkl. Detail-Zoom [11..14] für exakte Wettergrenzen (~0,8 MB)
    tilesCached += await precacheBasemapTilesForLocations(primary, {
      zooms: [11, 12, 13, 14],
      onProgress: (done, total) => {
        if (onProgress) onProgress({ stage: 'tiles', done, total, label: `Detail-Kartenkacheln ${done}/${total}...` });
      }
    });
    if (secondary.length > 0) {
      tilesCached += await precacheBasemapTilesForLocations(secondary, {
        zooms: [12, 13],
        onProgress: (done, total) => {
          if (onProgress) onProgress({ stage: 'tiles', done, total, label: `Favoriten-Kacheln ${done}/${total}...` });
        }
      });
    }
  }

  return { locationsCached, totalTargets: targets.length, tilesCached };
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
            if (/open-meteo\.com|rainviewer\.com|openstreetmap|opentopomap|arcgisonline|elevation-tiles/i.test(r.url)) {
              await c.delete(r);
            }
          }
        }
      }
    } catch (_) {}
  }
  return true;
}
