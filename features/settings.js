/**
 * BEST WEATHER — Einstellungen
 *
 * Jede Änderung gilt sofort und wird gleich gespeichert.
 */

import { renderConnectionStatus } from './connectionStatus.js';
import { renderPushForm } from './notifications/form.js';
import { setupAppearance } from './settings/appearance.js';
import { refreshOfflineSummary, setupOfflineData } from './settings/offlineData.js';
import { setupPollenProfile } from './settings/pollenProfile.js';
import { setupUnits } from './settings/units.js';

export function setupSettings() {
  setupAppearance();
  setupUnits();
  setupPollenProfile();
  setupOfflineData();
}

/** Beim Öffnen zeigen, was sich seither geändert haben kann. */
export function openSettingsTab() {
  refreshOfflineSummary();
  renderPushForm();
  renderConnectionStatus();
}
