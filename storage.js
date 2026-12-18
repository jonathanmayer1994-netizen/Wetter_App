/**
 * BEST WEATHER — IndexedDB Alpine Storage Engine (Task 7a)
 * Features Debounced Write Queue, separation of static GPX text vs. dynamic timeline,
 * and high-capacity offline storage with graceful fallback.
 */

import { calculateHaversineDistanceKm } from './core/domUtils.js';
import { CACHE_CONFIG } from './core/cacheConfig.js';

const DB_NAME = 'BestWeatherAlpineDB';
const DB_VERSION = 5;

let dbPromise = null;
let debouncedTourTimer = null;
let pendingTourSave = null;
let pendingResolvers = [];

function getDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbPromise = null;
      return reject(new Error('IndexedDB not supported'));
    }

    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const tx = e.target.transaction;
      if (!db.objectStoreNames.contains('tours')) {
        db.createObjectStore('tours', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('gpx_raw')) {
        db.createObjectStore('gpx_raw', { keyPath: 'id' });
      }
      let weatherStore;
      if (!db.objectStoreNames.contains('weather')) {
        weatherStore = db.createObjectStore('weather', { keyPath: 'id' });
      } else {
        weatherStore = tx.objectStore('weather');
      }
      if (weatherStore && !weatherStore.indexNames.contains('timestamp')) {
        weatherStore.createIndex('timestamp', 'timestamp', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('device_favorites')) {
        db.createObjectStore('device_favorites', { keyPath: 'deviceId' });
      }
      let tileStore;
      if (!db.objectStoreNames.contains('map_tiles')) {
        tileStore = db.createObjectStore('map_tiles', { keyPath: 'key' });
      } else {
        tileStore = tx.objectStore('map_tiles');
      }
      if (tileStore && !tileStore.indexNames.contains('timestamp')) {
        tileStore.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };

    req.onblocked = () => {
      dbPromise = null;
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => {
        try { db.close(); } catch (_) {}
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null; // Rejection nicht permanent cachen
      reject(req.error);
    };
  });

  return dbPromise;
}

const OFFLINE_TTL_KEY = 'best_weather_offline_ttl_hours';
const ALLOWED_OFFLINE_TTL_HOURS = [24, 48, 168];

function getOfflineRetentionHours() {
  try {
    const raw = Number(localStorage.getItem(OFFLINE_TTL_KEY));
    if (ALLOWED_OFFLINE_TTL_HOURS.includes(raw)) return raw;
  } catch (_) {}
  return 24;
}

function setOfflineRetentionHours(hours) {
  const num = Number(hours);
  const valid = ALLOWED_OFFLINE_TTL_HOURS.includes(num) ? num : 24;
  try { localStorage.setItem(OFFLINE_TTL_KEY, String(valid)); } catch (_) {}
  return valid;
}

function getTodayLocalDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isWeatherCacheValidForToday(entry, maxAgeMs = null, allowStaleOffline = false) {
  if (!entry || !entry.weatherData) return false;
  const effectiveMaxMs = Number.isFinite(maxAgeMs)
    ? maxAgeMs
    : (allowStaleOffline ? 7 * 24 * 60 * 60 * 1000 : getOfflineRetentionHours() * 60 * 60 * 1000);
  const ts = Number(entry.timestamp) || 0;
  if (ts > 0 && (Date.now() - ts) > effectiveMaxMs) return false;
  const times = entry.weatherData?.daily?.time;
  if (Array.isArray(times) && times.length > 0) {
    const todayKey = getTodayLocalDateKey();
    const lastKey = String(times[times.length - 1] || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(lastKey) && lastKey < todayKey) {
      return false;
    }
  }
  return true;
}

export const AlpineStorage = {
  /**
   * Debounced Queue zum Speichern einer Tour (verhindert I/O-Spikes und Promise-Leaks)
   */
  queueSaveTour(tour, delayMs = 600) {
    pendingTourSave = tour;
    if (debouncedTourTimer) clearTimeout(debouncedTourTimer);

    return new Promise((resolve) => {
      pendingResolvers.push(resolve);

      debouncedTourTimer = setTimeout(async () => {
        debouncedTourTimer = null;
        const resolvers = [...pendingResolvers];
        pendingResolvers = [];

        try {
          if (pendingTourSave) {
            const res = await this.saveTour(pendingTourSave);
            pendingTourSave = null;
            resolvers.forEach((r) => r(res));
          } else {
            resolvers.forEach((r) => r(true));
          }
        } catch (err) {
          resolvers.forEach((r) => r(false));
        }
      }, delayMs);
    });
  },

  /**
   * Speichert eine GPX-Tour sicher mit Trennung von Roh-XML und dynamischer Timeline
   */
  async saveTour(tour) {
    const tourId = tour.id || 'current_tour';

    // 1. Wenn Roh-XML vorhanden ist, separat in 'gpx_raw' ablegen (nur 1x nötig)
    if (tour.gpxXml) {
      try {
        const db = await getDB();
        await new Promise((res) => {
          const tx = db.transaction('gpx_raw', 'readwrite');
          tx.objectStore('gpx_raw').put({ id: tourId, xml: tour.gpxXml, timestamp: Date.now() });
          tx.oncomplete = () => res(true);
          tx.onerror = () => res(false);
        });
      } catch (_) {}
    }

    // 2. Schlankes Tour-Objekt (ohne redundanten Riesenstring) in 'tours' ablegen
    const lightweightTour = {
      ...tour,
      id: tourId,
      gpxXml: null, // abgetrennt für blitzschnelle Schreiboperationen
      hasRawGpx: Boolean(tour.gpxXml)
    };

    try {
      const db = await getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('tours', 'readwrite');
        const store = tx.objectStore('tours');
        store.put(lightweightTour);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      // Fallback auf LocalStorage mit Quota-Schutz
      try {
        const key = `tour_${tourId}`;
        const miniTour = {
          ...lightweightTour,
          parsedGPX: tour.parsedGPX ? { ...tour.parsedGPX, points: (tour.parsedGPX.points || []).slice(0, 100) } : null
        };
        localStorage.setItem(key, JSON.stringify(miniTour));
      } catch (lsErr) {
        console.warn('Storage Fallback Quota Error:', lsErr);
      }
      return false;
    }
  },

  /**
   * Lädt eine Tour aus IndexedDB und führt Roh-XML und Timeline wieder zusammen
   */
  async getTour(id = 'current_tour') {
    try {
      const db = await getDB();
      const tour = await new Promise((resolve, reject) => {
        const tx = db.transaction('tours', 'readonly');
        const store = tx.objectStore('tours');
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });

      if (!tour) return null;

      // Roh-XML bei Bedarf nachladen
      if (!tour.gpxXml) {
        try {
          const rawEntry = await new Promise((res) => {
            const tx = db.transaction('gpx_raw', 'readonly');
            const req = tx.objectStore('gpx_raw').get(id);
            req.onsuccess = () => res(req.result || null);
            req.onerror = () => res(null);
          });
          if (rawEntry && rawEntry.xml) {
            tour.gpxXml = rawEntry.xml;
          }
        } catch (_) {}
      }

      return tour;
    } catch (e) {
      try {
        const raw = localStorage.getItem(`tour_${id}`);
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    }
  },

  /**
   * Speichert Wetterdaten für Offline-Nutzung
   */
  async saveWeatherCache(loc, weatherData, microData, extras = {}) {
    const payload = {
      id: `${loc.lat.toFixed(3)}_${loc.lon.toFixed(3)}`,
      locName: loc.name,
      loc,
      weatherData,
      microData,
      ...(extras && extras.multiModel ? { multiModel: extras.multiModel } : {}),
      ...(extras && extras.airQuality ? { airQuality: extras.airQuality } : {}),
      ...(extras && extras.actualVerification ? { actualVerification: extras.actualVerification } : {}),
      timestamp: Date.now()
    };

    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persisted?.().then(p => (!p ? navigator.storage.persist() : true)).catch(() => {});
    }

    try {
      const db = await getDB();
      return new Promise((resolve) => {
        const tx = db.transaction('weather', 'readwrite');
        tx.objectStore('weather').put(payload);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (e) {
      try {
        localStorage.setItem('alpine_offline_weather', JSON.stringify({
          id: payload.id,
          locName: loc.name,
          timestamp: payload.timestamp,
          weatherData,
          microData
        }));
      } catch (err) {}
      return false;
    }
  },

  /**
   * Holt die gecachten Wetterdaten (bevorzugt passend zum Standort, niemals komplett abgelaufene Vergangenheits-Snapshots).
   * Bei strictMatch=true und gesetztem locKey werden bei Cache-Miss KEINE fremden Standorte zurückgegeben.
   */
  async getCachedWeather(locKey = null, { strictMatch = false } = {}) {
    const fallbackLocal = () => {
      try {
        const raw = localStorage.getItem('alpine_offline_weather');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!isWeatherCacheValidForToday(parsed)) {
          try { localStorage.removeItem('alpine_offline_weather'); } catch (_) {}
          return null;
        }
        if (strictMatch && locKey && parsed?.id && parsed.id !== locKey) {
          return null;
        }
        return parsed;
      } catch (err) {
        return null;
      }
    };

    try {
      const db = await getDB();
      return new Promise((resolve) => {
        const tx = db.transaction('weather', 'readwrite');
        const store = tx.objectStore('weather');
        if (locKey) {
          const req = store.get(locKey);
          req.onsuccess = () => {
            if (req.result) {
              const allowStale = typeof navigator !== 'undefined' && navigator.onLine === false;
              if (isWeatherCacheValidForToday(req.result, null, allowStale)) {
                resolve(req.result);
                return;
              }
              try { store.delete(req.result.id); } catch (_) {}
            }
            if (strictMatch) {
              resolve(fallbackLocal());
              return;
            }
            // Fallback: zeitlich neuesten GÜLTIGEN Eintrag wählen (ohne abgelaufene Altlasten)
            let newest = null;
            const cReq = store.openCursor();
            cReq.onsuccess = (ev) => {
              const cursor = ev.target.result;
              if (cursor) {
                const val = cursor.value;
                const allowStale = typeof navigator !== 'undefined' && navigator.onLine === false;
                if (!isWeatherCacheValidForToday(val, null, allowStale)) {
                  try { cursor.delete(); } catch (_) {}
                } else if (!newest || (val?.timestamp || 0) > (newest?.timestamp || 0)) {
                  newest = val;
                }
                cursor.continue();
              } else {
                resolve(newest || fallbackLocal());
              }
            };
            cReq.onerror = () => resolve(fallbackLocal());
          };
          req.onerror = () => resolve(fallbackLocal());
        } else {
          let newest = null;
          const allowStale = typeof navigator !== 'undefined' && navigator.onLine === false;
          const req = store.openCursor();
          req.onsuccess = (e) => {
            const cursor = e.target.result;
            if (cursor) {
              const val = cursor.value;
              if (!isWeatherCacheValidForToday(val, null, allowStale)) {
                try { cursor.delete(); } catch (_) {}
              } else if (!newest || (val?.timestamp || 0) > (newest?.timestamp || 0)) {
                newest = val;
              }
              cursor.continue();
            } else {
              resolve(newest || fallbackLocal());
            }
          };
          req.onerror = () => resolve(fallbackLocal());
        }
      });
    } catch (e) {
      return fallbackLocal();
    }
  },

  /**
   * Findet im Offline-Fall den räumlich nächsten gültigen Wetter-Snapshot (z. B. bei GPS-Wanderung am Berg)
   */
  async findNearestCachedWeather(lat, lon, maxKm = 25) {
    const targetLat = Number(lat);
    const targetLon = Number(lon);
    if (!Number.isFinite(targetLat) || !Number.isFinite(targetLon)) return null;
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('weather', 'readonly');
        const store = tx.objectStore('weather');
        const req = store.openCursor();
        let best = null;
        req.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            const val = cursor.value;
            const allowStale = typeof navigator !== 'undefined' && navigator.onLine === false;
            if (isWeatherCacheValidForToday(val, null, allowStale) && val.loc) {
              const vLat = Number(val.loc.lat ?? val.loc.latitude);
              const vLon = Number(val.loc.lon ?? val.loc.longitude);
              if (Number.isFinite(vLat) && Number.isFinite(vLon)) {
                const distKm = calculateHaversineDistanceKm(targetLat, targetLon, vLat, vLon);
                if (distKm <= maxKm && (!best || distKm < best.distanceKm)) {
                  best = { entry: val, distanceKm: distKm };
                }
              }
            }
            cursor.continue();
          } else {
            resolve(best);
          }
        };
        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  },

  /**
   * Liefert Inventar aller Offline-Wetterpakete inkl. Restlaufzeit & Stale-Status
   */
  async getOfflineCacheInventory() {
    const todayKey = getTodayLocalDateKey();
    const ttlMs = getOfflineRetentionHours() * 60 * 60 * 1000;
    const now = Date.now();
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('weather', 'readonly');
        const req = tx.objectStore('weather').openCursor();
        const items = [];
        req.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            const val = cursor.value;
            if (isWeatherCacheValidForToday(val, null, true)) {
              const dailyTimes = Array.isArray(val.weatherData?.daily?.time) ? val.weatherData.daily.time : [];
              const remainingDays = dailyTimes.filter(t => String(t).slice(0, 10) >= todayKey).length;
              const ts = Number(val.timestamp) || 0;
              const ageMs = ts > 0 ? Math.max(0, now - ts) : 0;
              const remainingMs = Math.max(0, ttlMs - ageMs);
              items.push({
                id: val.id,
                name: val.locName || val.loc?.name || val.id,
                loc: val.loc || null,
                timestamp: ts,
                remainingDays,
                isStale: ts > 0 && ageMs > ttlMs,
                remainingHours: Math.ceil(remainingMs / (60 * 60 * 1000)),
                expiresAt: ts > 0 ? ts + ttlMs : 0
              });
            }
            cursor.continue();
          } else {
            items.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
            resolve(items);
          }
        };
        req.onerror = () => resolve([]);
      });
    } catch (_) {
      return [];
    }
  },

  getOfflineRetentionHours,
  setOfflineRetentionHours,

  async clearOfflineWeatherCache() {
    try {
      ['alpine_offline_weather', 'alpine_offline_weather_data', 'alpine_offline_last_location', 'tour_current_tour', CACHE_CONFIG.httpL2IndexKey].forEach(k => {
        try { localStorage.removeItem(k); } catch (_) {}
      });
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('bw_http_cache_') || k.startsWith('bw_cache_') || k.startsWith('bw_l2_'))) {
          localStorage.removeItem(k);
        }
      }
      if (typeof window !== 'undefined' && typeof window.clearPersistentHttpCache === 'function') {
        window.clearPersistentHttpCache();
      }
    } catch (_) {}
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const stores = db.objectStoreNames.contains('map_tiles')
          ? ['weather', 'tours', 'gpx_raw', 'map_tiles']
          : ['weather', 'tours', 'gpx_raw'];
        const tx = db.transaction(stores, 'readwrite');
        stores.forEach((s) => tx.objectStore(s).clear());
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {
      return false;
    }
  },

  async measureOfflineDbBytes() {
    let total = 0;
    try {
      const db = await getDB();
      await new Promise((resolve) => {
        const stores = db.objectStoreNames.contains('map_tiles')
          ? ['weather', 'tours', 'gpx_raw', 'map_tiles']
          : ['weather', 'tours', 'gpx_raw'];
        const tx = db.transaction(stores, 'readonly');
        let pending = stores.length;
        const done = () => { if (--pending <= 0) resolve(); };
        stores.forEach((name) => {
          const req = tx.objectStore(name).openCursor();
          req.onsuccess = (e) => {
            const c = e.target.result;
            if (c) {
              try {
                if (name === 'map_tiles' && c.value && c.value.data) {
                  total += Number(c.value.size || c.value.data.byteLength || 0);
                } else {
                  const json = JSON.stringify(c.value);
                  total += typeof Blob !== 'undefined' ? new Blob([json]).size : json.length;
                }
              } catch (_) {}
              c.continue();
            } else {
              done();
            }
          };
          req.onerror = done;
        });
      });
    } catch (_) {}
    return total;
  },

  /**
   * Sicheres Setzen in LocalStorage
   */
  safeSetItem(key, value) {
    try {
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      return true;
    } catch (e) {
      console.warn(`LocalStorage write blocked (${key}):`, e);
      return false;
    }
  },

  /**
   * Sicheres Lesen aus LocalStorage
   */
  safeGetItem(key, defaultVal = null) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return defaultVal;
      try {
        return JSON.parse(raw);
      } catch (err) {
        return raw;
      }
    } catch (e) {
      return defaultVal;
    }
  },

  /**
   * Sicheres Löschen aus LocalStorage
   */
  safeRemoveItem(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (e) {
      console.warn(`LocalStorage remove blocked (${key}):`, e);
      return false;
    }
  },

  /**
   * Persistiert Metadaten zusätzlich in IndexedDB (überlebt Safari/PWA Session-Resets)
   */
  async setMeta(key, value) {
    this.safeSetItem(key, value);
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({ key, value, timestamp: Date.now() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {
      return false;
    }
  },

  async getMeta(key, defaultVal = null) {
    const lsVal = this.safeGetItem(key, null);
    if (lsVal !== null) return lsVal;
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get(key);
        req.onsuccess = () => {
          const val = (req.result && req.result.value !== undefined) ? req.result.value : defaultVal;
          if (val !== null && val !== undefined) this.safeSetItem(key, val);
          resolve(val);
        };
        req.onerror = () => resolve(defaultVal);
      });
    } catch (_) {
      return defaultVal;
    }
  },

  /**
   * Liefert die stabile, anonyme Geräte-UUID (RFC 4122 v4).
   * Doppelwandig in LocalStorage & IndexedDB (meta) gesichert – übersteht PWA-Updates & Cache-Busting.
   */
  async hydrateDeviceUuidFromIdb() {
    const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get('bw_push_device_uuid');
        req.onsuccess = () => {
          const idbVal = req.result && typeof req.result.value === 'string' ? req.result.value : null;
          if (idbVal && UUID_V4_REGEX.test(idbVal)) {
            this.safeSetItem('bw_push_device_uuid', idbVal);
            resolve(idbVal);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  },

  getDeviceUuid() {
    const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    let uuid = this.safeGetItem('bw_push_device_uuid', null);
    if (!uuid || !UUID_V4_REGEX.test(uuid)) {
      if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        uuid = crypto.randomUUID();
      } else {
        uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          const v = c === 'x' ? r : (r & 0x3) | 0x8;
          return v.toString(16);
        });
      }
      this.safeSetItem('bw_push_device_uuid', uuid);
      // Prüfe IDB zuerst, damit eine vorhandene Geräte-UUID nach LocalStorage-Eviction wiederhergestellt statt überschrieben wird
      const candidate = uuid;
      this.hydrateDeviceUuidFromIdb().then((existingIdb) => {
        if (!existingIdb) {
          this.setMeta('bw_push_device_uuid', candidate).catch(() => {});
        }
      }).catch(() => {});
    }
    return uuid;
  },

  /**
   * Liefert den geräte-spezifischen LocalStorage-Key für Favoriten
   */
  getDeviceFavoritesKey(deviceId = null) {
    const id = deviceId || this.getDeviceUuid();
    return `bw_favs_${id}`;
  },

  /**
   * Speichert Favoriten atomar in LocalStorage UND IndexedDB für dieses spezifische Gerät.
   * Überlebt PWA-Neuladen, Service Worker Updates und Cache-Invalidierungen auf iOS.
   */
  async saveDeviceFavorites(deviceId, favorites) {
    const id = deviceId || this.getDeviceUuid();
    const list = Array.isArray(favorites) ? favorites : [];

    // 1. In gerätespezifischem LocalStorage sichern
    this.safeSetItem(this.getDeviceFavoritesKey(id), list);
    // 2. Rückwärtskompatibilität: globalen Key ebenfalls aktualisieren
    this.safeSetItem('best_weather_favorites_v4', list);

    // 3. Dauerhaft in IndexedDB (device_favorites) sichern
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('device_favorites', 'readwrite');
        tx.objectStore('device_favorites').put({
          deviceId: id,
          favorites: list,
          updatedAt: Date.now()
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {
      return false;
    }
  },

  /**
   * Speichert einzelne Kartenkachel binär in IndexedDB (Fallback für iOS WKWebView ohne CacheStorage)
   * Nutzt timestamp-Index + openKeyCursor(), damit keine binären ArrayBuffer für Eviction geladen werden.
   */
  async saveMapTile(url, arrayBuffer, contentType = 'image/png', maxTiles = CACHE_CONFIG.maxIdbMapTiles) {
    if (!url || !arrayBuffer) return false;
    try {
      const db = await getDB();
      if (!db.objectStoreNames.contains('map_tiles')) return false;
      const saved = await new Promise((resolve) => {
        const tx = db.transaction('map_tiles', 'readwrite');
        tx.objectStore('map_tiles').put({
          key: String(url),
          data: arrayBuffer,
          contentType: contentType || 'image/png',
          size: arrayBuffer.byteLength || 0,
          timestamp: Date.now()
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      });
      if (!saved) return false;

      if (maxTiles > 0) {
        const totalCount = await new Promise((resolve) => {
          const tx = db.transaction('map_tiles', 'readonly');
          const req = tx.objectStore('map_tiles').count();
          req.onsuccess = () => resolve(Number(req.result || 0));
          req.onerror = () => resolve(0);
        });
        const excess = totalCount - maxTiles;
        if (excess > 0) {
          await new Promise((resolve) => {
            const tx = db.transaction('map_tiles', 'readwrite');
            const store = tx.objectStore('map_tiles');
            const src = store.indexNames.contains('timestamp') ? store.index('timestamp') : store;
            const req = typeof src.openKeyCursor === 'function' ? src.openKeyCursor() : src.openCursor();
            let deleted = 0;
            req.onsuccess = (e) => {
              const c = e.target.result;
              if (c && deleted < excess) {
                store.delete(c.primaryKey);
                deleted++;
                c.continue();
              }
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  },

  async getMapTile(url) {
    if (!url) return null;
    try {
      const db = await getDB();
      if (!db.objectStoreNames.contains('map_tiles')) return null;
      return await new Promise((resolve) => {
        const tx = db.transaction('map_tiles', 'readonly');
        const req = tx.objectStore('map_tiles').get(String(url));
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  },

  async countMapTiles() {
    try {
      const db = await getDB();
      if (!db.objectStoreNames.contains('map_tiles')) return 0;
      return await new Promise((resolve) => {
        const tx = db.transaction('map_tiles', 'readonly');
        const req = tx.objectStore('map_tiles').count();
        req.onsuccess = () => resolve(Number(req.result || 0));
        req.onerror = () => resolve(0);
      });
    } catch (_) {
      return 0;
    }
  },

  async clearMapTiles() {
    try {
      const db = await getDB();
      if (!db.objectStoreNames.contains('map_tiles')) return true;
      return await new Promise((resolve) => {
        const tx = db.transaction('map_tiles', 'readwrite');
        tx.objectStore('map_tiles').clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {
      return false;
    }
  },

  /**
   * Liest Favoriten aus IndexedDB für dieses spezifische Gerät (Notfall-Wiederherstellung)
   */
  async getDeviceFavorites(deviceId = null) {
    const id = deviceId || this.getDeviceUuid();
    try {
      const db = await getDB();
      return await new Promise((resolve) => {
        const tx = db.transaction('device_favorites', 'readonly');
        const req = tx.objectStore('device_favorites').get(id);
        req.onsuccess = () => {
          const res = req.result;
          if (res && Array.isArray(res.favorites)) {
            resolve(res.favorites);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  }
};
