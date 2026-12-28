import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildForecastUrl, fetchForecast, prepareForecast, sumPast24h } from '../core/forecast.js';
import { validateCurrentWeather, validateHourlyWeather, validateLocation } from '../core/contracts.js';
import { clearHttpCache } from '../httpClient.js';
import { installStorage, mockFetch } from './helpers/browser.js';
import { at, hoursOf, series } from './helpers/weather.js';

installStorage();
beforeEach(clearHttpCache);
let net = null;
afterEach(() => { net?.restore(); net = null; });

const params = (url) => new URL(url).searchParams;

/** Antwort wie von Open-Meteo: gestern ab 14 Uhr, dann zwei Tage bis einschließlich 24 Uhr */
function answer({ hourly = {}, current = {}, elevation = 700 } = {}) {
  const time = [...hoursOf('2026-06-30').slice(14), ...hoursOf('2026-07-01', 2, 1)];
  return {
    elevation, utc_offset_seconds: 7200,
    current: { time: '2026-07-01T14:15', interval: 900, temperature_2m: 20, precipitation: 0.3, pressure_msl: 1015, ...current },
    hourly: {
      time,
      temperature_2m: series(time, 10), relative_humidity_2m: series(time, 80), precipitation: series(time, 0), precipitation_probability: series(time, 0),
      wind_gusts_10m: series(time, 20), wind_speed_10m: series(time, 10), pressure_msl: series(time, 1015), snowfall: series(time, 0), uv_index: series(time, 1),
      temperature_925hPa: series(time, 9), temperature_850hPa: series(time, 5), temperature_700hPa: series(time, -4),
      relative_humidity_925hPa: series(time, 90), relative_humidity_850hPa: series(time, 90), relative_humidity_700hPa: series(time, 90),
      geopotential_height_850hPa: series(time, 1500), ...hourly
    },
    daily: { time: ['2026-07-01', '2026-07-02'], sunrise: ['2026-07-01T05:30', '2026-07-02T05:31'], sunset: ['2026-07-01T21:15', '2026-07-02T21:14'], temperature_2m_max: [12.4, 10], temperature_2m_min: [9.1, 10] }
  };
}

test('jeder Ort fragt nur die Felder ab, die er braucht', () => {
  const place = { lat: 47.72649, lon: 10.31391, elevation: 674.4 };
  const valley = params(buildForecastUrl(place));
  assert.deepEqual([valley.get('latitude'), valley.get('longitude'), valley.get('elevation'), valley.get('timezone')], ['47.726', '10.314', '674', 'auto']);
  assert.ok(valley.get('hourly').includes('relative_humidity_850hPa'));
  assert.ok(!valley.get('hourly').includes('wind_speed_850hPa'), 'Höhenwind nur für Berge');
  assert.ok(params(buildForecastUrl({ ...place, elevation: 2224 }, { isMountain: true })).get('hourly').includes('wind_speed_700hPa'));
  const tour = params(buildForecastUrl(place, { isTour: true }));
  assert.equal(tour.get('current'), null);
  assert.equal(tour.get('minutely_15'), null);
  assert.equal(params(buildForecastUrl({ ...place, elevation: null })).get('elevation'), null, 'ohne Höhe keine erfundene');
});

test('die Stunden beginnen um Mitternacht, die 24 Stunden davor liegen getrennt', () => {
  const data = prepareForecast(answer());
  assert.equal(data.hourly.time[0], '2026-07-01T00:00');
  assert.equal(data.hourly.time.at(-1), '2026-07-03T00:00', 'um 24 Uhr stehen Mengen und Böen der letzten Stunde');
  assert.equal(data._past.time[0], '2026-06-30T14:00');
  assert.equal(data.current.precip_rate, 1.2, '0,3 mm in 15 Minuten sind 1,2 mm je Stunde');
  assert.equal(prepareForecast({ daily: { time: [] } }), null);
  assert.equal(prepareForecast(answer({ hourly: { temperature_2m: [] } })), null, 'ohne Temperaturen keine Vorhersage');
});

test('Tageswerte zählen von 0 bis 24 Uhr und sind nie milder als die Stundenwerte', () => {
  const time = answer().hourly.time;
  const rainAt = (stamp, mm) => series(time, (i, t) => (t === stamp ? mm : 0));
  // Der Eintrag um 00:00 Uhr beschreibt die letzte Stunde des Vortags
  const data = prepareForecast(answer({ hourly: { precipitation: rainAt('2026-07-02T00:00', 3), temperature_2m: series(time, (i, t) => (t === '2026-07-01T15:00' ? 14 : 10)) } }));
  assert.deepEqual(data.daily.precipitation_sum, [3, 0]);
  assert.deepEqual(data.daily.precipitation_hours, [1, 0]);
  assert.deepEqual(data.daily.temperature_2m_max, [14, 10]);
  assert.deepEqual(data.daily.temperature_2m_min, [9.1, 10]);
  assert.equal(data.daily.daylight_duration[0], 15.75 * 3600);
});

test('Summe der letzten 24 Stunden nur aus vollständigen Daten', () => {
  const data = prepareForecast(answer({ hourly: { snowfall: series(answer().hourly.time, 0.5) } }));
  assert.equal(sumPast24h(data, 'snowfall', at('2026-07-01T14:00')), 12);
  assert.equal(sumPast24h(data, 'snowfall', at('2026-07-05T14:00')), null);
  assert.equal(sumPast24h(null, 'snowfall'), null);
});

test('fehlende Messgrößen bleiben leer, unmögliche Werte werden begrenzt', () => {
  assert.equal(validateCurrentWeather({ pressure_msl: 1000 }), null, 'ohne Temperatur unbrauchbar');
  const current = validateCurrentWeather({ temperature_2m: 3, relative_humidity_2m: 104, cloud_cover: null });
  assert.deepEqual([current.relative_humidity_2m, current.cloud_cover, current.pressure_msl, current.is_day], [100, null, null, null]);
  const hourly = validateHourlyWeather({ time: ['a', 'b', 'c'], temperature_2m: [1, 2], precipitation: [-1, 'x', 2] });
  assert.deepEqual([hourly.temperature_2m, hourly.precipitation], [[1, 2, null], [0, null, 2]]);
});

test('Orte: Koordinaten in Grenzen, unbekannte Höhe bleibt unbekannt', () => {
  assert.equal(validateLocation(null).name, 'Kempten (Allgäu)');
  const summit = validateLocation({ name: '  Gipfel  ', lat: 120, lon: -200, elevation: 2500.4 });
  assert.deepEqual([summit.name, summit.lat, summit.lon, summit.elevation, summit.isMountain], ['Gipfel', 90, -180, 2500, true]);
  const unknown = validateLocation({ lat: 47, lon: 11 });
  assert.deepEqual([unknown.name, unknown.elevation, unknown.isMountain], ['Unbekannter Ort', null, false]);
});

test('ohne Antwort des Dienstes meldet die Vorhersage einen Fehler statt Werte zu erfinden', async () => {
  net = mockFetch([['open-meteo', 500], ['brightsky', 404]]);
  await assert.rejects(fetchForecast({ lat: 47.7, lon: 10.3, elevation: 700 }, { nowMs: at('2026-07-01T14:20') }));
  assert.ok(net.calls.some((url) => url.includes('brightsky')), 'der Ersatzdienst wurde gefragt');
});

test('die Antwort nennt den wirklichen Zeitpunkt des Abrufs', async () => {
  const before = Date.now();
  const key = new Date(before).toISOString().slice(0, 10);
  const today = answer();
  const shift = (t) => new Date(Date.parse(`${t}:00Z`) + Date.parse(`${key}T00:00:00Z`) - Date.parse('2026-07-01T00:00:00Z')).toISOString().slice(0, 16);
  today.hourly.time = today.hourly.time.map(shift);
  today.daily.time = today.daily.time.map((d) => shift(`${d}T00:00`).slice(0, 10));
  net = mockFetch([['open-meteo', today]]);
  const place = { lat: 47.7, lon: 10.3, elevation: 700 };
  const first = await fetchForecast(place);
  assert.ok(first._fetchedAt >= before && first._stale === false);
  const second = await fetchForecast(place);
  assert.equal(second._fetchedAt, first._fetchedAt, 'aus dem Zwischenspeicher mit unverändertem Stand');
  assert.equal(net.calls.length, 1);
});
