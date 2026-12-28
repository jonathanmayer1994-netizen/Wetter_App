/**
 * BEST WEATHER — Gerätedatenbank (IndexedDB)
 *
 * Antwortet die Datenbank nicht, arbeitet die App ohne sie weiter: Lesen liefert dann null, Schreiben false.
 */

export const DB_NAME = 'BestWeatherAlpineDB';
const DB_VERSION = 6;
const OPEN_TIMEOUT_MS = 1500;
const RETRY_AFTER_MS = 30 * 1000;
const HOUR = 60 * 60 * 1000;

/** @type {IDBDatabase | null} */
let database = null;
/** @type {Promise<IDBDatabase> | null} */
let opening = null;
let retryAt = 0;

function upgrade(db, tx) {
  const create = (name, keyPath) => (db.objectStoreNames.contains(name) ? tx.objectStore(name) : db.createObjectStore(name, { keyPath }));
  // Zwischengespeichertes früherer Versionen lädt die App neu
  for (const name of ['weather', 'map_tiles']) if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
  create('weather', 'id').createIndex('timestamp', 'timestamp');
  for (const name of ['meta', 'http_info', 'http_data', 'tiles_info', 'tiles_data']) create(name, 'key');
  create('device_favorites', 'deviceId');
  const tours = create('tours', 'id');
  if (!db.objectStoreNames.contains('gpx_raw')) return;
  // Bis Version 5 lag die GPX-Datei getrennt von ihrer Tour
  tx.objectStore('gpx_raw').getAll().onsuccess = ({ target: { result: files } }) => {
    tours.getAll().onsuccess = ({ target: { result: saved } }) => {
      for (const { id, tourName, timestamp } of saved) {
        tours.put({ id, tourName, timestamp, sampleId: null, gpxXml: files.find((f) => f.id === id)?.xml || '' });
      }
      db.deleteObjectStore('gpx_raw');
    };
  };
}

function openDatabase() {
  if (database) return Promise.resolve(database);
  if (Date.now() < retryAt) return Promise.reject(new Error('Gerätedatenbank antwortet nicht'));
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') throw new Error('Keine Gerätedatenbank');
    const fail = (message) => {
      retryAt = Date.now() + RETRY_AFTER_MS;
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('Gerätedatenbank antwortet nicht'), OPEN_TIMEOUT_MS);
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => upgrade(request.result, request.transaction);
    request.onblocked = () => fail('Gerätedatenbank ist in einem anderen Fenster offen');
    request.onerror = () => fail(request.error?.message || 'Gerätedatenbank nicht lesbar');
    request.onsuccess = () => {
      clearTimeout(timer);
      // Kommt die Antwort erst nach der Wartezeit, steht die Datenbank für die nächsten Zugriffe bereit
      database = request.result;
      retryAt = 0;
      database.onclose = () => { database = null; };
      database.onversionchange = closeDatabase;
      resolve(database);
    };
  });
  opening.finally(() => { opening = null; }).catch(() => {});
  return opening;
}

export function closeDatabase() {
  database?.close();
  database = null;
}

/**
 * Führt `work` in einer Transaktion aus. `work` bekommt die Tabellen und gibt eine Anfrage oder eine Liste davon zurück;
 * deren Ergebnis kommt zurück, sobald alles geschrieben ist.
 * @param {string | string[]} names
 * @param {IDBTransactionMode} mode
 * @param {(...stores: IDBObjectStore[]) => any} work
 */
export async function transact(names, mode, work) {
  const db = await openDatabase();
  const list = Array.isArray(names) ? names : [names];
  return new Promise((resolve, reject) => {
    const tx = db.transaction(list, mode);
    const requests = work(...list.map((name) => tx.objectStore(name)));
    tx.oncomplete = () => resolve(Array.isArray(requests) ? requests.map((r) => r.result) : requests?.result);
    tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen'));
  });
}

/** Liest einen Eintrag; null, wenn es ihn nicht gibt oder die Datenbank nicht antwortet. */
export const readEntry = (store, key) => transact(store, 'readonly', (s) => s.get(key)).then((v) => v ?? null, () => null);
/** Schreibt einen Eintrag; false, wenn das nicht geht. */
export const writeEntry = (store, value) => transact(store, 'readwrite', (s) => s.put(value)).then(() => true, () => false);

/** Löscht alles in den genannten Tabellen. */
export const clearStores = (...names) => transact(names, 'readwrite', (...stores) => stores.map((s) => s.clear())).then(() => true, () => false);

/**
 * Zwischenspeicher mit fester Grenze für Anzahl und Größe. Kennzahlen und Inhalt liegen getrennt, damit das
 * Aufräumen keine Inhalte lesen muss. Zuerst fällt heraus, was am längsten nicht gebraucht wurde.
 */
class SizedCache {
  constructor(name, { maxEntries, maxBytes }) {
    this.stores = [`${name}_info`, `${name}_data`];
    this.limits = { maxEntries, maxBytes };
    this.writes = 0;
  }

  /** @returns {Promise<{ data: any, ts: number, keepMs: number } | null>} */
  async get(key) {
    try {
      const [info, entry] = await transact(this.stores, 'readonly', (infos, data) => [infos.get(key), data.get(key)]);
      if (!info || !entry || Date.now() - info.ts > info.keepMs) return null;
      if (Date.now() - info.usedAt > HOUR) writeEntry(this.stores[0], { ...info, usedAt: Date.now() });
      return { data: entry.data, ts: info.ts, keepMs: info.keepMs };
    } catch (_) {
      return null;
    }
  }

  async set(key, data, { size, keepMs, ts = Date.now() }) {
    if (size > this.limits.maxBytes / 4) return;
    try {
      await transact(this.stores, 'readwrite', (infos, entries) => {
        infos.put({ key, ts, keepMs, size, usedAt: Date.now() });
        entries.put({ key, data });
      });
      if (this.writes++ % 20 === 0) await this.prune();
    } catch (_) {
      // Voller oder fehlender Speicher: Die App lädt dann öfter aus dem Netz
    }
  }

  async prune() {
    const infos = await transact(this.stores[0], 'readonly', (s) => s.getAll());
    let entries = 0;
    let bytes = 0;
    const old = infos.sort((a, b) => b.usedAt - a.usedAt).filter((info) => {
      entries += 1;
      bytes += info.size;
      return Date.now() - info.ts > info.keepMs || entries > this.limits.maxEntries || bytes > this.limits.maxBytes;
    });
    if (old.length) await transact(this.stores, 'readwrite', (...stores) => old.forEach(({ key }) => stores.forEach((s) => s.delete(key))));
  }

  clear() {
    return clearStores(...this.stores);
  }

  /** @returns {Promise<{ entries: number, bytes: number }>} */
  async measure() {
    const infos = await transact(this.stores[0], 'readonly', (s) => s.getAll()).catch(() => []);
    return { entries: infos.length, bytes: infos.reduce((sum, i) => sum + i.size, 0) };
  }
}

/** Antworten der Wetterdienste */
export const httpCache = new SizedCache('http', { maxEntries: 300, maxBytes: 30 * 1024 * 1024 });
/** Kacheln für Grundkarte und Gelände. Die Bildkacheln der Tourkarte hebt in der Web-App der Service Worker auf. */
export const tileCache = new SizedCache('tiles', { maxEntries: 3000, maxBytes: 50 * 1024 * 1024 });
