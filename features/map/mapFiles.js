/**
 * BEST WEATHER — Verzeichnis der eigenen Kartendateien
 *
 * services/rain-map rechnet die Vorhersagen des Deutschen Wetterdienstes um und legt sie auf GitHub Pages ab. Welche Läufe es gibt, steht in
 * einer Datei; Regen (rainPackSource.js) und übrige Werte (valuePackSource.js) lesen sie gemeinsam, abgerufen wird sie nur einmal.
 */

import { OWN_FILES_URL } from '../../core/airFiles.js';
import { fetchMapFile } from './rainReader.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const RAIN_MAP_URL = OWN_FILES_URL;
/** So oft wird nach einem neuen Lauf gefragt, nach einem Ausfall ebenso. */
const CHECK_MS = 10 * MINUTE;
const RETRY_MS = 2 * MINUTE;
/** So lange sagt eine Antwort noch etwas aus, während die nächste unterwegs ist. */
const ANSWER_VALID_MS = HOUR;
const MANIFEST_TIMEOUT_MS = 4 * 1000;
const FILE_TIMEOUT_MS = 15 * 1000;

/** Zuletzt gelesenes Verzeichnis, ungeprüft; bei einem Ausfall gilt es weiter. @type {any} */
let manifest = null;
let checkedAt = 0;
let hasFailed = false;
let answeredAt = 0;
/** @type {Promise<void> | null} */
let checking = null;

async function loadManifest() {
  try {
    const res = await fetchMapFile(`${RAIN_MAP_URL}latest.json`, MANIFEST_TIMEOUT_MS);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    manifest = await res.json();
    hasFailed = false;
  } catch (err) {
    hasFailed = true;
    console.warn('[Karte] Kartendateien nicht erreichbar:', err?.message || err);
  }
  answeredAt = Date.now();
}

export const MapFiles = {
  get manifest() {
    return manifest;
  },

  /** Fragt nach neuen Läufen, wenn die letzte Antwort alt genug ist. @returns {Promise<void> | null} null, wenn nichts zu tun ist */
  check(nowMs = Date.now()) {
    if (checking) return checking;
    if (checkedAt && nowMs - checkedAt < (hasFailed ? RETRY_MS : CHECK_MS)) return null;
    checkedAt = nowMs;
    checking = loadManifest().finally(() => { checking = null; });
    return checking;
  },

  /** Gibt es eine Antwort, die noch etwas aussagt? */
  hasAnswer(nowMs = Date.now()) {
    return answeredAt > 0 && (!checking || nowMs - answeredAt < ANSWER_VALID_MS);
  },

  /** Lädt eine Datei eines Laufs. @param {string} path @returns {Promise<ArrayBuffer>} */
  async load(path) {
    const res = await fetchMapFile(RAIN_MAP_URL + path, FILE_TIMEOUT_MS);
    // Ein älterer Lauf ist gelöscht: Beim nächsten Mal zuerst nach dem neuen fragen
    if (res.status === 404) checkedAt = 0;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.arrayBuffer();
  }
};

/** Ordnername eines Laufs, wie ihn der Aufbereiter vergibt: „d2-2026122906“. */
export const runFolder = (name, runMs) => `${name}-${new Date(runMs).toISOString().slice(0, 13).replace(/\D/g, '')}`;
