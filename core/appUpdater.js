/**
 * BEST WEATHER — Neue Versionen der Web-App
 *
 * Der Browser vergleicht seinen Service Worker mit dem auf dem Server und lädt eine neue Version im Hintergrund. Sie
 * gilt erst, wenn jemand zustimmt oder die App neu öffnet.
 */

import { showNotice } from './notice.js';

const CHECK_EVERY_MS = 10 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 8000;

/** @type {ServiceWorkerRegistration | null} */
let registration = null;
let lastCheckAt = 0;

/** Wartet, bis eine gefundene Version fertig geladen ist. */
const installed = (worker) => new Promise((resolve) => {
  if (!worker) return void resolve(undefined);
  worker.addEventListener('statechange', resolve, { once: true });
  setTimeout(resolve, INSTALL_TIMEOUT_MS);
});

/** @returns {Promise<boolean>} ob eine neue Version bereitsteht */
export async function checkForAppUpdate() {
  if (!registration || navigator.onLine === false) return false;
  lastCheckAt = Date.now();
  await registration.update().catch(() => {}); // Ohne Empfang prüft die App später noch einmal
  await installed(registration.installing);
  return Boolean(registration.waiting);
}

/** Schaltet auf die neue Version um. */
export function applyAppUpdate() {
  const reload = () => window.location.reload();
  if (!registration?.waiting) return reload();
  navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
  registration.waiting.postMessage({ type: 'SKIP_WAITING' });
  return undefined;
}

function offerUpdate() {
  // Bei der ersten Installation gibt es noch keine alte Version
  if (!registration.waiting || !navigator.serviceWorker.controller) return;
  showNotice('Eine neue Version von Best Weather ist da.', { actionText: 'Jetzt laden', onAction: applyAppUpdate, stays: true });
}

async function register() {
  registration = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
  registration.addEventListener('updatefound', () => installed(registration.installing).then(offerUpdate));
  offerUpdate();
  await checkForAppUpdate();
}

export function initAppUpdater() {
  if (!('serviceWorker' in navigator)) return;
  const start = () => register().catch((err) => console.warn('Service Worker nicht eingerichtet:', err?.message || err));
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastCheckAt >= CHECK_EVERY_MS) checkForAppUpdate();
  });
}
