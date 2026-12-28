/**
 * BEST WEATHER — Mitteilungen der letzten 24 Stunden
 *
 * Eigene Datenbank neben core/database.js, weil auch der Service Worker (sw.js) hier ablegt, was bei geschlossener App
 * ankommt. Antwortet sie nicht, bleibt die Liste leer.
 */

import { getLocalCalendarDateKey } from '../core/domUtils.js';

const DB_NAME = 'best-weather-db';
const STORE = 'notifications';
const HOUR = 60 * 60 * 1000;
const KEEP_MS = 24 * HOUR;
/** Derselbe Text innerhalb dieser Zeit ist eine Wiederholung. */
const REPEAT_MS = 6 * HOUR;

/** @typedef {{ id: string, title: string, body: string, tag: string, type: string, data: any, timestamp: number, read: boolean }} Message */

/** @type {Promise<IDBDatabase> | null} */
let opening = null;

function openDatabase() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    // Derselbe Aufbau wie in sw.js
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('timestamp', 'timestamp');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => { opening = null; };
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
  });
  opening.catch(() => { opening = null; });
  return opening;
}

/** Führt `work` aus und liefert das Ergebnis der Anfrage daraus, sobald alles geschrieben ist. */
async function transact(work) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const request = work(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = () => reject(tx.error);
  });
}

/** Ändert die Liste und sagt der Anzeige Bescheid. */
async function change(work) {
  try {
    await transact(work);
    window.dispatchEvent(new CustomEvent('best-weather:notif-updated'));
  } catch (err) {
    console.warn('Mitteilungen nicht gespeichert:', err?.message || err);
  }
}

/**
 * Speichert eine Mitteilung. Kommt sie noch einmal, bleibt sie gelesen.
 * @param {Partial<Message>} entry
 */
export function saveNotification({ id, title = 'Best Weather', body = '', tag = '', type = 'alert', data = {}, timestamp = Date.now(), read = false }) {
  const key = id || tag || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return change((store) => {
    const before = store.get(key);
    before.onsuccess = () => store.put({ id: key, title, body, tag, type, data, timestamp, read: read || Boolean(before.result?.read) });
  });
}

/**
 * Trennt die Liste von dem, was gelöscht werden kann: Abgelaufenes und Wiederholungen. Von diesen bleibt die jüngste.
 * @param {Message[]} all
 */
export function splitNotifications(all, nowMs = Date.now()) {
  /** @type {Message[]} */
  const shown = [];
  /** @type {Message[]} */
  const outdated = [];
  const keys = new Set();
  for (const item of [...all].sort((a, b) => b.timestamp - a.timestamp)) {
    // Ein Tagesbericht je Tag, sonst eine Mitteilung je Kennzeichen
    const key = item.type === 'briefing' ? `briefing ${item.data?.dateString || getLocalCalendarDateKey(item.timestamp)}` : item.tag || item.id;
    const isRepeat = keys.has(key) || shown.some((n) => n.type === item.type && n.title === item.title && n.body === item.body && n.timestamp - item.timestamp < REPEAT_MS);
    if (isRepeat || nowMs - item.timestamp > KEEP_MS) {
      outdated.push(item);
    } else {
      keys.add(key);
      shown.push(item);
    }
  }
  return { shown, outdated };
}

/** Mitteilungen der letzten 24 Stunden, die neueste zuerst. */
export async function getNotifications() {
  const { shown, outdated } = splitNotifications(await transact((store) => store.getAll()).catch(() => []));
  if (outdated.length) await transact((store) => { for (const { id } of outdated) store.delete(id); }).catch(() => {});
  return shown;
}

export const getUnreadNotificationCount = async () => (await getNotifications()).filter((n) => !n.read).length;

export const markNotificationAsRead = (id) => change((store) => {
  const saved = store.get(id);
  saved.onsuccess = () => { if (saved.result) store.put({ ...saved.result, read: true }); };
});

export const markAllNotificationsAsRead = () => change((store) => {
  const saved = store.getAll();
  saved.onsuccess = () => { for (const item of saved.result) store.put({ ...item, read: true }); };
});

export const clearAllNotifications = () => change((store) => store.clear());

/** „vor 5 Min.“, „Heute, 14:05 Uhr“ oder „Gestern, 18:30 Uhr“; älter wird kein Eintrag. */
export function formatNotifRelativeTime(timestamp, nowMs = Date.now()) {
  const minutes = Math.floor((nowMs - timestamp) / 60000);
  if (minutes < 1) return 'Gerade eben';
  if (minutes < 60) return `vor ${minutes} Min.`;
  const date = new Date(timestamp);
  const day = date.toDateString() === new Date(nowMs).toDateString() ? 'Heute' : 'Gestern';
  return `${day}, ${date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
}

const TYPES = {
  briefing: { label: 'Täglicher Bericht', icon: '📊', className: 'nfc-type-briefing' },
  official: { label: 'Amtliche Warnung', icon: '⚠️', className: 'nfc-type-extreme' },
  severe: { label: 'Gewitter', icon: '⚡', className: 'nfc-type-extreme' },
  hail: { label: 'Starkes Gewitter', icon: '⚡', className: 'nfc-type-extreme' },
  wind: { label: 'Böen', icon: '💨', className: 'nfc-type-storm' },
  frost: { label: 'Frost und Glatteis', icon: '❄️', className: 'nfc-type-frost' },
  nowcast_rain: { label: 'Regen', icon: '🌧️', className: 'nfc-type-alert' },
  pollen: { label: 'Pollen', icon: '🌿', className: 'nfc-type-alert' },
  test: { label: 'Test', icon: '🧪', className: 'nfc-type-test' }
};

/** Überschrift und Farbe einer Mitteilung in der Liste */
export const describeNotificationType = (type) => TYPES[type] || { label: 'Mitteilung', icon: '🔔', className: 'nfc-type-alert' };
