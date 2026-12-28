/**
 * BEST WEATHER — Karte und Tourenteil laden erst beim Öffnen
 *
 * Zusammen mit der Kartenbibliothek sind sie mehr als die Hälfte des Programms. Solange ein Teil nicht geladen ist,
 * gibt es dort auch nichts aufzufrischen: Die übrigen Aufrufe laufen dann ins Leere.
 */

import { showNotice } from '../core/notice.js';
import { state } from '../core/state.js';

/** @type {{ map?: typeof import('./map.js'), sports?: typeof import('./sports.js') }} */
const loaded = {};

async function open(name, tabId, load, start) {
  try {
    loaded[name] ??= await load();
  } catch (err) {
    console.error(`Bereich „${name}“ nicht geladen:`, err);
    showNotice('Dieser Bereich ließ sich nicht laden. Prüfe die Verbindung und öffne ihn noch einmal.', { isError: true });
    return;
  }
  if (state.activeTab === tabId) start(loaded[name]);
}

export const openMap = () => open('map', 'tab-map', () => import('./map.js'), (map) => map.openMap());
export const openSportsTab = () => open('sports', 'tab-sports', () => import('./sports.js'), (sports) => sports.openSportsTab());

export const leaveMap = () => loaded.map?.leaveMap();
export const updateMapLocation = () => loaded.map?.updateMapLocation();
export const ensureFreshMapRadar = (force = false) => loaded.map?.ensureFreshMapRadar(force);
export const setMapOverlay = (key) => loaded.map?.setMapOverlay(key);
export const refreshTourTexts = () => loaded.sports?.refreshTourTexts();
