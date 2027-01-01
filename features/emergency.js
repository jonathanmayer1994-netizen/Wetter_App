/**
 * BEST WEATHER — Notrufnummern und eigener Standort
 *
 * Zeigt nur den gerade gemessenen Standort, nie einen Punkt der Tour oder einen gespeicherten Ort.
 */

import { ModalManager } from '../core/modalManager.js';
import { finite, formatNumber } from '../core/metrics.js';
import { measurePosition } from '../core/position.js';
import { shareText } from '../core/share.js';

const REPEAT_MS = 8000;
const TIMEOUT_MS = 20000;

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el) el.textContent = text;
};

/** "47,55498° N, 10,32004° O" */
export function formatPosition(lat, lon) {
  const part = (value, positive, negative) => `${formatNumber(Math.abs(value), 5)}° ${value >= 0 ? positive : negative}`;
  return `${part(lat, 'N', 'S')}, ${part(lon, 'O', 'W')}`;
}

/** @type {{ lat: number, lon: number, text: string } | null} */
let found = null;
let isOpen = false;
let timer = 0;

function show() {
  setText('emergency-coords', found ? formatPosition(found.lat, found.lon) : 'Standort unbekannt');
  /** @type {HTMLButtonElement} */ (byId('emergency-share')).disabled = !found;
}

async function locate() {
  clearTimeout(timer);
  if (!found) setText('emergency-detail', 'Der Standort wird bestimmt …');
  try {
    const { coords, timestamp } = await measurePosition({ enableHighAccuracy: true, timeout: TIMEOUT_MS, maximumAge: 0 });
    if (!isOpen) return;
    const details = [
      finite(coords.accuracy) ? `auf etwa ${formatNumber(Math.max(1, Math.round(coords.accuracy)))} m genau` : 'Genauigkeit unbekannt',
      finite(coords.altitude) ? `Höhe etwa ${formatNumber(Math.round(coords.altitude))} m` : '',
      `bestimmt um ${new Date(timestamp).toLocaleTimeString('de-DE')} Uhr`
    ].filter(Boolean).join(', ');
    found = { lat: coords.latitude, lon: coords.longitude, text: details };
    setText('emergency-detail', details);
  } catch (_) {
    if (!isOpen) return;
    // Ein früherer Standort bleibt mit seiner Uhrzeit stehen
    if (!found) setText('emergency-detail', 'Wähle 112 und beschreibe, wo du bist: Berg, Weg, letzte Hütte oder Ort. Prüfe, ob die Ortung für die App erlaubt ist.');
  }
  show();
  timer = window.setTimeout(locate, REPEAT_MS);
}

function close() {
  const modal = byId('emergency-modal');
  isOpen = false;
  clearTimeout(timer);
  modal.style.display = 'none';
  ModalManager.close(modal);
}

export function openEmergency() {
  const modal = byId('emergency-modal');
  if (!modal) return;
  isOpen = true;
  found = null;
  modal.style.display = 'flex';
  ModalManager.open(modal, { onClose: close });
  show();
  locate();
}

export function setupEmergency() {
  document.querySelectorAll('[data-open-emergency]').forEach((button) => button.addEventListener('click', openEmergency));
  byId('emergency-close')?.addEventListener('click', close);
  byId('emergency-modal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) close(); });
  byId('emergency-share')?.addEventListener('click', async (e) => {
    if (!found) return;
    const button = /** @type {HTMLElement} */ (e.currentTarget);
    const { lat, lon, text } = found;
    const result = await shareText({
      title: 'Mein Standort',
      text: `Mein Standort: ${formatPosition(lat, lon)} (${text})\nhttps://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=16/${lat.toFixed(5)}/${lon.toFixed(5)}`
    });
    if (result === 'copied') button.textContent = 'Kopiert';
    else if (result === 'failed') button.textContent = 'Teilen nicht möglich';
    setTimeout(() => { button.textContent = 'Standort teilen'; }, 2500);
  });
}
