import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForecastFromMosmix, codeFromDwd, guessTimeZone, pickForecastStation, utcOffsetOf } from '../core/fallbackForecast.js';
import { fetchForecast } from '../core/forecast.js';
import { fetchNorwayForecast, plausibleTimeZone } from '../core/metNorway.js';
import { clearHttpCache } from '../httpClient.js';
import { installStorage, mockFetch } from './helpers/browser.js';

const NOW = Date.parse('2026-07-01T12:20:00Z');
const START = Date.parse('2026-06-30T00:00:00Z');
const KEMPTEN = { lat: 47.7265, lon: 10.3139, elevation: 674 };
const STATION = { id: 1, station_name: 'KEMPTEN', height: 674, heights: { 1: 674 } };
const row = (i, extra = {}) => ({
  source_id: 1, timestamp: new Date(START + i * 3600000).toISOString(), temperature: 15, relative_humidity: 60, precipitation: 0, precipitation_probability: 10,
  cloud_cover: 20, wind_speed: 8, wind_direction: 250, wind_gust_speed: 18, pressure_msl: 1015, visibility: 30000, sunshine: 0, condition: 'dry', icon: 'clear-day', ...extra
});
/** Stationszeilen für zwölf Tage; `at` ändert einzelne Stunden (Ortszeit), `null` lässt sie weg. */
function rows(at = {}, days = 12) {
  const changes = new Map(Object.entries(at).map(([local, change]) => [Date.parse(`${local}:00+02:00`), change]));
  return Array.from({ length: days * 24 }, (_, i) => {
    const change = changes.get(START + i * 3600000);
    return change === null ? null : row(i, change);
  }).filter(Boolean);
}
const build = (list, options = {}) => buildForecastFromMosmix(list, options.station || STATION, options.place || KEMPTEN, { nowMs: NOW, timeZone: 'Europe/Berlin' });

test('zehn ganze Tage ab heute, der letzte Eintrag ist 24 Uhr', () => {
  const data = build(rows());
  assert.equal(data.utc_offset_seconds, 7200);
  assert.deepEqual([data.daily.time[0], data.daily.time.length, data.hourly.time[0], data.hourly.time.at(-1)], ['2026-07-01', 10, '2026-07-01T00:00', '2026-07-11T00:00']);
  assert.deepEqual([data.hourly.is_day[3], data.hourly.is_day[12], data.hourly.is_day[23]], [0, 1, 0]);
  assert.equal(data._provider.name, 'Deutscher Wetterdienst');
  assert.equal(data._provider.detail, 'Station Kempten (674 m)');
});

test('Tageswerte zählen von 0 bis 24 Uhr: Regen bis Mitternacht gehört zum Vortag', () => {
  const data = build(rows({ '2026-07-01T00:00': { precipitation: 7, wind_gust_speed: 80 }, '2026-07-02T00:00': { precipitation: 3, wind_gust_speed: 66 } }));
  assert.deepEqual(data.daily.precipitation_sum.slice(0, 2), [3, 0]);
  assert.deepEqual(data.daily.wind_gusts_10m_max.slice(0, 2), [66, 18]);
});

test('„Jetzt“ nimmt Temperatur der nächsten Stunde, Mengen und Böen der laufenden', () => {
  const data = build(rows({ '2026-07-01T14:00': { temperature: 21, precipitation: 9 }, '2026-07-01T15:00': { temperature: 25, precipitation: 0.6, condition: 'rain' } }));
  assert.deepEqual([data.current.temperature_2m, data.current.precipitation, data.current.precip_rate, data.current.weather_code], [21, 0.6, 0.6, 61]);
});

test('was MOSMIX nicht liefert, bleibt leer', () => {
  const data = build(rows());
  assert.deepEqual([data.hourly.uv_index[12], data.hourly.freezing_level_height[12], data.daily.uv_index_max[0], data.current.uv_index], [null, null, null, null]);
  const bare = build(rows().map((r) => ({ ...r, pressure_msl: null, wind_speed: null, cloud_cover: null })));
  assert.deepEqual([bare.current.pressure_msl, bare.current.wind_speed_10m, bare.current.apparent_temperature, bare.current.weather_code], [null, null, null, null], 'kein Standarddruck, keine erfundene Bewölkung');
});

test('kurze Lücken werden überbrückt, lange bleiben leer, Tage ohne Vorhersage fehlen', () => {
  const short = build(rows({ '2026-07-02T10:00': { temperature: 10 }, '2026-07-02T11:00': null, '2026-07-02T12:00': { temperature: 14 } }));
  assert.equal(short.hourly.temperature_2m[35], 12);
  const long = build(rows(Object.fromEntries([10, 11, 12, 13, 14].map((h) => [`2026-07-02T${h}:00`, null]))));
  assert.equal(long.hourly.temperature_2m[36], null);
  assert.equal(build(rows({}, 5)).daily.time.length, 4, 'die Vorhersage reicht nur bis zum 4. Juli');
  assert.equal(build(rows({}, 0)), null);
  assert.equal(build(rows({}, 1)), null, 'liegt sie ganz in der Vergangenheit, taugt sie nicht');
});

test('die Temperatur wird auf die Höhe des Ortes umgerechnet, und die App sagt es', () => {
  const data = build(rows(), { place: { ...KEMPTEN, elevation: 1174 } });
  assert.equal(data.current.temperature_2m, 11.8, '500 m höher sind 3,25 °C weniger');
  assert.ok(data._provider.calculated.includes('Umrechnung der Temperatur um 500 m Höhe'));
});

test('Schnee und gefrierender Regen', () => {
  const data = build(rows({ '2026-07-01T15:00': { temperature: -2, precipitation: 2, condition: 'snow' }, '2026-07-01T16:00': { temperature: -1, precipitation: 0.5, condition: 'sleet' } }));
  assert.deepEqual([data.hourly.snowfall[15], data.hourly.weather_code[15]], [1.4, 73], '2 mm Wasser sind 1,4 cm Schnee');
  assert.deepEqual([data.hourly.snowfall[16], data.hourly.weather_code[16]], [0, 66]);
  const mixed = build(rows({ '2026-07-01T15:00': { temperature: 2.5, precipitation: 2, condition: 'sleet' } }));
  assert.deepEqual([mixed.hourly.snowfall[15], mixed.hourly.weather_code[15]], [0.63, 69], 'Schneeregen ist knapp zur Hälfte Schnee');
  assert.equal(codeFromDwd({ condition: 'dry', icon: 'cloudy', precip: 0, cloud: 95, temp: 5 }), 3);
  assert.equal(codeFromDwd({ condition: 'thunderstorm', icon: '', precip: 3, cloud: 95, temp: 20 }), 95);
  assert.equal(codeFromDwd({ condition: null, icon: null, precip: 0, cloud: null, temp: 5 }), null);
});

test('Stationswahl: 100 m Höhenunterschied zählen wie 5 km', () => {
  const later = new Date(NOW + 8 * 86400000).toISOString();
  const source = (id, km, height, type = 'forecast', last = later) => ({ id, lat: KEMPTEN.lat + km / 111.2, lon: KEMPTEN.lon, height, station_name: `S${id}`, observation_type: type, last_record: last });
  const station = pickForecastStation([source(1, 4, 1900), source(2, 20, 700), source(3, 2, 680, 'forecast', new Date(NOW).toISOString()), source(4, 6, 700, 'current')], KEMPTEN, NOW);
  assert.equal(station.id, 2, 'nicht der Gipfel nebenan und keine abgelaufene Vorhersage');
  assert.deepEqual(station.sourceIds, [4, 2], 'die Stunden bis jetzt kommen von einer messenden Station');
  assert.equal(pickForecastStation([], KEMPTEN, NOW), null);
});

test('Zeitzone und Zeitverschiebung', () => {
  assert.equal(guessTimeZone(47.7, 10.3), 'Europe/Berlin');
  assert.equal(utcOffsetOf('Europe/Berlin', Date.parse('2026-12-01T12:00:00Z')), 3600);
  assert.equal(utcOffsetOf('Europe/Berlin', NOW), 7200);
  assert.equal(utcOffsetOf('Asia/Kathmandu', NOW), 20700);
});

// --- MET Norway --------------------------------------------------------------------------------------------------

/** Stündlich bis Stunde 60, danach alle sechs Stunden, wie beim Dienst */
function norway(change = {}) {
  const from = Date.parse('2026-07-01T12:00:00Z');
  const hours = [...Array.from({ length: 60 }, (_, i) => i), 60, 66, 72, 78, 84];
  return { properties: { timeseries: hours.map((h) => ({
    time: new Date(from + h * 3600000).toISOString(),
    data: {
      instant: { details: { air_temperature: 14, relative_humidity: 70, wind_speed: 5, wind_from_direction: 200, cloud_area_fraction: 90, air_pressure_at_sea_level: 1010 } },
      ...(h < 60 ? { next_1_hours: { summary: { symbol_code: 'cloudy' }, details: { precipitation_amount: 0 }, ...change[h] } } : { next_6_hours: { summary: { symbol_code: 'rain' }, details: { precipitation_amount: 6 } } })
    }
  })) } };
}

test('MET Norway: Mengen stehen am Ende der Stunde, Wind in km/h, grobe Schritte werden nicht aufgefüllt', async (t) => {
  installStorage();
  const net = mockFetch([['api.met.no', norway({ 2: { summary: { symbol_code: 'heavyrainshowersandthunder_day' }, details: { precipitation_amount: 3.2, probability_of_precipitation: 80 } } })]]);
  t.after(() => net.restore());
  const data = await fetchNorwayForecast({ lat: 59.9127, lon: 10.7461, elevation: 26 }, { nowMs: NOW, knownTimeZone: 'Europe/Oslo' });
  const at = (time) => data.hourly.time.indexOf(time);
  // Regen ab 14 Uhr Weltzeit, in Oslo 16 bis 17 Uhr
  assert.deepEqual([data.hourly.precipitation[at('2026-07-01T17:00')], data.hourly.weather_code[at('2026-07-01T17:00')], data.hourly.precipitation_probability[at('2026-07-01T17:00')]], [3.2, 95, 80]);
  assert.equal(data.hourly.precipitation[at('2026-07-01T16:00')], 0);
  assert.equal(data.hourly.wind_speed_10m[at('2026-07-01T16:00')], 18);
  assert.deepEqual(data.daily.time, ['2026-07-01', '2026-07-02', '2026-07-03'], 'Tage ohne stündliche Werte fehlen');
  assert.deepEqual([data.hourly.wind_gusts_10m[at('2026-07-01T16:00')], data.hourly.uv_index[at('2026-07-01T16:00')]], [null, null], 'was der Dienst nicht nennt, bleibt leer');
  assert.equal(data._provider.name, 'MET Norway');
  assert.ok(net.calls[0].endsWith('lat=59.913&lon=10.746&altitude=26'));
});

test('MET Norway: ohne sichere Zeitzone keine Vorhersage mit falschen Uhrzeiten', () => {
  assert.equal(plausibleTimeZone({ lat: 40.7, lon: -74 }, 'America/New_York', NOW), 'America/New_York');
  assert.equal(plausibleTimeZone({ lat: 48, lon: 11 }, '', NOW), 'Europe/Berlin');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const opposite = (utcOffsetOf(zone, NOW) / 3600) * 15 > 0 ? -150 : 150;
  assert.equal(plausibleTimeZone({ lat: -30, lon: opposite }, '', NOW), null);
});

test('erst der Deutsche Wetterdienst, dann MET Norway', async (t) => {
  installStorage();
  await clearHttpCache();
  t.mock.method(console, 'warn', () => {});
  const net = mockFetch([['open-meteo', 503], ['brightsky', { sources: [] }], ['api.met.no', norway()]]);
  t.after(() => net.restore());
  const data = await fetchForecast({ lat: 47.7265, lon: 10.3139, elevation: 674 }, { nowMs: NOW });
  assert.equal(data._provider.id, 'met-norway');
  assert.deepEqual(net.calls.map((url) => new URL(url).hostname), ['api.open-meteo.com', 'api.brightsky.dev', 'api.met.no']);
});
