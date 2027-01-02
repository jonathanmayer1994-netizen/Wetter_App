/**
 * BEST WEATHER — Speicher auf dem Gerät
 *
 * Wetter je Ort, die Tour und Kartenkacheln liegen in der Gerätedatenbank, kleine Einstellungen in localStorage.
 * Eigene Daten (Tour, Favoriten, Einstellungen) und Zwischengespeichertes werden getrennt gelöscht.
 */

import { clearStores, closeDatabase, DB_NAME, httpCache, readEntry, tileCache, transact, writeEntry } from './core/database.js';
import { calculateHaversineDistanceKm } from './core/domUtils.js';
import { toLocationDateKey } from './core/timeUtils.js';

const HOUR = 60 * 60 * 1000;
const RETENTION_KEY = 'best_weather_offline_ttl_hours';
const RETENTION_HOURS = [24, 48, 168];
const MAX_PLACES = 80;
const TOUR_ID = 'current_tour';
const FAVORITES_KEY = 'best_weather_favorites_v4';
const DEVICE_KEY = 'bw_push_device_uuid';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Alles, was die App im Webspeicher ablegt, beginnt so. Unter derselben Adresse können auch andere Seiten etwas speichern. */
const OWN_KEYS = /^(best_weather_|bw_|alpine_)/;
/** Davon das, was der Nutzer eingestellt oder gewählt hat */
const SETTINGS_KEYS = /^(best_weather_|alpine_|bw_tour_settings$|bw_push_(config|location_mode|fixed_location)$)/;
/** Einträge früherer Versionen, die niemand mehr liest */
const OUTDATED_KEYS = /^(bw_favs_|bw_l2_|bw_push_relay_base_url|bw_http_|bw_cache_|bw_api_quota|bw_vfy_|bw_gps_confirmed|bw_ios_gps_tip_dismissed|alpine_offline_|tour_current|viewport_|best_weather_nowcast_|best_weather_gps_permission_v1)/;

function readValue(key, defaultValue = null) {
  let raw = null;
  try {
    raw = localStorage.getItem(key);
    return raw === null ? defaultValue : JSON.parse(raw);
  } catch (_) {
    return raw ?? defaultValue;
  }
}

function writeValue(key, value) {
  try {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn(`Nicht gespeichert (${key}):`, err?.message || err);
    return false;
  }
}

/** So alt darf gespeichertes Wetter höchstens sein; sein Stand steht immer dabei. */
function getOfflineRetentionHours() {
  const hours = Number(readValue(RETENTION_KEY));
  return RETENTION_HOURS.includes(hours) ? hours : 168;
}

/** Ein gespeicherter Ort ist brauchbar, solange die Vorhersage dort noch den heutigen Tag enthält und nicht zu alt ist. */
function isUsable(entry, nowMs = Date.now()) {
  const weather = entry?.weatherData;
  const lastDay = weather?.daily?.time?.at(-1);
  return Boolean(lastDay) && nowMs - entry.timestamp <= getOfflineRetentionHours() * HOUR &&
    String(lastDay).slice(0, 10) >= toLocationDateKey(nowMs, weather.utc_offset_seconds || 0);
}

/** `crypto.randomUUID` gibt es nur auf https-Seiten, also nicht in der iOS-App. */
function randomUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const readAllPlaces = () => transact('weather', 'readonly', (s) => s.getAll()).catch(() => []);

async function readPlaces() {
  return (await readAllPlaces()).filter((entry) => isUsable(entry));
}

export const AlpineStorage = {
  // --- Kleine Werte -----------------------------------------------------------------------------

  safeSetItem: writeValue,
  safeGetItem: readValue,

  safeRemoveItem(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (_) {
      return false;
    }
  },

  // --- Wetter je Ort -------------------------------------------------------------------------------

  placeId: ({ lat, lon }) => `${lat.toFixed(3)}_${lon.toFixed(3)}`,

  /**
   * Speichert die Angaben der Dienste zu einem Ort. `timestamp` ist der wirkliche Abruf, nicht das Speichern.
   * @param {{ loc: { name: string, lat: number, lon: number }, weatherData: any, timestamp: number, [part: string]: any }} entry
   */
  async savePlaceWeather(entry) {
    const isSaved = await writeEntry('weather', { ...entry, id: this.placeId(entry.loc) });
    if (!isSaved) return false;
    await this.removeExpiredPlaces();
    return true;
  },

  /** Löscht Wetter, dessen Zeit unter „Aufbewahren“ um ist, und die ältesten Orte über der Grenze. */
  async removeExpiredPlaces() {
    const expiredBefore = Date.now() - getOfflineRetentionHours() * HOUR;
    await transact('weather', 'readwrite', (store) => {
      const counted = store.count();
      counted.onsuccess = () => {
        let surplus = counted.result - MAX_PLACES;
        const oldest = store.index('timestamp').openKeyCursor();
        oldest.onsuccess = () => {
          const cursor = oldest.result;
          if (!cursor || (Number(cursor.key) >= expiredBefore && surplus <= 0)) return;
          store.delete(cursor.primaryKey);
          surplus -= 1;
          cursor.continue();
        };
      };
    }).catch(() => {});
  },

  /**
   * Bis zu welchem Tag ein Ort ohne Empfang nutzbar ist; null, wenn er nicht gespeichert ist.
   * @returns {Promise<{ timestamp: number, until: string } | null>}
   */
  async getOfflineState(place) {
    const entry = await this.getPlaceWeather(place);
    if (!entry) return null;
    const { timestamp, weatherData } = entry;
    const lastDay = String(weatherData.daily.time.at(-1)).slice(0, 10);
    const keptUntil = toLocationDateKey(timestamp + getOfflineRetentionHours() * HOUR, weatherData.utc_offset_seconds || 0);
    return { timestamp, until: keptUntil < lastDay ? keptUntil : lastDay };
  },

  async getPlaceWeather(place) {
    const entry = await readEntry('weather', this.placeId(place));
    return isUsable(entry) ? entry : null;
  },

  /** Nächstgelegener gespeicherter Ort im Umkreis. */
  async findPlaceWeatherNear({ lat, lon }, maxKm) {
    const near = (await readPlaces())
      .map((entry) => ({ entry, distanceKm: calculateHaversineDistanceKm(lat, lon, entry.loc.lat, entry.loc.lon) }))
      .filter((p) => p.distanceKm <= maxKm);
    return near.sort((a, b) => a.distanceKm - b.distanceKm)[0] || null;
  },

  /** Alle gespeicherten Orte, der jüngste Abruf zuerst. */
  async listPlaceWeather() {
    return (await readPlaces()).map(({ loc, timestamp, weatherData }) => ({
      loc, timestamp, days: weatherData.daily.time.filter((day) => day >= toLocationDateKey(Date.now(), weatherData.utc_offset_seconds || 0)).length
    })).sort((a, b) => b.timestamp - a.timestamp);
  },

  getOfflineRetentionHours,
  setOfflineRetentionHours(hours) {
    if (RETENTION_HOURS.includes(hours)) writeValue(RETENTION_KEY, String(hours));
  },

  // --- Tour ------------------------------------------------------------------------------------------

  /** Die zuletzt geöffnete Tour: eine eigene GPX-Datei oder die Kennung einer Beispieltour. */
  saveTour({ gpxXml = '', sampleId = null, tourName = '' }) {
    return writeEntry('tours', { id: TOUR_ID, gpxXml, sampleId, tourName, timestamp: Date.now() });
  },

  getTour: () => readEntry('tours', TOUR_ID),

  // --- Aufräumen ---------------------------------------------------------------------------------------

  /** Leert, was die App neu laden kann. Touren, Favoriten und Einstellungen bleiben. */
  async clearCachedData() {
    if (typeof caches !== 'undefined') {
      const tiles = (await caches.keys()).filter((name) => name.startsWith('best-weather-') && name.includes('tiles'));
      await Promise.all(tiles.map((name) => caches.delete(name)));
    }
    return clearStores('weather', 'http_info', 'http_data', 'tiles_info', 'tiles_data');
  },

  /** Belegter Platz in Bytes, ohne die Kartenkacheln der Web-App. */
  async measureCachedData() {
    const [http, tiles, places] = await Promise.all([httpCache.measure(), tileCache.measure(), readAllPlaces()]);
    return http.bytes + tiles.bytes + places.reduce((sum, p) => sum + JSON.stringify(p).length, 0);
  },

  /** Entfernt Reste früherer Versionen aus dem Webspeicher. */
  removeOutdatedEntries() {
    try {
      Object.keys(localStorage).filter((key) => OUTDATED_KEYS.test(key)).forEach((key) => localStorage.removeItem(key));
    } catch (_) {
      // Ohne Webspeicher gibt es auch keine Reste
    }
  },

  /** Löscht alles, was die App auf diesem Gerät gespeichert hat. Danach muss sie neu starten. */
  async deleteEverything() {
    Object.keys(localStorage).filter((key) => OWN_KEYS.test(key)).forEach((key) => localStorage.removeItem(key));
    closeDatabase();
    await Promise.all([DB_NAME, 'best-weather-db'].map((name) => new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
      // Ein anderes Fenster hält sie noch offen: Der Browser löscht sie, sobald es schließt oder neu lädt
      request.onblocked = resolve;
    })));
    if (typeof caches === 'undefined') return;
    await Promise.all((await caches.keys()).filter((name) => name.startsWith('best-weather-')).map((name) => caches.delete(name)));
  },

  /**
   * Eigene Einstellungen und Favoriten für die Sicherung der iOS-App. Zwischengespeichertes und die Kennungen des
   * Push-Dienstes gehören nicht dazu.
   */
  exportSettings() {
    const entries = Object.keys(localStorage).filter((key) => SETTINGS_KEYS.test(key) && !OUTDATED_KEYS.test(key));
    return Object.fromEntries(entries.map((key) => [key, localStorage.getItem(key)]));
  },

  // --- Geräte-Kennung und Favoriten --------------------------------------------------------------------------

  /** Zufällige Kennung dieses Geräts (UUID v4), damit das Push-Relay seine Regeln wiederfindet. */
  getDeviceUuid() {
    const saved = readValue(DEVICE_KEY);
    if (UUID_V4.test(saved)) return saved;
    const uuid = randomUuid();
    writeValue(DEVICE_KEY, uuid);
    // Hat das System nur den Webspeicher geleert, gilt weiter die bisherige Kennung aus der Datenbank
    readEntry('meta', DEVICE_KEY).then((entry) => {
      if (UUID_V4.test(entry?.value)) writeValue(DEVICE_KEY, entry.value);
      else writeEntry('meta', { key: DEVICE_KEY, value: uuid, timestamp: Date.now() });
    });
    return uuid;
  },

  getFavorites() {
    const list = readValue(FAVORITES_KEY);
    return Array.isArray(list) ? list : [];
  },

  /** Sichert die Favoriten im Webspeicher und als Kopie in der Datenbank. */
  saveFavorites(favorites) {
    writeValue(FAVORITES_KEY, favorites);
    return transact('device_favorites', 'readwrite', (store) => {
      store.clear();
      return store.put({ deviceId: 'favorites', favorites, updatedAt: Date.now() });
    }).then(() => true, () => false);
  },

  /** Die Kopie aus der Datenbank, falls das System den Webspeicher geleert hat. Frühere Versionen legten sie je Gerätekennung ab. */
  async findSavedFavorites() {
    const entries = await transact('device_favorites', 'readonly', (store) => store.getAll()).catch(() => []);
    const newest = entries.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return Array.isArray(newest?.favorites) ? newest.favorites : [];
  }
};
