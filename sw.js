/**
 * BEST WEATHER — Service Worker (nur Web-App)
 *
 * Drei Aufgaben: Er speichert alle Dateien einer Version gemeinsam, hebt angesehene Bildkacheln der Tourkarte auf und
 * zeigt Push-Mitteilungen an. Wetterdaten speichert die App selbst (httpClient.js), hier laufen sie nur durch.
 *
 * Kennung und Dateiliste schreibt scripts/generate-sw-manifest.mjs beim Bauen an den Anfang dieser Datei. Fehlen sie
 * wie im Quellordner, kommt alles aus dem Netz.
 */

const VERSION = self.__BW_BUILD_HASH || '';
const APP_FILES = self.__BW_PRECACHE_MANIFEST || [];
const CACHE_PREFIX = 'best-weather-';
const APP_CACHE = `${CACHE_PREFIX}app-${VERSION}`;
const TILE_CACHE = `${CACHE_PREFIX}picture-tiles`;
const MAX_TILES = 1000;
const TILE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Bildkacheln der Tourkarte */
const isPictureTile = ({ hostname }) => hostname.endsWith('.tile.opentopomap.org');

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
    .filter((name) => name.startsWith(CACHE_PREFIX) && name !== APP_CACHE && name !== TILE_CACHE)
    .map((name) => caches.delete(name)));
  // Kacheln, die keine Karte mehr anfragt, würden sonst nur Platz belegen
  const tiles = await caches.open(TILE_CACHE);
  await Promise.all((await tiles.keys()).filter(({ url }) => !isPictureTile(new URL(url))).map((tile) => tiles.delete(tile)));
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

// --- Bildkacheln der Tourkarte ------------------------------------------------------------------------------------

let storedTiles = 0;

async function storeTile(cache, request, response) {
  const headers = new Headers(response.headers);
  headers.set('x-bw-stored-at', String(Date.now()));
  await cache.put(request, new Response(await response.blob(), { headers }));
  storedTiles += 1;
  if (storedTiles % 50 !== 1) return;
  // Die Liste beginnt mit der ältesten Kachel
  const tiles = await cache.keys();
  await Promise.all(tiles.slice(0, Math.max(0, tiles.length - MAX_TILES)).map((tile) => cache.delete(tile)));
}

async function serveTile(event) {
  const { request } = event;
  const cache = await caches.open(TILE_CACHE);
  const stored = await cache.match(request);
  if (stored && Date.now() - Number(stored.headers.get('x-bw-stored-at')) < TILE_MAX_AGE_MS) return stored;
  const loading = fetch(request).then((response) => {
    if (response.status === 200) event.waitUntil(storeTile(cache, request, response.clone()).catch(() => {}));
    return response;
  });
  if (!stored) return loading;
  event.waitUntil(loading.catch(() => {}));
  return stored;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (isPictureTile(url)) event.respondWith(serveTile(event));
  // `netcheck` prüft, ob gerade Empfang besteht, und muss deshalb ins Netz
  else if (VERSION && url.origin === self.location.origin && !url.searchParams.has('netcheck')) event.respondWith(serveAppFile(request, url));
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

/** Holt die App nach vorn oder öffnet sie am passenden Tab. */
async function openApp({ id, tab = 'tab-overview' }) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const { pathname } = new URL(self.registration.scope);
  const app = windows.find(({ url }) => [pathname, `${pathname}index.html`].includes(new URL(url).pathname));
  if (app) {
    app.postMessage({ type: 'NOTIFICATION_OPENED', tab, notifId: id });
    return app.focus();
  }
  return self.clients.openWindow(`./index.html?${new URLSearchParams({ openNotif: '1', tab, notifId: id || '' })}`);
}

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  self.navigator.clearAppBadge?.().catch(() => {});
  event.waitUntil(Promise.all([markAsRead(data.id || ''), openApp(data)]));
});
