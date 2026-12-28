/**
 * BEST WEATHER — Eigener Standort
 *
 * Geortet wird nur auf Wunsch oder beim Öffnen der App, wenn die Ortung schon dauerhaft erlaubt ist. Eine Dauerortung gibt
 * es nicht.
 */

import { isSamePlace } from '../core/contracts.js';
import { fetchElevation, fetchPlaceName } from '../core/geocoding.js';
import { calculateHaversineDistanceKm } from '../core/domUtils.js';
import { showNotice } from '../core/notice.js';
import { locationPermission, measurePosition } from '../core/position.js';
import { forgetLocation, isExamplePlace, lastKnownLocation, rememberLocation } from '../core/startPlace.js';
import { state } from '../core/state.js';
import { loadLocation } from './placeLoader.js';

const MINUTE = 60 * 1000;
/** So lange gilt eine Ortung; danach wird beim Zurückkehren in die App neu geortet. */
const FRESH_MS = 3 * MINUTE;
const RENEW_AFTER_MS = 15 * MINUTE;
/** Ab dieser Strecke ist es ein neuer Ort mit eigenem Namen und eigener Höhe. */
const MOVED_KM = 2;
const DENIED = 1;

/** Name und Höhe werden nur nachgefragt, wenn sich der Standort merklich geändert hat. */
async function describePosition({ latitude: lat, longitude: lon }) {
  const last = lastKnownLocation();
  const isNear = Boolean(last?.name) && Number.isFinite(last.elevation) && calculateHaversineDistanceKm(last.lat, last.lon, lat, lon) < MOVED_KM;
  if (isNear && last.name !== 'Mein Standort') return { ...last, lat, lon, isGps: true, updatedAt: Date.now() };
  const [elevation, town] = await Promise.all([fetchElevation(lat, lon), fetchPlaceName(lat, lon)]);
  return { name: town ? `Mein Standort (${town})` : 'Mein Standort', lat, lon, elevation, isGps: true, updatedAt: Date.now() };
}

async function locate(options) {
  const { coords } = await measurePosition({ enableHighAccuracy: false, timeout: 10000, ...options });
  const location = await describePosition(coords);
  rememberLocation(location);
  // Mitteilungen gelten auf Wunsch immer für den aktuellen Standort
  window.dispatchEvent(new CustomEvent('bestweather:gps-updated', { detail: location }));
  return location;
}

/** Knopf „Standort“: zeigt das Wetter am eigenen Standort. */
export async function showMyLocation() {
  const last = lastKnownLocation();
  if (last && Date.now() - last.updatedAt < FRESH_MS) return loadLocation(last);
  const button = document.getElementById('quick-gps-btn');
  button?.classList.add('is-locating');
  button?.setAttribute('aria-busy', 'true');
  try {
    return await loadLocation(await locate({ maximumAge: MINUTE }));
  } catch (err) {
    console.warn('Ortung nicht möglich:', err?.message || err);
    if (err?.code === DENIED) forgetLocation();
    showNotice(err?.code === DENIED
      ? 'Die App darf deinen Standort nicht abfragen. Du kannst das in den Einstellungen deines Geräts erlauben.'
      : 'Dein Standort ließ sich gerade nicht bestimmen. Versuche es unter freiem Himmel noch einmal oder suche den Ort.', { isError: true });
    return { ok: false };
  } finally {
    button?.classList.remove('is-locating');
    button?.removeAttribute('aria-busy');
  }
}

/** Ortet ohne Nachfrage neu, wenn das erlaubt ist, und zeigt den neuen Ort nur anstelle des Beispielorts oder des bisherigen Standorts. */
async function renewLocation() {
  const permission = await locationPermission();
  if (permission === 'denied') forgetLocation();
  if (permission !== 'granted') return;
  const before = isExamplePlace() ? state.currentLocation : null;
  const location = await locate({ maximumAge: 5 * MINUTE });
  const shown = state.currentLocation;
  // Statt des Beispielorts, solange niemand inzwischen einen anderen gewählt hat
  if (before && isSamePlace(before, shown)) {
    await loadLocation(location);
    return;
  }
  if (!shown?.isGps) return;
  const hasMoved = calculateHaversineDistanceKm(shown.lat, shown.lon, location.lat, location.lon) >= MOVED_KM;
  if (hasMoved || shown.name === 'Mein Standort') await loadLocation(location);
}

export function setupLocation() {
  for (const id of ['quick-gps-btn', 'first-place-gps-btn']) document.getElementById(id)?.addEventListener('click', () => showMyLocation());
  document.getElementById('first-place-search-btn')?.addEventListener('click', () => document.getElementById('location-search-input')?.focus());
  const renew = () => renewLocation().catch((err) => console.warn('Standort nicht aktualisiert:', err?.message || err));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - (lastKnownLocation()?.updatedAt || 0) >= RENEW_AFTER_MS) renew();
  });
  renew();
}
