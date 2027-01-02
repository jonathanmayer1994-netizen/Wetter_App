/**
 * BEST WEATHER — Service Worker (nur Web-App)
 *
 * Zwei Aufgaben: Er speichert alle Dateien einer Version gemeinsam und zeigt Push-Mitteilungen an. Wetterdaten (httpClient.js)
 * und Kartenkacheln (core/geo/tileBytes.js) speichert die App selbst, hier laufen sie nur durch.
 *
 * Kennung und Dateiliste schreibt scripts/generate-sw-manifest.mjs beim Bauen an den Anfang dieser Datei. Fehlen sie
 * wie im Quellordner, kommt alles aus dem Netz.
 */

const VERSION = self.__BW_BUILD_HASH || '';
const APP_FILES = self.__BW_PRECACHE_MANIFEST || [];
const CACHE_PREFIX = 'best-weather-';
const APP_CACHE = `${CACHE_PREFIX}app-${VERSION}`;

// --- App-Dateien ---------------------------------------------------------------------------------------------

/**
 * Lädt eine Version vollständig. Fehlt eine Datei, bricht die Installation ab: Die alte Version bleibt dann heil und
 * der Browser versucht es später noch einmal.
 */
async function storeAppFiles() {
  const cache = await caches.open(APP_CACHE);
  await Promise.all(APP_FILES.map(async (file) => {
    // Hier steckt die Prüfsumme im Namen: Eine gleichnamige Datei der alten Version ist dieselbe
    const isHashed = file.startsWith('./assets/');
    const known = isHashed ? await caches.match(file) : null;
    // Die Kennung in der Adresse umgeht Zwischenspeicher, die noch die alte Datei halten
    const response = known || await fetch(isHashed ? file : `${file}?_sw=${VERSION}`, { cache: isHashed ? 'default' : 'no-store' });
    if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
    await cache.put(file, response);
  }));
}

self.addEventListener('install', (event) => event.waitUntil(storeAppFiles()));

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const names = await caches.keys();
  await Promise.all(names
    .filter((name) => name.startsWith(CACHE_PREFIX) && name !== APP_CACHE)
    .map((name) => caches.delete(name)));
  await self.clients.claim();
})()));

self.addEventListener('message', ({ data }) => {
  if (data?.type === 'SKIP_WAITING') self.skipWaiting();
});

const offlinePage = () => new Response(`<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Best Weather</title>
<style>:root{color-scheme:light dark}body{max-width:28rem;margin:20vh auto 0;padding:0 1.25rem;font:1rem/1.5 -apple-system,system-ui,sans-serif}a{display:inline-block;padding:.75rem 0;font-weight:600}</style></head>
<body><h1>Keine Verbindung</h1><p>Diese Seite ist auf dem Gerät nicht gespeichert. Mit Empfang lädt sie wieder.</p><a href="">Noch einmal versuchen</a></body></html>`,
{ status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

/** Zuerst der Speicher: So startet die App sofort und ihre Dateien passen immer zusammen. */
async function serveAppFile(request, { pathname }) {
  const cache = await caches.open(APP_CACHE);
  const stored = await cache.match(pathname.endsWith('/') ? `${pathname}index.html` : pathname);
  if (stored) return stored;
  try {
    return await fetch(request);
  } catch (err) {
    if (request.mode === 'navigate') return offlinePage();
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET') return;
  // `netcheck` prüft, ob gerade Empfang besteht, und muss deshalb ins Netz
  if (VERSION && url.origin === self.location.origin && !url.searchParams.has('netcheck')) event.respondWith(serveAppFile(request, url));
});

// --- Push-Mitteilungen ------------------------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const STORE_TIMEOUT_MS = 800;
/** Safari zeigt das App-Symbol von selbst; ein mitgegebenes Bild kann dort die Anzeige verhindern. */
const isSafari = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);

/** Dieselbe Datenbank wie in features/notification-store.js */
function openMessages() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('best-weather-db', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('notifications', { keyPath: 'id' }).createIndex('timestamp', 'timestamp');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Ergebnis von `work`; null, wenn die Datenbank nicht rechtzeitig antwortet. Eine Mitteilung wartet nie auf sie. */
function withMessages(work) {
  const answer = openMessages().then((db) => new Promise((resolve) => {
    const tx = db.transaction('notifications', 'readwrite');
    const request = work(tx.objectStore('notifications'));
    const finish = () => {
      db.close();
      resolve(request.result ?? null);
    };
    tx.oncomplete = finish;
    tx.onabort = finish;
  })).catch(() => null);
  return Promise.race([answer, new Promise((resolve) => { setTimeout(resolve, STORE_TIMEOUT_MS, null); })]);
}

const saveMessage = (message) => withMessages((store) => {
  store.index('timestamp').openCursor(IDBKeyRange.upperBound(Date.now() - DAY_MS)).onsuccess = ({ target: { result: cursor } }) => {
    if (!cursor) return;
    cursor.delete();
    cursor.continue();
  };
  return store.put(message);
});

const markAsRead = (id) => withMessages((store) => {
  const request = store.get(id);
  request.onsuccess = () => { if (request.result) store.put({ ...request.result, read: true }); };
  return request;
});

function readPayload(data) {
  try {
    return data.json() || {};
  } catch (_) {
    return {};
  }
}

/** iOS verlangt zu jedem Push eine sichtbare Mitteilung; was schon ankam, kommt deshalb stumm noch einmal. */
async function showMessage(payload) {
  const id = String(payload.id || payload.tag || `notif_${Date.now()}`);
  const message = {
    id,
    type: payload.type || payload.data?.type || 'alert',
    title: String(payload.title || 'Best Weather'),
    body: String(payload.body || 'Es gibt neue Wetterdaten.'),
    tag: String(payload.tag || ''),
    data: { tab: 'tab-overview', ...payload.data, id },
    timestamp: Date.now(),
    read: false
  };
  const before = await withMessages((store) => store.get(id));
  const isRepeat = Boolean(before) && ((message.type === 'briefing' && before.read) || (before.title === message.title && before.body === message.body));
  if (isRepeat) message.read = before.read;

  const { title, body, data } = message;
  const options = { body, data, tag: id, renotify: !isRepeat, silent: isRepeat, requireInteraction: Boolean(payload.requireInteraction) };
  await self.registration.showNotification(title, isSafari ? options : { ...options, icon: './icon-192.png' })
    .catch(() => self.registration.showNotification(title, { body, data, tag: id }))
    .catch((err) => console.warn('Mitteilung nicht angezeigt:', err.message)); // In der App ist sie trotzdem zu lesen
  await saveMessage(message);
  if (!message.read) await self.navigator.setAppBadge?.().catch(() => {});
}

self.addEventListener('push', (event) => event.waitUntil(showMessage(readPayload(event.data))));

const PENDING_NOTIF_CACHE = 'bw-pending-notif-v1';
const PENDING_NOTIF_URL = '/__bw_pending_notif__';

/** Merkt die angetippte Mitteilung kurzzeitig, falls iOS oder macOS die App erst aufwecken muss. */
async function storePendingOpen({ id, tab, type, title, body, overlay }) {
  try {
    const cache = await caches.open(PENDING_NOTIF_CACHE);
    await cache.put(
      PENDING_NOTIF_URL,
      new Response(JSON.stringify({
        id: id || null,
        tab: tab || 'tab-overview',
        type: type || null,
        title: title || null,
        body: body || null,
        overlay: overlay || null,
        ts: Date.now()
      }), {
        headers: { 'Content-Type': 'application/json' }
      })
    );
  } catch (_) {
    // Ohne Cache API bleiben URL-Parameter und postMessage aktiv
  }
}

/** Holt die App nach vorn oder öffnet sie — immer direkt in der Mitteilungszentrale. */
async function openApp({ id, tab = 'tab-overview', type, title, body, overlay }) {
  const safeTab = typeof tab === 'string' && tab.startsWith('tab-') ? tab : 'tab-overview';
  const query = new URLSearchParams({ openNotif: '1', tab: safeTab, notifId: id || '' });
  if (type) query.set('type', String(type));
  const targetUrl = new URL(`./index.html?${query}`, self.registration.scope).href;
  await storePendingOpen({ id, tab: safeTab, type, title, body, overlay });

  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const scopePath = new URL(self.registration.scope).pathname.replace(/\/$/, '');
  const app = windows.find(({ url }) => {
    try {
      const p = new URL(url).pathname.replace(/\/$/, '');
      return p === scopePath || p === `${scopePath}/index.html`;
    } catch {
      return false;
    }
  });
  if (app) {
    try {
      await app.focus();
      app.postMessage({ type: 'NOTIFICATION_OPENED', tab: safeTab, notifId: id || null, notifType: type || null, overlay: overlay || null });
      return app;
    } catch (_) {
      // Auf iOS schlägt focus() bei eingefrorenen Fenstern gelegentlich fehl -> neu öffnen
    }
  }
  return self.clients.openWindow(targetUrl);
}

self.addEventListener('notificationclick', (event) => {
  const raw = event.notification.data || {};
  const data = { ...raw, title: event.notification.title, body: event.notification.body };
  event.notification.close();
  self.navigator.clearAppBadge?.().catch(() => {});
  event.waitUntil(Promise.all([markAsRead(data.id || ''), openApp(data)]));
});
