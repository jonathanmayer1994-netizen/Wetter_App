/**
 * BEST WEATHER — Service Worker v2.29.0
 * Enterprise-Grade Alpine Offline PWA Cache Engine
 * Features:
 * - Native Web Push Notifications (iOS 16.4+ APNs & macOS Notification Center)
 * - CDN Edge & iOS NSURLCache bypass on deploy token change (GitHub Pages max-age=600 fix)
 * - Network-First for code/markup with instant offline CacheStorage fallback
 * - Bounded 600-tile map cache
 */

const SW_URL = new URL(self.location.href);
const DEPLOY_TOKEN = self.__BW_BUILD_HASH || SW_URL.searchParams.get('v') || 'v2.68.3';
const CACHE_NAME = `best-weather-v2.68.3-${DEPLOY_TOKEN}`;
const STATIC_TILE_CACHE_NAME = 'best-weather-static-tiles-v1';
const TERRARIUM_TILE_CACHE_NAME = 'best-weather-terrarium-tiles-v1';
const RADAR_TILE_CACHE_NAME = 'best-weather-radar-tiles-v1';
const API_CACHE_NAME = 'best-weather-api-v1';
const MAX_STATIC_TILES = 480; // Synchron mit core/cacheConfig.js (CACHE_CONFIG.maxStaticTiles)
const MAX_TERRARIUM_TILES = 64;
const MAX_RADAR_TILES = 80;
const MAX_API_ENTRIES = 30;
const API_CACHE_TTL_MS = 30 * 60 * 1000;
const STATIC_TILE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const RADAR_TILE_TTL_MS = 45 * 60 * 1000;

let activeBustToken = DEPLOY_TOKEN;

const STATIC_ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './version.json',
  './style.css',
  './app.js',
  './microEngine.js',
  './storage.js',
  './httpClient.js',
  './gpx.worker.js',
  './background.worker.js',
  './physics.worker.js',
  './core/telemetryEngine.js',
  './core/nativeBridge.js',
  './core/alpinePhysics.js',
  './core/dailyReportEngine.js',
  './core/offlinePackManager.js',
  './core/cacheConfig.js',
  './core/timeUtils.js',
  './core/modalManager.js',
  './core/viewportSync.js',
  './core/updaterBoot.js',
  './core/domUtils.js',
  './core/appUpdater.js',
  './core/dispatcher.js',
  './core/state.js',
  './core/constants.js',
  './core/contracts.js',
  './core/backgroundCanvas.js',
  './core/weatherTourCache.js',
  './core/physicsBridge.js',
  './core/verificationStore.js',
  './core/actualEngine.js',
  './core/nowcastEngine.js',
  './core/pollenEngine.js',
  './core/solarEngine.js',
  './core/scrollOptimizer.js',
  './data/sample-tours.js',
  './features/overview.js',
  './features/mountain.js',
  './features/sports.js',
  './features/map.js',
  './features/map/mapMercator.js',
  './features/map/mapStores.js',
  './features/map/mapCanvas.js',
  './features/map/mapCanvas.worker.js',
  './features/map/mapTimeline.js',
  './features/map/mapHud.js',
  './features/mapSolar.js',
  './features/search.js',
  './features/favorites.js',
  './features/networks.js',
  './features/verificationUI.js',
  './features/bentoSheets.js',
  './features/pullToRefresh.js',
  './features/notifications.js',
  './features/notification-store.js',
  './manifest.json',
  './logo.png',
  './apple-touch-icon.png',
  './favicon.png',
  './icon-192.png',
  './icon-512.png',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png'
];

const CORE_PRECACHE_ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './version.json',
  './style.css',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
  './app.js',
  './core/viewportSync.js',
  './core/updaterBoot.js',
  './core/domUtils.js',
  './core/appUpdater.js',
  './manifest.json',
  './logo.png'
];

function appendBustParam(rawUrl, key, value) {
  try {
    const u = new URL(rawUrl, self.location.href);
    if (u.origin !== self.location.origin) return rawUrl;
    u.searchParams.set(key, value);
    return u.toString();
  } catch (_) {
    return rawUrl;
  }
}

async function putTileCacheWithQuota(cacheName, maxTiles, req, res) {
  try {
    if (!res || res.type === 'opaque') return; // Verhindert Browser-Quota-Padding durch opaque Responses
    const cache = await caches.open(cacheName);
    let storedRes = res;
    if (res && (res.type === 'basic' || res.type === 'cors')) {
      const buf = await res.clone().arrayBuffer();
      const headers = new Headers(res.headers);
      headers.delete('content-encoding');
      headers.delete('content-length');
      headers.delete('transfer-encoding');
      headers.set('content-length', String(buf.byteLength));
      headers.set('x-bw-cached-at', String(Date.now()));
      storedRes = new Response(buf, {
        status: res.status,
        statusText: res.statusText,
        headers
      });
    }
    await cache.put(req, storedRes);
    const keys = await cache.keys();
    if (keys.length > maxTiles) {
      const deleteCount = keys.length - maxTiles;
      for (let i = 0; i < deleteCount; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch (_) { }
}

function isTileFresh(res, ttlMs, requireHeader = false) {
  if (!res) return false;
  const cachedAt = Number(res.headers && res.headers.get('x-bw-cached-at'));
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) return !requireHeader;
  return (Date.now() - cachedAt) < ttlMs;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 4500) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, ctrl ? { ...opts, signal: ctrl.signal } : opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function precacheAssetList(urls) {
  const cache = await caches.open(CACHE_NAME);
  for (let i = 0; i < urls.length; i += 4) {
    const chunk = urls.slice(i, i + 4);
    await Promise.allSettled(
      chunk.map(async (asset) => {
        try {
          const isLocal = !asset.startsWith('http');
          const fetchUrl = isLocal ? appendBustParam(asset, '_sw', activeBustToken) : asset;
          const reqInit = isLocal ? { cache: 'no-store' } : {};
          const res = await fetchWithTimeout(fetchUrl, reqInit, 4500);
          if (res && res.status === 200) {
            await cache.put(asset, res);
            return;
          }
        } catch (err) {
          console.warn('[ServiceWorker] Precache Notice:', asset, err);
        }
        // Rettung aus vorhandenem Cache falls Update bei schlechtem Empfang erfolgt
        try {
          const legacyCached = await caches.match(asset, { ignoreSearch: true });
          if (legacyCached && legacyCached.status === 200) {
            await cache.put(asset, legacyCached.clone());
          }
        } catch (_) { }
      })
    );
  }
}

function createOfflineFallbackPageResponse() {
  const html = `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#0b1329">
  <title>Best Weather – Aktuell keine Verbindung</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: max(24px, env(safe-area-inset-top, 24px)) 20px max(24px, env(safe-area-inset-bottom, 24px));
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
      color: #f8fafc;
      background: radial-gradient(circle at 50% 0%, rgba(56, 189, 248, 0.18), transparent 55%),
                  linear-gradient(180deg, #0b1329 0%, #0f1c2e 55%, #09111e 100%);
    }
    .offline-card {
      width: 100%;
      max-width: 420px;
      padding: 30px 24px;
      border-radius: 26px;
      background: rgba(15, 23, 42, 0.82);
      border: 1px solid rgba(148, 163, 184, 0.24);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08);
      backdrop-filter: blur(22px);
      -webkit-backdrop-filter: blur(22px);
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
    }
    .offline-icon {
      width: 64px;
      height: 64px;
      border-radius: 20px;
      display: grid;
      place-items: center;
      font-size: 32px;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.35);
      box-shadow: 0 8px 24px rgba(56, 189, 248, 0.18);
    }
    .offline-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 12px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.2px;
      color: #fde68a;
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.35);
    }
    h1 {
      font-size: 20px;
      line-height: 1.28;
      font-weight: 750;
      color: #ffffff;
    }
    p {
      font-size: 14px;
      line-height: 1.5;
      color: #cbd5e1;
      max-width: 34ch;
    }
    .offline-btn {
      margin-top: 6px;
      width: 100%;
      padding: 13px 18px;
      border: none;
      border-radius: 14px;
      font-family: inherit;
      font-size: 15px;
      font-weight: 700;
      color: #ffffff;
      background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%);
      box-shadow: 0 8px 20px rgba(37, 99, 235, 0.35);
      cursor: pointer;
    }
    .offline-btn:active { transform: scale(0.98); }
    .offline-hint {
      font-size: 12px;
      color: #94a3b8;
    }
  </style>
</head>
<body>
  <main class="offline-card" role="alert">
    <div class="offline-icon" aria-hidden="true">📡</div>
    <span class="offline-pill">Schlechter Empfang oder Offline</span>
    <h1>Aktuell können die Daten nicht geladen werden</h1>
    <p>Die Verbindung ist momentan zu schwach oder unterbrochen. Bitte prüfe dein Netz und versuche es erneut.</p>
    <button type="button" class="offline-btn" onclick="window.location.reload()">🔄 Erneut laden</button>
    <div class="offline-hint" id="offline-auto-hint">Lädt automatisch neu, sobald wieder Empfang besteht.</div>
  </main>
  <script>
    window.addEventListener('online', function () {
      var hint = document.getElementById('offline-auto-hint');
      if (hint) hint.textContent = 'Empfang wiederhergestellt – lade App neu...';
      window.location.reload();
    });
  </script>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function precacheFreshAssets() {
  await precacheAssetList(Array.isArray(self.__BW_PRECACHE_MANIFEST) ? self.__BW_PRECACHE_MANIFEST : STATIC_ASSETS);
}

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.token) {
    activeBustToken = String(data.token);
  }
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (data.type === 'FORCE_REVALIDATE') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(
        keys
          .filter((k) => k !== STATIC_TILE_CACHE_NAME && k !== TERRARIUM_TILE_CACHE_NAME && k !== RADAR_TILE_CACHE_NAME && k !== API_CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
    );
  }
});

// 1. Install Event: Precache All Essential Assets silently without hijacking active clients
self.addEventListener('install', (event) => {
  event.waitUntil(precacheFreshAssets());
});

// 2. Activate Event: Clean Out Deprecated Caches, Claim Clients & Warm Remaining Cache
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== STATIC_TILE_CACHE_NAME && key !== TERRARIUM_TILE_CACHE_NAME && key !== RADAR_TILE_CACHE_NAME && key !== API_CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// 3. Fetch Event: Direct Origin Bypass on Cache-Busted Probes + Network-First Code/Markup
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method !== 'GET' && req.method !== 'HEAD') return;

  const isSameOrigin = url.origin === self.location.origin;

  // Explicit update-checker probes (_bw_cb=...) always bypass CacheStorage cleanly
  if (isSameOrigin && url.searchParams.has('_bw_cb')) {
    event.respondWith(fetch(new Request(req, { cache: 'no-store' })));
    return;
  }

  if (req.method !== 'GET') return;

  const isTerrariumTile =
    url.hostname.includes('elevation-tiles-prod.s3.amazonaws.com');

  const isStaticMapTile =
    url.hostname.includes('tile.openstreetmap.org') ||
    url.hostname.includes('tile.openstreetmap.fr') ||
    url.hostname.includes('opentopomap.org') ||
    url.hostname.includes('arcgisonline.com');

  const isRadarTile =
    url.hostname.includes('rainviewer.com') && !url.pathname.endsWith('.json');

  const isMeteorologicalAPI =
    url.hostname.includes('open-meteo.com') ||
    (url.hostname.includes('rainviewer.com') && url.pathname.endsWith('.json'));

  // A0. Live-Connectivity-Probe (?netcheck=...): Niemals aus SW-Cache beantworten!
  if (isSameOrigin && url.searchParams.has('netcheck')) {
    event.respondWith(
      fetch(req, { cache: 'no-store' }).catch(() => new Response('', { status: 503, statusText: 'Offline' }))
    );
    return;
  }

  // A1a-Terrarium. Höhenkacheln separat & streng begrenzt (max 36 Tiles ~8MB statt hunderte MB)
  if (isTerrariumTile) {
    event.respondWith(
      caches.open(TERRARIUM_TILE_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached && isTileFresh(cached, STATIC_TILE_TTL_MS)) {
          return cached;
        }
        const netPromise = fetch(req).then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            event.waitUntil(putTileCacheWithQuota(TERRARIUM_TILE_CACHE_NAME, MAX_TERRARIUM_TILES, req, networkRes.clone()));
          }
          return networkRes;
        }).catch(() => cached || new Response(null, { status: 504, statusText: 'Offline Terrarium Tile Not Cached' }));

        if (cached) {
          event.waitUntil(netPromise);
          return cached;
        }
        return netPromise;
      })
    );
    return;
  }

  // A1a. Static Basemap Tiles: Cache-First / Stale-While-Revalidate (14d TTL, max 150 Tiles)
  if (isStaticMapTile) {
    event.respondWith(
      caches.open(STATIC_TILE_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached && isTileFresh(cached, STATIC_TILE_TTL_MS)) {
          return cached;
        }
        const netPromise = fetch(req).then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            event.waitUntil(putTileCacheWithQuota(STATIC_TILE_CACHE_NAME, MAX_STATIC_TILES, req, networkRes.clone()));
          }
          return networkRes;
        }).catch(() => cached || new Response(null, { status: 504, statusText: 'Offline Static Tile Not Cached' }));

        if (cached) {
          event.waitUntil(netPromise);
          return cached;
        }
        return netPromise;
      })
    );
    return;
  }

  // A1b. Ephemeral Radar Tiles: Network-First with Short TTL Separate Quota (never evicts basemaps)
  if (isRadarTile) {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            event.waitUntil(putTileCacheWithQuota(RADAR_TILE_CACHE_NAME, MAX_RADAR_TILES, req, networkRes.clone()));
          }
          return networkRes;
        })
        .catch(async () => {
          const cache = await caches.open(RADAR_TILE_CACHE_NAME);
          const cached = await cache.match(req, { ignoreSearch: true });
          if (cached && isTileFresh(cached, RADAR_TILE_TTL_MS)) return cached;
          return cached || new Response(null, { status: 504, statusText: 'Offline Radar Tile Not Cached' });
        })
    );
    return;
  }

  // A2. Meteorological APIs: Fast-Race Network (max 2.5s) mit TTL-geprüftem Cache-Fallback & 404/500-Schutz
  if (isMeteorologicalAPI) {
    const isForced = url.searchParams.has('forceRefresh') || url.searchParams.has('_bw_cb');
    const raceApi = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('SW_API_TIMEOUT_FAST_RACE'));
        }
      }, 2500);

      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            event.waitUntil(putTileCacheWithQuota(API_CACHE_NAME, MAX_API_ENTRIES, req, networkRes.clone()));
          }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            if (networkRes && (networkRes.ok || networkRes.status === 429)) {
              resolve(networkRes);
            } else {
              const err = new Error(`SW_API_BAD_STATUS_${networkRes ? networkRes.status : 'ERR'}`);
              err.response = networkRes;
              reject(err);
            }
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        });
    });

    event.respondWith(
      raceApi.catch(async (raceErr) => {
        if (!isForced) {
          const apiCache = await caches.open(API_CACHE_NAME);
          const cached = (await apiCache.match(req)) || (await caches.match(req));
          if (cached && isTileFresh(cached, API_CACHE_TTL_MS, true)) {
            return cached;
          }
        }
        if (raceErr && raceErr.response) return raceErr.response;
        return new Response(JSON.stringify({ offline: true, error: 'Offline im Alpingebiet (Kein Netzempfang)' }), {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    return;
  }

  // B. Same-Origin App Shell, HTML, JS & CSS: Fast-Race Network (max 1.2s) mit Instant-Cache-Fallback
  const isCodeOrMarkup = isSameOrigin && (
    req.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.json')
  );

  if (isCodeOrMarkup) {
    const bustUrl = appendBustParam(req.url, '_sw', activeBustToken);
    const networkFetchPromise = fetch(bustUrl, { cache: 'no-store' }).then((networkRes) => {
      if (networkRes && networkRes.status === 200) {
        const clone = networkRes.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)));
        return networkRes;
      }
      const err = new Error(`SW_HTTP_${networkRes ? networkRes.status : 'NET'}`);
      err.response = networkRes;
      throw err;
    });

    // Fast-Race Promise: Max. 1200ms Timeout bei instabilem Netz / Funkloch wenn Cache existiert
    const raceNetwork = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('SW_NETWORK_TIMEOUT_FAST_RACE'));
        }
      }, 1200);

      networkFetchPromise
        .then((networkRes) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(networkRes);
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        });
    });

    event.respondWith(
      raceNetwork.catch(async (raceErr) => {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const indexFallback = await caches.match('./index.html', { ignoreSearch: true });
          if (indexFallback) return indexFallback;
        }
        // Kein Cache vorhanden: Bei bloßem 1.2s-Timeout langsamen Empfang bis 6.5s abwarten statt voreilig abzubrechen
        if (raceErr && raceErr.message === 'SW_NETWORK_TIMEOUT_FAST_RACE') {
          try {
            const slowRes = await Promise.race([
              networkFetchPromise,
              new Promise((_, rej) => setTimeout(() => rej(new Error('SW_SLOW_NETWORK_TIMEOUT')), 6500))
            ]);
            if (slowRes) return slowRes;
          } catch (slowErr) {
            if (slowErr && slowErr.response) return slowErr.response;
          }
        } else if (raceErr && raceErr.response) {
          return raceErr.response;
        }
        const acceptsHtml = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/' || url.pathname.endsWith('/') || (req.headers.get('accept') || '').includes('text/html');
        if (acceptsHtml) {
          return createOfflineFallbackPageResponse();
        }
        return new Response('', { status: 503, statusText: 'Service Unavailable' });
      })
    );
    return;
  }

  // C. Cross-Origin-APIs niemals mit ignoreSearch:true abfangen (verhindert z. B. identische BigDataCloud-PLZ für alle Orte)
  if (!isSameOrigin) {
    return;
  }

  // D. Same-Origin statische Medien, Icons & Assets: Stale-While-Revalidate
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cachedRes) => {
      const fetchPromise = fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)));
            return networkRes;
          }
          if (cachedRes) return cachedRes;
          return networkRes;
        })
        .catch(async () => {
          if (cachedRes) return cachedRes;
          if (req.destination === 'image' || url.pathname.endsWith('.png') || url.pathname.endsWith('.jpg') || url.pathname.endsWith('.ico')) {
            const imgFallback = await caches.match('./apple-touch-icon.png', { ignoreSearch: true });
            if (imgFallback) return imgFallback;
          }
          if (req.mode === 'navigate') {
            return createOfflineFallbackPageResponse();
          }
          return new Response('', { status: 503, statusText: 'Service Unavailable' });
        });

      return cachedRes || fetchPromise;
    })
  );
});

// =============================================================================
// NATIVE PUSH NOTIFICATION STORAGE (IndexedDB 24h Retention in Service Worker)
// =============================================================================
const NOTIF_IDB_NAME = 'best-weather-db';
const NOTIF_IDB_STORE = 'notifications';
const NOTIF_RETENTION_MS = 24 * 60 * 60 * 1000;
let _swNotifDbPromise = null;

function getSwNotifDB() {
  if (_swNotifDbPromise) return _swNotifDbPromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  _swNotifDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(NOTIF_IDB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(NOTIF_IDB_STORE)) {
          const store = db.createObjectStore(NOTIF_IDB_STORE, { keyPath: 'id' });
          store.createIndex('timestamp', 'timestamp', { unique: false });
          store.createIndex('read', 'read', { unique: false });
        }
      };
      req.onsuccess = (e) => {
        const db = e.target.result;
        db.onversionchange = () => {
          try { db.close(); } catch (_) {}
          _swNotifDbPromise = null;
        };
        db.onclose = () => {
          _swNotifDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        _swNotifDbPromise = null;
        resolve(null);
      };
    } catch (_) {
      _swNotifDbPromise = null;
      resolve(null);
    }
  });
  return _swNotifDbPromise;
}

async function getNotifFromIndexedDB(id) {
  if (!id) return null;
  const db = await getSwNotifDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(NOTIF_IDB_STORE)) return resolve(null);
      const tx = db.transaction([NOTIF_IDB_STORE], 'readonly');
      const store = tx.objectStore(NOTIF_IDB_STORE);
      const getReq = store.get(id);
      getReq.onsuccess = () => resolve(getReq.result || null);
      getReq.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function saveNotifToIndexedDB(record) {
  const db = await getSwNotifDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([NOTIF_IDB_STORE], 'readwrite');
      const store = tx.objectStore(NOTIF_IDB_STORE);
      const getReq = store.get(record.id);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (existing && existing.read) {
          record.read = true;
        }
        store.put(record);
      };
      getReq.onerror = () => {
        store.put(record);
      };
      const index = store.index('timestamp');
      const cutoff = Date.now() - NOTIF_RETENTION_MS;
      const range = IDBKeyRange.upperBound(cutoff);
      const curReq = index.openCursor(range);
      curReq.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

async function markNotifReadInIndexedDB(id) {
  if (!id) return;
  const db = await getSwNotifDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([NOTIF_IDB_STORE], 'readwrite');
      const store = tx.objectStore(NOTIF_IDB_STORE);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const item = getReq.result;
        if (item) {
          item.read = true;
          store.put(item);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

// =============================================================================
// NATIVE WEB PUSH NOTIFICATIONS (iOS 16.4+ APNs & macOS Notification Center)
// =============================================================================

const ALPINE_IDB_NAME = 'BestWeatherAlpineDB';

async function readAlpineMetaFromIDB(key) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(ALPINE_IDB_NAME);
      let abortedUpgrade = false;
      req.onupgradeneeded = () => {
        abortedUpgrade = true;
        try { req.transaction?.abort(); } catch (_) {}
      };
      req.onsuccess = () => {
        const db = req.result;
        if (abortedUpgrade || !db.objectStoreNames.contains('meta')) {
          try { db.close(); } catch (_) {}
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(['meta'], 'readonly');
          const g = tx.objectStore('meta').get(key);
          const closeDb = () => { try { db.close(); } catch (_) {} };
          tx.oncomplete = closeDb;
          tx.onabort = closeDb;
          tx.onerror = closeDb;
          g.onsuccess = () => resolve(g.result ? g.result.value : null);
          g.onerror = () => resolve(null);
        } catch (_) {
          try { db.close(); } catch (_) {}
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

function swHaversineKm(lat1, lon1, lat2, lon2) {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return 0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const SW_WMO_LABELS = {
  0: 'Klarer Himmel', 1: 'Überwiegend klar', 2: 'Teilweise bewölkt', 3: 'Bedeckt',
  45: 'Nebel', 48: 'Raureifnebel', 51: 'Leichter Nieselregen', 53: 'Mäßiger Nieselregen',
  55: 'Dichter Nieselregen', 61: 'Leichter Regen', 63: 'Mäßiger Regen', 65: 'Starker Regen',
  71: 'Leichter Schnee', 73: 'Mäßiger Schneefall', 75: 'Starker Schneefall',
  80: 'Regenschauer', 81: 'Mäßige Regenschauer', 82: 'Heftige Regenschauer',
  85: 'Schneeschauer', 86: 'Starke Schneeschauer', 95: 'Gewitter', 96: 'Gewitter mit Hagel', 99: 'Schweres Unwetter'
};

async function refreshBriefingIfNewerLocalGps(payload, notifRecord, notificationOptions) {
  try {
    const [localGps, mode] = await Promise.race([
      Promise.all([
        readAlpineMetaFromIDB('best_weather_last_gps'),
        readAlpineMetaFromIDB('bw_push_location_mode')
      ]),
      new Promise((res) => setTimeout(() => res([null, null]), 400))
    ]);

    if (mode === 'fixed' || payload.data?.locationMode === 'fixed') return;
    if (!localGps || !Number.isFinite(Number(localGps.lat)) || !Number.isFinite(Number(localGps.lon))) return;

    const payloadSyncedAt = Number(payload.data?.syncedAt) || 0;
    const localUpdatedAt = Number(localGps.updatedAt) || 0;
    if (localUpdatedAt <= payloadSyncedAt) return;

    const srvLoc = payload.data?.location;
    if (srvLoc && Number.isFinite(Number(srvLoc.lat)) && Number.isFinite(Number(srvLoc.lon))) {
      const dist = swHaversineKm(Number(srvLoc.lat), Number(srvLoc.lon), Number(localGps.lat), Number(localGps.lon));
      if (dist < 3.0) return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2400);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${localGps.lat}&longitude=${localGps.lon}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,sunshine_duration,precipitation_probability_max&timezone=auto&forecast_days=1`;
    let res;
    try {
      res = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) return;

    const w = await res.json();
    const d = w.daily || {};
    const c = w.current || {};
    const code = d.weather_code?.[0] ?? c.weather_code ?? 0;
    const desc = SW_WMO_LABELS[code] || 'Wechselhaft';
    const minT = Math.round(d.temperature_2m_min?.[0] ?? c.temperature_2m ?? 0);
    const maxT = Math.round(d.temperature_2m_max?.[0] ?? c.temperature_2m ?? 5);
    const sunH = Math.round(((Number(d.sunshine_duration?.[0] || 0)) / 3600) * 10) / 10;
    const pop = Math.round(Number(d.precipitation_probability_max?.[0] || 0));
    const locName = localGps.name || 'Mein Standort';

    notifRecord.title = `📊 Täglicher Bericht — ${locName}`;
    notifRecord.body = `${desc} • ${minT}° bis ${maxT}°C • ${sunH >= 4 ? `☀️ ${sunH}h Sonne` : (sunH >= 1 ? `⛅ ${sunH}h Sonne` : '☁️ Kaum Sonne')}\n💧 ${pop}% Regenrisiko • Aktualisiert für deinen Standort`;
    notifRecord.data.location = {
      name: locName,
      lat: Number(localGps.lat),
      lon: Number(localGps.lon),
      elevation: Number(localGps.elevation) || Math.round(Number(w.elevation) || 500)
    };
    notificationOptions.body = notifRecord.body;
    notificationOptions.data = notifRecord.data;
  } catch (_) {}
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (_) {
      try {
        payload = { title: 'Best Weather', body: event.data.text() };
      } catch (_) {
        payload = { title: 'Best Weather', body: 'Neue Wetteraktualisierung' };
      }
    }
  } else {
    payload = { title: 'Best Weather', body: 'Wetteraktualisierung verfügbar' };
  }

  const title = String(payload.title || 'Best Weather');
  const body = String(payload.body || 'Neue Wetterdaten verfügbar');
  const tag = String(payload.tag || 'best-weather-alert');
  const notifType = payload.type || payload.data?.type || (tag.includes('briefing') ? 'briefing' : tag.includes('storm') ? 'storm' : tag.includes('frost') ? 'frost' : tag.includes('extreme') ? 'extreme' : 'alert');
  const isBriefing = notifType === 'briefing' || tag.includes('briefing');
  const hasSemanticTag = Boolean(tag && tag !== 'best-weather-alert');
  const notifId = payload.id || (hasSemanticTag ? tag : `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

  // Prüfe Plattform: iOS WebKit nutzt für Web-Clip-PWA-Benachrichtigungen automatisch das Homescreen-Icon.
  // Das Übergeben von externen/relativen Bild-URLs während des Reconnect-Fensters aus dem Flugmodus
  // kann dazu führen, dass WebKit die Anzeige abbricht, wenn der Netzwerk-Stack noch initialisiert.
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const baseUrl = self.registration?.scope || self.location?.origin || '';
  const iconUrl = (!isIOS && payload.icon)
    ? (payload.icon.startsWith('http') ? payload.icon : (baseUrl ? new URL(payload.icon, baseUrl).href : payload.icon))
    : (!isIOS ? (baseUrl ? new URL('icon-192.png', baseUrl).href : './icon-192.png') : undefined);
  const badgeUrl = (!isIOS && payload.badge)
    ? (payload.badge.startsWith('http') ? payload.badge : (baseUrl ? new URL(payload.badge, baseUrl).href : payload.badge))
    : (!isIOS ? (baseUrl ? new URL('favicon.png', baseUrl).href : './favicon.png') : undefined);

  const notifRecord = {
    id: notifId,
    title,
    body,
    icon: iconUrl || './icon-192.png',
    badge: badgeUrl || './favicon.png',
    tag,
    type: notifType,
    data: {
      url: payload.data?.url || './',
      tab: payload.data?.tab || 'tab-overview',
      id: notifId,
      ...payload.data
    },
    timestamp: Date.now(),
    read: false
  };

  // 100% robuste iOS WebKit- & APNs-kompatible NotificationOptions:
  // - tag: notifId garantiert, dass iOS Notification Center JEDE Meldung mind. 24h vorhält und NIE überschreibt
  // - renotify: true weckt das Display und signalisiert aktiv
  // - Keine actions auf iOS (iOS WebKit unterstützt keine Web Clip Action-Buttons)
  const notificationOptions = {
    body,
    tag: notifId,
    renotify: true,
    data: notifRecord.data
  };

  if (iconUrl) notificationOptions.icon = iconUrl;
  if (badgeUrl) notificationOptions.badge = badgeUrl;

  // Actions NUR hinzufügen, wenn die Plattform dies nach W3C-Standard unterstützt (Notification.maxActions > 0)
  // Auf iOS WebKit ist Notification.maxActions === 0!
  if (typeof Notification !== 'undefined' && Notification.maxActions && Notification.maxActions > 0) {
    if (Array.isArray(payload.actions) && payload.actions.length > 0) {
      notificationOptions.actions = payload.actions.slice(0, Notification.maxActions);
    }
  }

  // Wichtig für Apple APNs / iOS: showNotification() MUSS zuverlässig und sofort auflösen,
  // unabhängig von IndexedDB-Locks beim Reconnect
  event.waitUntil(
    (async () => {
      // 1. iOS WebKit userVisibleOnly:true Garantie — jedes Push-Event MUSS showNotification() aufrufen!
      // Bei bereits vorhandenem Duplikat (gleicher Tag / gelesener Bericht) werden renotify & Ton stummgeschaltet.
      let existingRecord = null;
      if (hasSemanticTag || isBriefing) {
        try {
          existingRecord = await getNotifFromIndexedDB(notifId);
        } catch (_) { }
      }
      const isDuplicateDelivery = Boolean(
        existingRecord &&
        ((isBriefing && existingRecord.read) ||
         (existingRecord.title === title && existingRecord.body === body && (Date.now() - (existingRecord.timestamp || 0)) < 6 * 60 * 60 * 1000))
      );
      if (isDuplicateDelivery) {
        notificationOptions.renotify = false;
        notificationOptions.silent = true;
        notifRecord.read = Boolean(existingRecord.read);
      } else if (isBriefing) {
        await refreshBriefingIfNewerLocalGps(payload, notifRecord, notificationOptions);
      }

      // 2. ZUERST sofortige Anzeige im Sperrbildschirm & Notification Center
      try {
        await self.registration.showNotification(notifRecord.title, notificationOptions);
      } catch (err) {
        console.warn('showNotification mit primären Optionen fehlgeschlagen, starte ultra-minimalen Fallback:', err);
        try {
          await self.registration.showNotification(notifRecord.title, {
            body: notifRecord.body,
            tag: notifId,
            renotify: true,
            data: notificationOptions.data
          });
        } catch (_) { }
      }

      // 2. Parallel in IndexedDB für In-App Feed speichern & iOS App Badge setzen
      try {
        await saveNotifToIndexedDB(notifRecord);
      } catch (err) {
        console.warn('saveNotifToIndexedDB failed:', err);
      }

      if (typeof navigator !== 'undefined' && 'setAppBadge' in navigator) {
        navigator.setAppBadge().catch(() => { });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'dismiss') {
    return;
  }

  const notifData = event.notification.data || {};
  const notifId = notifData.id || '';
  const targetTab = notifData.tab || 'tab-overview';
  const targetUrl = notifData.url || './index.html';

  if (notifId) {
    event.waitUntil(markNotifReadInIndexedDB(notifId));
  }

  if (typeof navigator !== 'undefined' && 'clearAppBadge' in navigator) {
    navigator.clearAppBadge().catch(() => { });
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // Prüfen, ob bereits ein Best Weather Tab/PWA-Fenster offen ist
      for (const client of windowClients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'NOTIFICATION_OPENED',
            tab: targetTab,
            notifId: notifId,
            data: notifData
          });
          return client.focus();
        }
      }
      // Wenn noch kein Fenster offen ist, Standalone-PWA mit Scope- & Same-Origin-validiertem Deep-Link öffnen
      if (clients.openWindow) {
        const scopeBase = (self.registration && self.registration.scope) ? self.registration.scope : self.location.href;
        let safeUrl;
        try {
          safeUrl = new URL(targetUrl, scopeBase);
          if (safeUrl.origin !== self.location.origin || (safeUrl.protocol !== 'https:' && safeUrl.protocol !== 'http:')) {
            safeUrl = new URL('./index.html', scopeBase);
          }
        } catch (_) {
          safeUrl = new URL('./index.html', scopeBase);
        }
        safeUrl.searchParams.set('openNotif', '1');
        safeUrl.searchParams.set('tab', targetTab);
        if (notifData.overlay) safeUrl.searchParams.set('overlay', String(notifData.overlay));
        if (notifId) safeUrl.searchParams.set('notifId', String(notifId));
        return clients.openWindow(safeUrl.href);
      }
    })
  );
});

self.addEventListener('notificationclose', (event) => {
  // Verworfen
});

