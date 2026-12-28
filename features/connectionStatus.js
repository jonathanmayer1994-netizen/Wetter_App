/**
 * BEST WEATHER — Ladebalken und Zeile „Verbindung“ in den Einstellungen
 */

import { state } from '../core/state.js';
import { describeFreshness } from './hero.js';

const byId = (id) => document.getElementById(id);
let hideTimer = 0;

/** Schmaler Balken am oberen Rand, solange Wetterdaten laden. */
export function showLoading(percent) {
  clearTimeout(hideTimer);
  byId('topline-progress-bar')?.classList.add('is-active');
  byId('tpb-fill')?.style.setProperty('width', `${percent}%`);
}

export function hideLoading() {
  byId('tpb-fill')?.style.setProperty('width', '100%');
  hideTimer = setTimeout(() => {
    byId('topline-progress-bar')?.classList.remove('is-active');
    hideTimer = setTimeout(() => byId('tpb-fill')?.style.setProperty('width', '0%'), 300);
  }, 250);
  renderConnectionStatus();
}

export function renderConnectionStatus() {
  const el = byId('connection-status');
  if (!el) return;
  el.textContent = `${state.isOfflineMode ? 'Keine Verbindung' : 'Verbunden'} · ${describeFreshness() || 'noch keine Wetterdaten'}`;
}

export function setupConnectionStatus() {
  const button = /** @type {HTMLButtonElement | null} */ (byId('connection-refresh-btn'));
  button?.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await window.loadLocation(state.currentLocation, { forceRefresh: true });
    } finally {
      button.disabled = false;
      renderConnectionStatus();
    }
  });
  renderConnectionStatus();
}
