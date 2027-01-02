/**
 * BEST WEATHER — Antworten die Dienste noch so, wie es die Testantworten annehmen?
 *
 * Die Browser-Tests fragen nie das Internet, sondern feste Antworten aus tests/e2e/services.py. Ändert ein Dienst sein Format, blieben
 * sie grün. Hier lesen deshalb dieselben Module wie in der App je eine kleine echte Antwort: sechs Abrufe, zusammen unter 1 MB.
 * Open-Meteo, MOSMIX und die Messstationen prüft check-accuracy.mjs gleich mit.
 *
 * Ende mit 1, wenn eine Antwort nicht mehr passt, und mit 2, wenn ein Dienst gerade nicht antwortet.
 */

import { OWN_FILES_URL, airFileFor, isCurrentRun } from '../core/airFiles.js';
import { buildRadarUrl, decodeRadarFrame, parseRadarResponse } from '../core/dwdRadar.js';
import { OWN_FORECAST_URL } from '../core/ownForecast/load.js';

globalThis.localStorage ??= /** @type {any} */ ({ getItem: () => null, setItem() {}, removeItem() {} });
const { parseManifest } = await import('../features/map/rainPackSource.js');
const { parseValueRuns } = await import('../features/map/valuePackSource.js');

const TIMEOUT_MS = 20000;
const MAX_RUN_AGE_MS = 18 * 60 * 60 * 1000;
/** Ausschnitte in Bildpunkten: der kleine liegt im großen */
const BIG = { top: 950, left: 540, bottom: 1009, right: 599 };
const SMALL = { top: 970, left: 550, bottom: 989, right: 579 };

class NoAnswer extends Error {}

async function get(url, kind = 'json') {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new NoAnswer(`${new URL(url).hostname}: ${err.message}`);
  }
  if (res.status === 429 || res.status >= 500) throw new NoAnswer(`${new URL(url).hostname}: HTTP ${res.status}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res[kind]();
}

const must = (isRight, text) => { if (!isRight) throw new Error(text); };

const CHECKS = {
  'Radar: 37 Bilder, und ein Ausschnitt liegt an der richtigen Stelle': async () => {
    const nowMs = Date.now();
    const [big, small] = await Promise.all([BIG, SMALL].map(async (box) => parseRadarResponse(await get(buildRadarUrl(nowMs, box)), box)));
    must(small.length >= 30 && small.some((frame) => frame.isNowcast) && small.some((frame) => !frame.isNowcast), `${small.length} Bilder`);
    const width = BIG.right - BIG.left + 1;
    const part = SMALL.right - SMALL.left + 1;
    for (const frame of small) {
      const whole = big.find(({ timeMs, path }) => timeMs === frame.timeMs && path.split('::')[2]?.slice(0, 16) === frame.path.split('::')[2]?.slice(0, 16));
      // Zwischen den beiden Abrufen kann ein neuer Lauf erschienen sein
      if (!whole) continue;
      const [values, cut] = [decodeRadarFrame(whole.data, BIG), decodeRadarFrame(frame.data, SMALL)];
      must(cut.every((value, i) => value === values[(Math.floor(i / part) + SMALL.top - BIG.top) * width + (i % part) + SMALL.left - BIG.left]), 'Ausschnitt verschoben');
    }
  },
  'Regenkarte: Verzeichnis lesbar, Läufe aktuell': async () => {
    const json = await get(`${OWN_FILES_URL}latest.json`);
    const [rain, values] = [parseManifest(json), parseValueRuns(json)];
    for (const [name, run] of Object.entries({ 'Regen ICON-D2-RUC': rain.ruc, 'Regen ICON-D2': rain.d2, 'Werte ICON-D2': values.d2, 'Werte ICON-EU': values.eu })) {
      must(run, `${name} nicht lesbar`);
      must(Date.now() - run.runMs < MAX_RUN_AGE_MS, `${name}: Lauf von ${new Date(run.runMs).toISOString()}`);
    }
  },
  'Luft und Pollen: Datei für Kempten lesbar': async () => {
    const file = airFileFor(47.73, 10.32);
    const { runMs, hourly } = file.read(await get(file.url, 'arrayBuffer'));
    must(isCurrentRun(runMs), `Lauf von ${new Date(runMs).toISOString()}`);
    must(hourly.pm10.some((value) => value > 0), 'keine Werte');
  },
  'Eigene Vorhersage: Verzeichnis vorhanden': async () => {
    must(typeof (await get(`${OWN_FORECAST_URL}latest.json`)) === 'object', 'kein Verzeichnis');
  }
};

let code = 0;
await Promise.all(Object.entries(CHECKS).map(async ([name, check]) => {
  try {
    await check();
    console.log(`✓ ${name}`);
  } catch (err) {
    const isSilent = err instanceof NoAnswer;
    console.log(`${isSilent ? '–' : '✗'} ${name} → ${err.message}`);
    code = isSilent ? code || 2 : 1;
  }
}));
process.exit(code);
