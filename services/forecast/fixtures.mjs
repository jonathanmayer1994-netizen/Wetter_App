/**
 * BEST WEATHER — schreibt echte Beispiele für tests/ownForecast.test.js
 *
 * Aufruf: node fixtures.mjs ARBEITSORDNER ../../tests/fixtures/forecast/real.json.zlib
 *
 * Nimmt die Dateien weniger Orte und die Antworten von Open-Meteo aus derselben Minute. Nur kurz nach build.py sinnvoll, solange Open-Meteo
 * dieselben Läufe zeigt.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { buildForecastUrl, hourlyFields } from '../../core/forecast.js';
import { OWN_FORECAST_URL, fetchOwnForecast } from '../../core/ownForecast/load.js';
import { PLACES } from './places.mjs';

const NAMES = ['München', 'Köln', 'Zugspitze', 'Watzmann, Tour'];

const [work, target] = process.argv.slice(2);
const nowMs = Date.now();
const places = [];
for (const { name, isMountain = false, isTour = false, ...place } of PLACES.filter((entry) => NAMES.includes(entry.name))) {
  const { hourly, daily, current, minutely_15, utc_offset_seconds, timezone, elevation } = await (await fetch(buildForecastUrl(place, { isMountain, isTour }))).json();
  places.push({ name, place, isMountain, isTour, reference: { hourly, daily, current, minutely_15, utc_offset_seconds, timezone, elevation } });
}

const files = {};
globalThis.fetch = async (url) => {
  const name = String(url).slice(OWN_FORECAST_URL.length).split('?')[0];
  const bytes = readFileSync(`${work}/site/${name}`);
  if (name !== 'latest.json') files[name] = bytes.toString('base64');
  return new Response(bytes);
};
for (const { place, isMountain, isTour } of places) {
  await fetchOwnForecast(place, { hourly: hourlyFields(place.elevation, { isMountain, isTour }), days: 10, isMountain, isTour, nowMs });
}
const latest = JSON.parse(readFileSync(`${work}/site/latest.json`, 'utf8'));
writeFileSync(target, deflateSync(JSON.stringify({ nowMs, latest, files, places }), { level: 9 }));
