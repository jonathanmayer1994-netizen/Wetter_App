import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { applyLocalTemperature, loadLocalTemperature, modelRunsUrl, modelsFor, pastRunsUrl } from '../core/localTemperature.js';
import { computeAdjustment, learnModels, rateSkill, transferShare } from '../core/modelBlend.js';
import { parseAirportReports, airportReportsUrl } from '../core/airportReports.js';
import { fetchStationHistory, parseDwdHistory, parseSwissHistory, parseTawesHistory, toFullHours } from '../core/stationHistory.js';
import { requestWeight } from '../core/apiBudget.js';
import { buildForecastUrl, fetchForecast, prepareForecast } from '../core/forecast.js';
import { compareWithMeasurement } from '../core/verification.js';
import { clearHttpCache } from '../httpClient.js';
import { installStorage, mockFetch } from './helpers/browser.js';
import { hoursOf, series } from './helpers/weather.js';

installStorage();
beforeEach(clearHttpCache);
let net = null;
afterEach(() => { net?.restore(); net = null; });

const HOUR = 3600;
const NOW_S = Date.parse('2026-07-15T12:00:00Z') / 1000;
const MODELS = ['best_match', 'icon_seamless', 'ecmwf_aifs025_single', 'gfs_seamless'];
const near = (actual, expected, tolerance, text) => assert.ok(Math.abs(actual - expected) <= tolerance, `${text || ''} ${actual} statt ${expected}`);
const range = (fromHour, toHour) => Array.from({ length: toHour - fromHour }, (_, i) => NOW_S + (fromHour + i) * HOUR);
/** Wahre Temperatur: 15 °C mit Tagesgang */
const truth = (s) => 15 + 6 * Math.cos(((s / HOUR) % 24 - 13) / 12 * Math.PI);
/** Fehler, der sich nicht wegrechnen lässt; je Modell und Stunde fest */
const noise = (s, seed, size) => size * Math.sin(s / HOUR * (1.7 + seed));

/** Zwei Wochen Vergangenheit und zehn Tage Zukunft; `error` ist der Fehler je Modell */
function scene(error, { observed = (s) => truth(s), now = NOW_S } = {}) {
  const make = (times) => Object.fromEntries(MODELS.map((m, k) => [m, times.map((s) => truth(s) + error(m, s, k))]));
  const past = range(-15 * 24, 1);
  const times = range(-24, 10 * 24);
  return {
    times, place: make(times), station: make(times), nowS: now,
    history: { times: past, fresh: make(past), dayAhead: make(past) },
    observed: new Map(past.map((s) => [s, observed(s)]).filter(([, v]) => v !== null)),
    fit: { distanceKm: 0, heightDiffM: 0 }
  };
}

test('ein gleichbleibender Fehler verschwindet an der Station zum größten Teil', () => {
  const result = computeAdjustment(scene(() => 3));
  const at = (hours) => result.deltas[24 + hours];
  // Ein Viertel bleibt absichtlich stehen, damit wenige Tage nicht zu viel bewirken
  near(at(3), -2.3, 0.2, 'in drei Stunden');
  near(at(72), -2.3, 0.2, 'in drei Tagen');
  near(at(-1), -2.3, 0.2, 'auch die schon vergangenen Stunden des Tages passen dazu');
  assert.ok(Math.abs(at(215)) < Math.abs(at(150)) / 2, 'nach einer Woche läuft die Korrektur aus');
});

test('gelernt wird nach Uhrzeit: mittags zu warm, nachts richtig', () => {
  const result = computeAdjustment(scene((m, s) => (Math.abs((s / HOUR) % 24 - 13) <= 3 ? 4 : 0)));
  const atClock = (clock) => result.deltas[result.times.findIndex((s) => s > NOW_S && (s / HOUR) % 24 === clock)];
  assert.ok(atClock(13) < -2, `mittags ${atClock(13)}`);
  assert.ok(Math.abs(atClock(1)) < 0.3, `nachts ${atClock(1)}`);
});

test('zuverlässige Modelle zählen mehr, auch wenn sie im Mittel danebenliegen', () => {
  const learned = learnModels(range(-360, 1), scene((m, s, k) => (m === 'gfs_seamless' ? 2 : noise(s, k, 3))).history.fresh, new Map(range(-360, 1).map((s) => [s, truth(s)])), NOW_S);
  const weights = Object.fromEntries([...learned].map(([m, { weight }]) => [m, weight]));
  assert.ok(weights.gfs_seamless > 50 * weights.icon_seamless);
});

test('der Unterschied zur jüngsten Messung klingt über Stunden ab', () => {
  const input = scene(() => 0);
  const { deltas, anchor } = computeAdjustment({ ...input, latest: { timeS: NOW_S - 600, temperature: truth(NOW_S - 600) + 2 } });
  near(anchor, 2, 0.05);
  near(deltas[24], 2, 0.1, 'jetzt');
  near(deltas[30], 2 * Math.exp(-1), 0.1, 'nach sechs Stunden');
  assert.ok(Math.abs(deltas[72]) < 0.05, 'nach zwei Tagen ist davon nichts übrig');
  const wild = computeAdjustment({ ...input, latest: { timeS: NOW_S, temperature: 60 } });
  assert.equal(wild.anchor, 6, 'eine unsinnige Messung verschiebt höchstens um 6 °C');
});

test('neben der Station gilt nur ein Teil', () => {
  assert.deepEqual(transferShare({ distanceKm: 0, heightDiffM: 0 }), { learned: 1, anchor: 1 });
  assert.deepEqual(transferShare({ distanceKm: 8, heightDiffM: 10 }), { learned: 0.3, anchor: 0.5 });
  assert.deepEqual(transferShare({ distanceKm: 0.1, heightDiffM: -150 }), { learned: 0.3, anchor: 0.5 });
  const full = computeAdjustment(scene(() => 4)).deltas[30];
  const part = computeAdjustment({ ...scene(() => 4), fit: { distanceKm: 8, heightDiffM: 10 } }).deltas[30];
  near(part / full, 0.3, 0.001);
});

test('ohne genug Messwerte bleibt die Vorhersage des Dienstes', () => {
  assert.equal(computeAdjustment(scene(() => 3, { observed: (s) => (s > NOW_S - 48 * HOUR ? truth(s) : null) })), null, 'zwei Tage sind zu wenig');
  const single = scene(() => 3);
  for (const part of [single.history.fresh, single.history.dayAhead]) for (const m of MODELS.slice(1)) delete part[m];
  assert.equal(computeAdjustment(single), null, 'ein Modell allein ist kein Vergleich');
  const noBase = scene(() => 3);
  noBase.place.best_match = noBase.place.best_match.map(() => null);
  assert.ok(computeAdjustment(noBase).deltas.every((d) => d === 0), 'ohne Ausgangswert keine Abweichung');
});

test('fällt ein Modell nach einigen Tagen weg, rechnen die übrigen weiter', () => {
  const input = scene((m, s, k) => 2 + k);
  input.place.icon_seamless = input.place.icon_seamless.map((v, i) => (i > 100 ? null : v));
  const { deltas } = computeAdjustment(input);
  assert.ok(deltas.every(Number.isFinite));
  near(deltas[101], deltas[99], 0.5);
});

test('die genannte Verbesserung ist nicht geschönt: gelernt wird nur aus den Tagen davor', () => {
  const { history, observed } = scene((m, s, k) => 3 + noise(s, k, 0.5));
  const skill = rateSkill(history.times, history.dayAhead, observed, NOW_S);
  assert.equal(skill.hours, 120);
  near(skill.service, 3, 0.2);
  assert.ok(skill.app < 1 && skill.app > 0.05, String(skill.app));
  // Dreht sich der Fehler erst heute um, muss die App schlechter abschneiden als der Dienst
  const turned = scene((m, s) => (s > NOW_S - 48 * HOUR ? -3 : 3));
  const worse = rateSkill(turned.history.times, turned.history.dayAhead, turned.observed, NOW_S, 2);
  assert.ok(worse.app > worse.service + 0.5, `${worse.app} gegen ${worse.service}`);
});

// --- Vorhersage anpassen --------------------------------------------------------------------------------------

function forecastAnswer() {
  const time = hoursOf('2026-07-15', 2, 1);
  const warm = series(time, (i) => 10 + (i % 24));
  return prepareForecast({
    elevation: 700, utc_offset_seconds: 7200,
    current: { time: '2026-07-15T14:15', interval: 900, temperature_2m: 24.3, apparent_temperature: 23, precipitation: 0.2, weather_code: 61 },
    minutely_15: { time: ['2026-07-15T14:15', '2026-07-15T14:30'], temperature_2m: [24.3, 24.5], precipitation: [0, 0], weather_code: [1, 1] },
    hourly: {
      time, temperature_2m: warm, apparent_temperature: warm.map((v) => v - 1), relative_humidity_2m: series(time, 50), precipitation: series(time, 0.4), snowfall: series(time, 0),
      weather_code: series(time, 61), wind_speed_10m: series(time, 9), wind_gusts_10m: series(time, 20), pressure_msl: series(time, 1015)
    },
    daily: { time: ['2026-07-15', '2026-07-16'], sunrise: ['2026-07-15T05:30', '2026-07-16T05:31'], sunset: ['2026-07-15T21:15', '2026-07-16T21:14'], temperature_2m_max: [33.8, 33.8], temperature_2m_min: [9.4, 9.4] }
  });
}
const adjustment = (delta) => {
  const times = range(-24, 72);
  return { times, deltas: times.map((s) => (typeof delta === 'function' ? delta(s) : delta)), share: 0.3, anchor: 0.5, shares: { best_match: 1 }, skill: null, stationName: 'Kempten', network: 'DWD', url: 'https://www.dwd.de/', distanceKm: 1.4 };
};

test('nur die Temperatur und was aus ihr folgt ändert sich, das Original bleibt', () => {
  const weather = forecastAnswer();
  const before = structuredClone(weather);
  const local = applyLocalTemperature(weather, adjustment(-1.5));
  assert.deepEqual(weather, before, 'die Vorhersage des Dienstes ist unverändert');
  assert.equal(local.hourly.temperature_2m[14], 22.5);
  assert.equal(local.hourly.apparent_temperature[14], 21.5);
  assert.ok(local.hourly.dew_point_2m[14] < weather.hourly.dew_point_2m[14]);
  assert.deepEqual([local.current.temperature_2m, local.minutely_15.temperature_2m], [22.8, [22.8, 23]]);
  assert.deepEqual([local.daily.temperature_2m_max[0], local.daily.temperature_2m_min[0]], [32.3, 7.9], 'die Spitzen zwischen den Stunden wandern mit');
  for (const key of ['precipitation', 'snowfall', 'weather_code', 'wind_speed_10m', 'wind_gusts_10m', 'relative_humidity_2m', 'pressure_msl', 'snowfall_height']) assert.deepEqual(local.hourly[key], weather.hourly[key], key);
  assert.deepEqual([local.current.precip_rate, local.current.weather_code], [weather.current.precip_rate, weather.current.weather_code]);
});

test('Tageswerte sind nie milder als die angepassten Stunden', () => {
  const weather = forecastAnswer();
  // Nur die Nacht wird kälter, die Stunde des Tiefstwerts wechselt
  const local = applyLocalTemperature(weather, adjustment((s) => ((s / HOUR + 2) % 24 === 5 ? -9 : 0)));
  assert.equal(local.hourly.temperature_2m[5], 6);
  assert.equal(local.daily.temperature_2m_min[0], 6);
  assert.equal(local.daily.temperature_2m_max[0], 33.8);
});

test('ohne Anpassung und bei einer Ersatzvorhersage bleibt alles, wie es ist', () => {
  const weather = forecastAnswer();
  assert.equal(applyLocalTemperature(weather, null), weather);
  const fallback = { ...weather, _provider: { id: 'dwd' } };
  assert.equal(applyLocalTemperature(fallback, adjustment(2)), fallback);
});

test('der Vergleich mit der Messung nennt den Wert des Dienstes, nicht den schon angepassten', () => {
  const measurement = { temperature: 20, windKmh: null, timeMs: Date.parse('2026-07-15T12:00:00Z') };
  const [row] = compareWithMeasurement(applyLocalTemperature(forecastAnswer(), adjustment(-3)), measurement);
  assert.deepEqual([row.measured, row.forecast, row.diff], [20, 24, -4]);
});

// --- Laden ------------------------------------------------------------------------------------------------------

test('Adressen: Ort und Station in einem Abruf, gerundet; in der Schweiz mit dem dortigen Modell', () => {
  const models = modelsFor(47.7265, 10.3139);
  assert.equal(models.length, 8);
  assert.ok(modelsFor(46.8, 9.83).includes('meteoswiss_icon_seamless'));
  const station = { lat: 47.72334, lon: 10.33481, elevation: 705 };
  const runs = new URL(modelRunsUrl({ lat: 47.72649, lon: 10.31391, elevation: 674.4 }, station, models)).searchParams;
  assert.deepEqual([runs.get('latitude'), runs.get('longitude'), runs.get('elevation')], ['47.726,47.723', '10.314,10.335', '674,705']);
  assert.equal(new URL(pastRunsUrl(station, models)).searchParams.get('hourly'), 'temperature_2m,temperature_2m_previous_day1');
});

test('Laden: vom Messwert bis zur Anpassung, Ausfälle ändern nichts', async () => {
  const place = { lat: 47.7265, lon: 10.3139, elevation: 674 };
  const measurement = { temperature: truth(NOW_S), timeMs: NOW_S * 1000, distanceKm: 0, heightDiffM: 0, stationName: 'Kempten', network: 'DWD', url: 'https://www.dwd.de/', station: { historyId: 'DE:02559', lat: 47.72, lon: 10.33, elevation: 705 } };
  const input = scene(() => 2);
  const named = (models, key) => Object.fromEntries(Object.entries(models).map(([m, values]) => [`${key}_${m}`, values]));
  const run = { hourly: { time: input.times, ...named(input.place, 'temperature_2m') } };
  const past = { hourly: { time: input.history.times, ...named(input.history.fresh, 'temperature_2m'), ...named(input.history.dayAhead, 'temperature_2m_previous_day1') } };
  const measured = {
    sources: [{ id: 1, dwd_station_id: '02559' }],
    weather: input.history.times.map((s) => ({ source_id: 1, timestamp: new Date(s * 1000).toISOString(), temperature: truth(s) }))
  };
  const options = { nowMs: NOW_S * 1000 };
  net = mockFetch([['previous-runs-api', past], ['api.open-meteo.com', [run, run]], ['brightsky', measured]]);
  const result = await loadLocalTemperature(place, measurement, options);
  near(result.deltas[30], -1.6, 0.2);
  assert.equal(result.stationName, 'Kempten');
  assert.equal(await loadLocalTemperature(place, { ...measurement, station: null }, options), null, 'Station ohne Messreihe');
  assert.equal(await loadLocalTemperature(place, null, options), null, 'keine Station in der Nähe');
  net.restore();
  await clearHttpCache();
  net = mockFetch([['previous-runs-api', past], ['api.open-meteo.com', [run, run]], ['brightsky', { sources: [], weather: [] }]]);
  assert.equal(await loadLocalTemperature(place, measurement, options), null, 'keine Messreihe');
});

test('fehlen die Werte von AIFS, rechnen die übrigen Modelle weiter', () => {
  const input = scene(() => 3);
  for (const part of [input.place, input.station, input.history.fresh, input.history.dayAhead]) part.ecmwf_aifs025_single = part.ecmwf_aifs025_single.map(() => null);
  const result = computeAdjustment(input);
  near(result.deltas[30], -2.3, 0.2);
  assert.equal('ecmwf_aifs025_single' in result.shares, false);
});

test('ein frisch geöffneter Ort kostet bei Open-Meteo nicht mehr als geplant', () => {
  for (const place of [{ lat: 47.7265, lon: 10.3139, elevation: 674 }, { lat: 46.8, lon: 9.83, elevation: 1560 }]) {
    const models = modelsFor(place.lat, place.lon);
    assert.ok(models.includes('ecmwf_aifs025_single') && !models.includes('ecmwf_ifs025'), 'AIFS ersetzt das IFS');
    const cost = [buildForecastUrl(place), modelRunsUrl(place, place, models), pastRunsUrl(place, models)].reduce((sum, url) => sum + requestWeight(url), 0);
    assert.ok(cost <= 8.7, `${cost} Abrufe`);
  }
});

test('Vorhersage und Modelle laden zusammen neu, ein zweites Neuladen kostet nichts', async (t) => {
  let now = NOW_S * 1000;
  t.mock.method(Date, 'now', () => now);
  const place = { lat: 47.7265, lon: 10.3139, elevation: 674 };
  const measurement = { temperature: 20, timeMs: now, distanceKm: 0, heightDiffM: 0, station: { historyId: 'DE:02559', lat: 47.72, lon: 10.33, elevation: 705 } };
  const time = hoursOf('2026-07-15', 2, 1);
  const day = { utc_offset_seconds: 7200, hourly: { time, temperature_2m: time.map(() => 20) }, daily: { time: ['2026-07-15', '2026-07-16'] } };
  net = mockFetch([['previous-runs-api', {}], ['brightsky', {}], ['past_days=1&forecast_days=11', [{}, {}]], ['api.open-meteo.com', day]]);
  const loaded = async (options) => {
    const before = net.calls.length;
    await fetchForecast(place, options);
    now += 3000; // Die Modelle kommen erst nach der Messung an die Reihe
    await loadLocalTemperature(place, measurement, options);
    now -= 3000;
    const calls = net.calls.slice(before).filter((url) => url.includes('//api.open-meteo.com'));
    return [calls.filter((url) => !url.includes('models=')).length, calls.filter((url) => url.includes('models=')).length];
  };
  assert.deepEqual(await loaded(), [1, 1]);
  assert.deepEqual(await loaded({ forceRefresh: true }), [0, 0], 'gleich danach von Hand');
  now += 11 * 60000;
  assert.deepEqual(await loaded({ forceRefresh: true }), [1, 1], 'nach elf Minuten von Hand');
  now += 59 * 60000;
  assert.deepEqual((await loaded())[0], 0, 'vor Ablauf der Stunde bleibt die Vorhersage');
  now += 61 * 60000;
  assert.deepEqual(await loaded(), [1, 1], 'nach einer Stunde von selbst');
});

test('Messreihen aller Netze: nur eigene Werte, volle Stunden, Lücken bleiben', async () => {
  assert.deepEqual(parseDwdHistory({
    sources: [{ id: 1, dwd_station_id: '02559' }, { id: 2, dwd_station_id: '02559' }, { id: 9, dwd_station_id: '00001' }],
    weather: [
      { source_id: 1, timestamp: '2026-07-01T10:00:00+00:00', temperature: 20 }, { source_id: 2, timestamp: '2026-07-01T11:00:00+00:00', temperature: 21 },
      { source_id: 1, timestamp: '2026-07-01T12:00:00+00:00', temperature: 22, fallback_source_ids: { temperature: 9 } }, { source_id: 1, timestamp: '2026-07-01T13:00:00+00:00', temperature: null }
    ]
  }, '02559').map(([, v]) => v), [20, 21], 'der Wert einer anderen Station füllt keine Lücke');
  assert.deepEqual(parseTawesHistory({
    timestamps: ['2026-07-01T10:00+00:00', '2026-07-01T10:10+00:00', '2026-07-01T11:00+00:00'], features: [{ properties: { parameters: { TL: { data: [14.1, 14.5, null] } } } }]
  }), [[Date.parse('2026-07-01T10:00Z') / 1000, 14.1]]);
  assert.deepEqual(parseSwissHistory(';80.8;4.1\nDAV;27.12.2026 22:00;-2.5;-2.7;\nDAV;27.12.2026 23:00;;-2.8;\n'), [[Date.parse('2026-12-27T22:00Z') / 1000, -2.5]]);
  const reports = parseAirportReports('station,valid,tmpc\nENGM,2026-12-14 01:50,-9.00\nENGM,2026-12-14 00:50,-10.00\nENGM,2026-12-14 02:50,\nESSA,2026-12-14 00:20,1.00\n');
  assert.deepEqual(reports.ENGM.map(([, v]) => v), [-10, -9]);
  const hours = toFullHours([...reports.ENGM, [Date.parse('2026-12-14T01:05Z') / 1000, -9.5], ...reports.ESSA]);
  assert.deepEqual([...hours.values()], [-9.5, -9], 'zehn vor zählt zur vollen Stunde, die nähere Meldung gewinnt, zwanzig nach zählt nicht');
  assert.equal((await fetchStationHistory('XX:1')).size, 0);
});

test('Flughäfen: Kennungen statt Koordinaten, Schweizer Datei nur vom Ende', async () => {
  const url = airportReportsUrl(['EGLL', 'EGLC'], NOW_S * 1000);
  assert.ok(url.includes('station=EGLL&station=EGLC&data=tmpc&sts=2026-06-30T00:00Z&ets=2026-07-16T00:00Z'), url);
  assert.doesNotMatch(url, /[?&](lat|lon)=/);
  net = mockFetch([['meteoschweiz', () => new Response('DAV;14.07.2026 23:00;9.5;9.2;')]]);
  let range = '';
  const inner = globalThis.fetch;
  globalThis.fetch = (input, init) => { range = init.headers.Range; return inner(input, init); };
  assert.deepEqual([...await fetchStationHistory('CH:DAV', { nowMs: NOW_S * 1000 })], [[Date.parse('2026-07-14T23:00Z') / 1000, 9.5]]);
  assert.equal(range, 'bytes=-60000');
});
