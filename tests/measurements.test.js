import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  compactAlbinaStations, compactMeteoSwissLayer, compareStation, fetchNearbyMeasurement, isInSwitzerland, isMeasurementFresh, lv95ToWgs84, parseBrightSkyCurrent,
  parseBrightSkyHourly, parseTawes, pickAlbina, pickBrightSkySource, pickMeteoSwiss, prettyStationName, rankStations
} from '../core/measurements.js';
import { clearHttpCache } from '../httpClient.js';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
beforeEach(clearHttpCache);
let net = null;
afterEach(() => { net?.restore(); net = null; });

const NOW = Date.parse('2026-07-01T12:20:00Z');
const KEMPTEN = { lat: 47.7265, lon: 10.3139, elevation: 674, country: 'DE' };
const near = (place, km, elevation, extra = {}) => ({ lat: place.lat + km / 111.2, lon: place.lon, elevation, ...extra });

test('vergleichbar ist nur, was nah genug steht und ähnlich hoch liegt', () => {
  assert.deepEqual(compareStation(KEMPTEN, near(KEMPTEN, 10, 800)), { ok: true, distanceKm: 10, heightDiffM: 126 });
  assert.equal(compareStation(KEMPTEN, near(KEMPTEN, 16, 674)).ok, false, 'im Bergland höchstens 15 km');
  assert.equal(compareStation(KEMPTEN, near(KEMPTEN, 5, 900)).ok, false, 'höchstens 200 m Unterschied');
  const lowland = { lat: 52.5, lon: 13.4, elevation: 40 };
  assert.equal(compareStation(lowland, near(lowland, 22, 60)).ok, true, 'im Tiefland bis 25 km');
  assert.equal(compareStation(lowland, near(lowland, 22, 180)).ok, false);
  assert.equal(compareStation({ ...KEMPTEN, elevation: null }, near(KEMPTEN, 5, 900)).ok, false);
  const names = rankStations(KEMPTEN, [near(KEMPTEN, 8, 674, { name: 'weiter' }), near(KEMPTEN, 5, 824, { name: 'höher' }), near(KEMPTEN, 90, 674, { name: 'fern' })]).map((r) => r.station.name);
  assert.deepEqual(names, ['weiter', 'höher'], '150 m Höhe zählen wie 7,5 km');
});

test('Stationsnamen werden lesbar', () => {
  assert.equal(prettyStationName('MUENCHEN-STADT'), 'München-Stadt');
  assert.equal(prettyStationName('GARMISCH-PARTENKIRCH'), 'Garmisch-Partenkirchen');
  assert.equal(prettyStationName('SOEST'), 'Soest');
  assert.equal(prettyStationName('Zugspitze'), 'Zugspitze');
  assert.equal(prettyStationName('NEUBURG AN DER DONAU'), 'Neuburg an der Donau');
  assert.equal(prettyStationName(''), '');
});

const brightSky = (weather = {}, height = 705) => ({
  weather: { source_id: 7, timestamp: '2026-07-01T12:10:00Z', temperature: 21.34, relative_humidity: 55, wind_speed_10: 9, wind_gust_speed_10: 21, wind_direction_10: 250, precipitation_10: 0, precipitation_60: 0.4, ...weather },
  sources: [{ id: 7, lat: 47.7233, lon: 10.3348, height, station_name: 'KEMPTEN', observation_type: 'synop' }, { id: 9, lat: 47.8, lon: 10.4, height: 700, station_name: 'ANDERE' }]
});

test('Bright Sky: nur Werte, die genau diese Station gemessen hat', () => {
  const measured = parseBrightSkyCurrent(brightSky({ fallback_source_ids: { wind_speed_10: 9, wind_gust_speed_10: 9 } }), KEMPTEN);
  assert.equal(measured.stationName, 'Kempten');
  assert.equal(measured.network, 'Deutscher Wetterdienst');
  assert.deepEqual([measured.temperature, measured.windKmh, measured.gustKmh, measured.precipitation60], [21.3, null, null, 0.4]);
  assert.equal(measured.heightDiffM, 31);
  assert.equal(parseBrightSkyCurrent(brightSky({}, 1500), KEMPTEN), null, 'eine Bergstation gilt nicht für das Tal');
  assert.equal(parseBrightSkyCurrent({ weather: {}, sources: [] }, KEMPTEN), null);
});

test('stündlich meldende Stationen helfen, wenn keine alle zehn Minuten misst', () => {
  const sources = { sources: [
    { id: 1, lat: 47.73, lon: 10.33, height: 700, station_name: 'ALT', observation_type: 'current', last_record: '2026-06-01T00:00:00Z' },
    { id: 2, lat: 47.78, lon: 10.33, height: 700, station_name: 'AKTUELL', observation_type: 'current', last_record: '2026-07-01T12:00:00Z' },
    { id: 3, lat: 47.73, lon: 10.32, height: 700, station_name: 'VORHERSAGE', observation_type: 'forecast', last_record: '2026-07-09T12:00:00Z' }
  ] };
  const station = pickBrightSkySource(sources, KEMPTEN, NOW);
  assert.equal(station.id, 2);
  const rows = { weather: [
    { source_id: 2, timestamp: '2026-07-01T11:00:00Z', temperature: 19 }, { source_id: 2, timestamp: '2026-07-01T12:00:00Z', temperature: 20 },
    { source_id: 5, timestamp: '2026-07-01T12:00:00Z', temperature: 99 }, { source_id: 2, timestamp: '2026-07-01T13:00:00Z', temperature: null, wind_speed: null }
  ] };
  const measured = parseBrightSkyHourly(rows, station, KEMPTEN);
  assert.deepEqual([measured.temperature, measured.timeMs], [20, Date.parse('2026-07-01T12:00:00Z')]);
  assert.equal(parseBrightSkyHourly({ weather: [] }, station, KEMPTEN), null);
});

test('Österreich: Wind kommt in m/s, eine Station ohne Temperatur wird übersprungen', () => {
  const place = { lat: 47.26, lon: 11.39, elevation: 580 };
  const stations = [{ id: '1', name: 'Ohne Wert', lat: 47.26, lon: 11.38, elevation: 578 }, { id: '2', name: 'Innsbruck-Univ.', lat: 47.26, lon: 11.384, elevation: 578 }];
  const feature = (station, values) => ({ properties: { station, parameters: Object.fromEntries(Object.entries(values).map(([key, v]) => [key, { data: [v] }])) } });
  const measured = parseTawes({
    timestamps: ['2026-07-01T12:10+00:00'],
    features: [feature('1', { TL: null }), feature('2', { TL: 24.6, RF: 41, FF: 5, FFX: 10, DD: 90, RR: 0 })]
  }, stations, place);
  assert.deepEqual([measured.stationName, measured.temperature, measured.windKmh, measured.gustKmh, measured.precipitation10], ['Innsbruck-Univ.', 24.6, 18, 36, 0]);
});

test('Schweiz: Landeskoordinaten, Stationskennung und eigene Werte der Station', () => {
  const bern = lv95ToWgs84(2600000, 1200000);
  assert.ok(Math.abs(bern.lat - 46.9511) < 0.0005 && Math.abs(bern.lon - 7.4386) < 0.0005);
  const layer = (rows) => compactMeteoSwissLayer({ features: rows.map(([id, x, y, value, altitude, extra]) => ({
    id, geometry: { coordinates: [x, y] }, properties: { station_name: id === 'ARO' ? 'Arosa' : id, value, altitude, reference_ts: '2026-07-01T12:10:00Z', ...extra }
  })) });
  const temperature = layer([['ARO', 2771030, 1184826, 12.4, '1878.0'], ['DAV', 2783514, 1187458, 14, 1594], ['XXX', 2771030, 1184826, null, 1800]]);
  assert.equal(temperature.length, 2, 'ohne Messwert keine Station');
  const measured = pickMeteoSwiss(temperature, layer([['DAV', 2783514, 1187458, 30, 1594], ['ARO', 2771030, 1184826, 11, 1878, { wind_direction: 200 }]]), null, { lat: 46.78, lon: 9.68, elevation: 1830 });
  assert.deepEqual([measured.stationName, measured.temperature, measured.windKmh, measured.windDirection, measured.gustKmh], ['Arosa', 12.4, 11, 200, null]);
  assert.equal(isInSwitzerland(46.95, 7.44), true);
  assert.equal(isInSwitzerland(47.72, 10.31), false);
  assert.equal(isInSwitzerland(47.5, 9.74), false, 'Bregenz liegt in Österreich');
});

test('Lawinenwarndienste: nur frische Stationen mit Temperatur', () => {
  const stations = compactAlbinaStations({ features: [
    { id: 'a', geometry: { coordinates: [11.3, 47.0, 2100] }, properties: { name: 'Alt', LT: -3, date: '2026-07-01T08:00:00Z' } },
    { id: 'b', geometry: { coordinates: [11.31, 47.01, 2150] }, properties: { name: 'Neu', LT: '4.26', WG: 12, HS: 0, operator: 'Lawinenwarndienst Tirol', date: '2026-07-01T12:00:00Z' } },
    { id: 'c', geometry: { coordinates: [11.3, 47.0] }, properties: { name: 'Ohne Höhe', LT: 1 } }
  ] });
  assert.equal(stations.length, 2);
  const measured = pickAlbina(stations, { lat: 47.0, lon: 11.3, elevation: 2120 }, NOW);
  assert.deepEqual([measured.stationName, measured.temperature, measured.windKmh, measured.network], ['Neu', 4.3, 12, 'Lawinenwarndienst Tirol']);
});

test('eine Messung zählt höchstens 90 Minuten', () => {
  const aged = (minutes) => ({ timeMs: NOW - minutes * 60000 });
  assert.equal(isMeasurementFresh(aged(80), NOW), true);
  assert.equal(isMeasurementFresh(aged(100), NOW), false);
  assert.equal(isMeasurementFresh(aged(-30), NOW), false, 'aus der Zukunft kommt keine Messung');
  assert.equal(isMeasurementFresh(null, NOW), false);
});

test('fällt der Stationsdienst aus, gibt es keine Messung statt einer erfundenen', async (t) => {
  t.mock.method(console, 'warn', () => {});
  net = mockFetch([['api.brightsky.dev', 500], ['geosphere', 500]]);
  assert.equal(await fetchNearbyMeasurement(KEMPTEN, { nowMs: NOW }), null);
  assert.equal(await fetchNearbyMeasurement({ ...KEMPTEN, elevation: null }, { nowMs: NOW }), null, 'ohne Höhe ist kein Vergleich möglich');
  net.restore();
  net = mockFetch([['current_weather', brightSky()]]);
  const measured = await fetchNearbyMeasurement(KEMPTEN, { nowMs: NOW, forceRefresh: true });
  assert.equal(measured.temperature, 21.3);
  assert.equal(net.calls.length, 1, 'passt die Station, werden keine weiteren Netze gefragt');
});
