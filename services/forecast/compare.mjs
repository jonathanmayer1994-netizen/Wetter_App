/**
 * BEST WEATHER — vergleicht die eigenen Vorhersagedateien mit Open-Meteo
 *
 * Aufruf: node compare.mjs ARBEITSORDNER VERLAUF.csv [--details]   mit --details sofort und mit allen Abweichungen
 *
 * Rechnet für gut 20 Orte, Gipfel und eine Tour mit denselben Modulen wie die App und fragt für dieselben Orte Open-Meteo, einmal am Tag.
 * Das Ergebnis steht in `vergleich.json`; weichen zwei Vergleiche nacheinander ab, schaltet build.py die Dateien damit ab. Stimmt einer wieder, gelten sie wieder.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buildForecastUrl, hourlyFields } from '../../core/forecast.js';
import { OWN_FORECAST_URL, fetchOwnForecast } from '../../core/ownForecast/load.js';
import { PLACES } from './places.mjs';

const HOUR = 60 * 60 * 1000;
const SOURCE = 'https://openmeteo.s3.amazonaws.com/data';
const DAYS = 10;
/** So viel dürfen gerundete Werte abweichen: eine Stufe der Rundung */
const TOLERANCE = [
  [/^(weather_code|is_day)$/, 0], [/^(precipitation|snowfall|snow_depth)$/, 0.011], [/^uv_index$/, 0.051], [/^sunshine_duration$/, 60],
  [/^(shortwave|diffuse|direct)/, 3], [/^visibility$/, 20], [/^(freezing|cape)/, 10],
  [/^(temperature|apparent|wind_speed|wind_gusts|pressure)/, 0.11], [/./, 1.01]
];
/** Mindestens dieser Anteil aller Werte muss gleich sein, und keine Größe darf darunter liegen. */
const NEEDED = { all: 0.99, each: 0.95 };
const FAILURES_TO_STOP = 2;
const PAUSE_MS = 400;
/** Nach einer Abweichung wird bald noch einmal verglichen, sonst einmal am Tag. */
const WAIT_MS = { good: 22 * HOUR, bad: 2 * HOUR };

const toleranceOf = (name) => Number(TOLERANCE.find(([pattern]) => /** @type {RegExp} */ (pattern).test(name))?.[1]);
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** Vergleicht zwei Antworten; zählt je Größe gleiche und alle Werte. */
export function countEqual(own, reference, counts = {}, report = (/** @type {any[]} */ ..._args) => {}) {
  const add = (part, name, time, a, b) => {
    const key = part === 'hourly' ? name : `${part}.${name}`;
    counts[key] = counts[key] || [0, 0];
    const difference = a === null || b === null ? (a === b ? 0 : Infinity) : Math.abs(a - b);
    const isEqual = (name.includes('direction') ? Math.min(difference, 360 - difference) : difference) <= toleranceOf(name) + 1e-9;
    counts[key][0] += isEqual ? 1 : 0;
    counts[key][1]++;
    if (!isEqual) report(key, time, a, b);
  };
  const minutes = (time) => (typeof time === 'string' && time.length > 10 ? Date.parse(`${time}:00Z`) / 60000 : null);
  for (const part of ['hourly', 'minutely_15', 'daily']) {
    for (const [name, values] of Object.entries(reference[part] || {})) {
      if (name === 'time') continue;
      values.forEach((value, i) => {
        const at = own[part].time.indexOf(reference[part].time[i]);
        const mine = own[part][name]?.[at] ?? null;
        const isTime = name === 'sunrise' || name === 'sunset';
        add(part, name, reference[part].time[i], isTime ? minutes(mine) : mine, isTime ? minutes(value) : value);
      });
    }
  }
  for (const [name, value] of Object.entries(reference.current || {})) {
    const isSameTime = own.current?.time === reference.current.time;
    if (isSameTime && !['time', 'interval'].includes(name)) add('current', name, reference.current.time, own.current[name] ?? null, value);
  }
  return counts;
}

const FOLDERS = {
  ruc: 'dwd_icon_d2_ruc_native', d2: 'dwd_icon_d2_native', eu: 'dwd_icon_eu_native', global: 'dwd_icon_global_native', ifs: 'ecmwf_ifs',
  knmi: 'knmi_harmonie_arome_netherlands'
};

/** Nennen die Modelle bei Open-Meteo noch dieselben Läufe wie die Dateien? */
async function hasSameRuns(latest) {
  const runs = await Promise.all(Object.entries(FOLDERS).map(async ([name, folder]) => {
    const meta = await (await fetch(`${SOURCE}/${folder}/static/meta.json`)).json();
    return meta.last_run_initialisation_time / 3600 === latest.runs[name];
  }));
  return runs.every(Boolean);
}

/** Die App lädt von GitHub Pages; hier kommen dieselben Adressen aus dem Ordner. */
function serveFolder(site) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith(OWN_FORECAST_URL)) return realFetch(url, options);
    const file = `${site}/${String(url).slice(OWN_FORECAST_URL.length).split('?')[0]}`;
    return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
  };
}

async function compare(work, hasDetails) {
  const site = `${work}/site`;
  const latest = JSON.parse(readFileSync(`${site}/latest.json`, 'utf8'));
  // Ist die Prüfung durchgefallen, muss sie trotzdem weiter prüfen können
  writeFileSync(`${site}/latest.json`, JSON.stringify({ ...latest, usable: true }));
  const counts = {};
  try {
    serveFolder(site);
    if (!await hasSameRuns(latest)) return console.log('Kein Vergleich: Open-Meteo hat schon einen neueren Lauf');
    for (const { name, isTour = false, isMountain = false, ...place } of PLACES) {
      const reference = await (await fetch(buildForecastUrl(place, { isMountain, isTour }))).json();
      if (!reference.hourly) return console.log(`Kein Vergleich: Open-Meteo antwortet nicht (${reference.reason || 'ohne Grund'})`);
      const nowMs = Date.now();
      const own = await fetchOwnForecast(place, { hourly: hourlyFields(place.elevation, { isMountain, isTour }), days: DAYS, isMountain, isTour, nowMs });
      if (!own) {
        counts[`fehlt: ${name}`] = [0, 1];
        continue;
      }
      countEqual(own, reference, counts, (...difference) => hasDetails && console.log(name, ...difference));
      await wait(PAUSE_MS);
    }
    if (!await hasSameRuns(latest)) return console.log('Kein Vergleich: Währenddessen kam ein neuer Lauf');
  } finally {
    writeFileSync(`${site}/latest.json`, JSON.stringify(latest));
  }
  return counts;
}

/** Ergebnis in Worten und Zahlen, dazu das Urteil aus diesem und dem letzten Vergleich */
export function judge(counts, before, nowMs) {
  const shares = Object.fromEntries(Object.entries(counts).map(([name, [equal, all]]) => [name, Math.round((equal / all) * 10000) / 10000]));
  const [equal, all] = Object.values(counts).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  const weak = Object.keys(shares).filter((name) => shares[name] < NEEDED.each);
  const isGood = equal / all >= NEEDED.all && !weak.length;
  const failures = isGood ? 0 : (before?.failures || 0) + 1;
  return {
    checked: new Date(nowMs).toISOString(), equal, all, share: Math.round((equal / all) * 100000) / 100000, weak, failures,
    off: failures >= FAILURES_TO_STOP, shares
  };
}

const isDue = (before, nowMs) => !before || nowMs - Date.parse(before.checked) > (before.failures ? WAIT_MS.bad : WAIT_MS.good);

if (process.argv[1]?.endsWith('compare.mjs')) {
  const [work, history, flag] = process.argv.slice(2);
  const hasDetails = flag === '--details';
  const file = `${work}/vergleich.json`;
  const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const counts = hasDetails || isDue(before, Date.now()) ? await compare(work, hasDetails) : null;
  if (counts) {
    const result = judge(counts, before, Date.now());
    writeFileSync(file, JSON.stringify(result, null, 1));
    appendFileSync(history, `${result.checked},${result.equal},${result.all},${result.share},${result.weak.join(' ')}\n`);
    console.log(`${result.equal} von ${result.all} Werten gleich (${(100 * result.share).toFixed(2)} %)`, hasDetails ? result.shares : result.weak);
  }
}
