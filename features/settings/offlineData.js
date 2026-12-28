/**
 * BEST WEATHER — Einstellungen: Daten für unterwegs und alles löschen
 */

import { confirmInPage } from '../../core/confirmBox.js';
import { formatNumber } from '../../core/metrics.js';
import { deleteNativeAppData } from '../../core/nativeBridge.js';
import { downloadForOffline, placesForOffline } from '../../core/offlinePlaces.js';
import { state } from '../../core/state.js';
import { clearHttpCache } from '../../httpClient.js';
import { AlpineStorage } from '../../storage.js';
import { updateHeaderOfflineIndicator } from '../hero.js';
import { removePushRegistration } from '../notifications.js';

const SHOWN_PLACES = 6;
const MB = 1024 * 1024;

const byId = (id) => document.getElementById(id);
const setStatus = (text) => { byId('offline-pack-status').textContent = text; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const dateTime = (ms) => new Date(ms).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const formatSize = (bytes) => (bytes < MB ? `${formatNumber(Math.ceil(bytes / 1024))} KB` : `${formatNumber(bytes / MB, 1)} MB`);

function showRetention() {
  const hours = String(AlpineStorage.getOfflineRetentionHours());
  document.querySelectorAll('.offline-ttl-pill').forEach((/** @type {HTMLElement} */ pill) => {
    const isOn = pill.dataset.ttlHours === hours;
    pill.classList.toggle('is-active', isOn);
    pill.setAttribute('aria-pressed', String(isOn));
  });
}

function listItem(title, detail) {
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.textContent = title;
  const meta = document.createElement('span');
  meta.className = 'offline-loc-meta';
  meta.textContent = detail;
  li.append(name, meta);
  return li;
}

/** Zeigt, was gerade gespeichert ist. */
export async function refreshOfflineSummary() {
  const [places, tour, bytes] = await Promise.all([AlpineStorage.listPlaceWeather(), AlpineStorage.getTour(), AlpineStorage.measureCachedData().catch(() => 0)]);
  setStatus(places.length ? `${plural(places.length, 'Ort', 'Orte')} gespeichert, der letzte Stand ist vom ${dateTime(places[0].timestamp)}` : 'Noch kein Ort gespeichert');
  const items = places.slice(0, SHOWN_PLACES).map(({ loc, timestamp, days }) => listItem(loc.name, `Stand ${dateTime(timestamp)}, noch ${plural(days, 'Tag', 'Tage')} Vorhersage`));
  if (places.length > SHOWN_PLACES) items.push(listItem(`und ${plural(places.length - SHOWN_PLACES, 'weiterer Ort', 'weitere Orte')}`, ''));
  if (tour) items.push(listItem(tour.tourName ? `Tour „${tour.tourName}“` : 'Deine letzte Tour', 'bleibt, bis du eine andere öffnest'));
  byId('offline-pack-details').replaceChildren(...items);
  byId('offline-pack-size').textContent = bytes ? `${formatSize(bytes)} belegt` : '';
  byId('offline-pack-clear-btn').hidden = !bytes;
}

async function download(button) {
  if (state.isOfflineMode) {
    setStatus('Keine Verbindung. Speichern geht nur mit Empfang.');
    return;
  }
  const places = placesForOffline(state.currentLocation, state.favorites);
  button.disabled = true;
  try {
    const failed = await downloadForOffline(places, {
      pollenProfile: state.pollenProfile,
      onProgress: (i, place) => setStatus(`Lädt Ort ${i + 1} von ${places.length}: ${place.name}`)
    });
    await refreshOfflineSummary();
    if (failed.length) setStatus(`${places.length - failed.length} von ${places.length} Orten gespeichert. Nicht geladen: ${failed.join(', ')}`);
  } finally {
    button.disabled = false;
  }
}

async function clear(button) {
  const isSure = await confirmInPage(button, {
    question: 'Gespeichertes Wetter und angesehene Kartenteile löschen? Tour, Favoriten und Einstellungen bleiben.', confirmText: 'Löschen'
  });
  if (!isSure) return;
  const [isCleared] = await Promise.all([AlpineStorage.clearCachedData(), clearHttpCache()]);
  await refreshOfflineSummary();
  if (!isCleared) setStatus('Das Löschen hat nicht geklappt. Bitte versuche es noch einmal.');
}

/** Löscht zuerst, was außerhalb der App liegt. Gelingt das nicht, bleibt alles, wie es ist, und die App sagt es. */
async function deleteAllAppData(button) {
  const status = byId('delete-all-status');
  status.textContent = '';
  const isSure = await confirmInPage(button, {
    question: 'Das löscht auf diesem Gerät alles, was die App gespeichert hat: Favoriten, Touren, Einstellungen, deinen letzten Standort, den Suchverlauf, Mitteilungen und das Wetter. Das lässt sich nicht rückgängig machen.',
    confirmText: 'Alles löschen'
  });
  if (!isSure) return;
  button.disabled = true;
  status.textContent = 'Wird gelöscht …';
  try {
    if (!(await removePushRegistration())) {
      status.textContent = 'Dieses Gerät ließ sich nicht vom Push-Dienst abmelden. Mitteilungen sind jetzt aus, alle anderen Daten sind noch da. Bitte versuche es mit Empfang noch einmal.';
      return;
    }
    await deleteNativeAppData();
    await AlpineStorage.deleteEverything();
    const workers = await navigator.serviceWorker?.getRegistrations() ?? [];
    await Promise.all(workers.map((worker) => worker.unregister()));
    window.location.replace(window.location.pathname);
  } catch (err) {
    console.error('App-Daten nicht gelöscht:', err);
    status.textContent = 'Das Löschen hat nicht vollständig geklappt. Bitte schließe die App ganz und versuche es noch einmal.';
  } finally {
    button.disabled = false;
  }
}

export function setupOfflineData() {
  const onTap = (id, action) => {
    const button = /** @type {HTMLButtonElement} */ (byId(id));
    button.addEventListener('click', () => action(button));
  };
  onTap('offline-pack-download-btn', download);
  onTap('offline-pack-clear-btn', clear);
  onTap('delete-all-data-btn', deleteAllAppData);
  document.querySelectorAll('.offline-ttl-pill').forEach((/** @type {HTMLElement} */ pill) => pill.addEventListener('click', () => {
    AlpineStorage.setOfflineRetentionHours(Number(pill.dataset.ttlHours));
    showRetention();
    updateHeaderOfflineIndicator();
    refreshOfflineSummary();
  }));
  showRetention();
}
