import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { isSamePlace } = await import('../core/contracts.js');
const { fetchElevation, fetchPlaceName, isMountainPlace, parseCoordinates, placeAt, searchPlaces } = await import('../core/geocoding.js');
const { placesForOffline } = await import('../core/offlinePlaces.js');
const { forgetLocation, isExamplePlace, rememberChosenPlace, rememberLocation, startPlace } = await import('../core/startPlace.js');
const { state } = await import('../core/state.js');
const { isFavorite, toggleFavoriteLocation } = await import('../features/favorites.js');
const { clearHttpCache } = await import('../httpClient.js');

beforeEach(clearHttpCache);
let net = null;
afterEach(() => { net?.restore(); net = null; });

const hit = (name, extra = {}) => ({ name, latitude: 47.5, longitude: 10.3, elevation: 700, feature_code: 'PPL', country_code: 'DE', country: 'Deutschland', admin1: 'Bayern', ...extra });

test('die Suche zeigt bekannte Orte und passende Gipfel vor unbekannten Weilern', async () => {
  net = mockFetch([['geocoding-api', { results: [
    hit('Münchenbernsdorf', { population: 3200 }), hit('Münchén', { country_code: 'BR', country: 'Brasilien', population: 0 }),
    hit('München', { population: 1260391, feature_code: 'PPLA', postcodes: ['80331', '80333'] }), hit('München', { population: 0, admin1: 'Brandenburg' })
  ] }]]);
  const names = (await searchPlaces('München')).map((p) => [p.name, p.regionLabel]);
  assert.deepEqual(names[0], ['München', 'Bayern, Deutschland']);
  assert.equal(names.at(-1)[0], 'Münchén');
  assert.ok(net.calls[0].includes('name=M%C3%BCnchen&count=100'));
  net.restore();
  net = mockFetch([['geocoding-api', { results: [hit('Watzmannhaus', { feature_code: 'HTL', population: 0, elevation: 1930 }), hit('Watzmann', { feature_code: 'MT', elevation: 2713, admin3: 'Berchtesgadener Land', postcodes: ['83471'] })] }]]);
  const [peak] = await searchPlaces('Watzmann');
  assert.deepEqual([peak.name, peak.isMountain, peak.elevation, peak.postcode, peak.regionLabel], ['Watzmann', true, 2713, '', 'Berchtesgadener Land · Bayern, Deutschland']);
});

test('höchstens zehn Treffer, keine Treffer ergeben eine leere Liste', async () => {
  net = mockFetch([['Neustadt', { results: Array.from({ length: 40 }, (_, i) => hit(`Neustadt ${i}`, { population: i })) }], ['Xyz', {}]]);
  assert.equal((await searchPlaces('Neustadt')).length, 10);
  assert.deepEqual(await searchPlaces('Xyz'), []);
});

test('was als Berg gilt', () => {
  const cases = [['MT', 2962, true], ['HLL', 480, false], ['PK', null, true], ['PPL', 1900, false], ['HTL', 1930, true], ['RSTN', 900, false], ['', null, false]];
  for (const [type, height, expected] of cases) assert.equal(isMountainPlace(type, height), expected, `${type} ${height}`);
});

test('Koordinaten in der Suche', () => {
  assert.deepEqual(parseCoordinates('47.42, 10.98'), { lat: 47.42, lon: 10.98 });
  assert.deepEqual(parseCoordinates(' -33.9 151.2 '), { lat: -33.9, lon: 151.2 });
  for (const text of ['Kempten', '47.42', '95, 10', '47, 200', '87435 Kempten']) assert.equal(parseCoordinates(text), null, text);
});

test('eine unbekannte Höhe bleibt unbekannt', async () => {
  net = mockFetch([['latitude=47.421', { elevation: [2955.4] }], ['latitude=10.000', { elevation: [-9999] }], ['latitude=20.000', 500]]);
  assert.equal(await fetchElevation(47.4211, 10.9853), 2955);
  assert.equal(await fetchElevation(10, 10), null);
  assert.equal(await fetchElevation(20, 10), null);
  assert.ok(net.calls[0].includes('latitude=47.421&longitude=10.985'), 'gerundet auf etwa 100 m');
  const summit = await placeAt({ lat: 47.4211, lon: 10.9853 });
  assert.deepEqual([summit.name, summit.elevation, summit.isMountain], ['47.421°, 10.985°', 2955, true]);
  assert.equal((await placeAt({ lat: 20, lon: 10 })).isMountain, false);
});

test('der Name des Standorts ist die Gemeinde; ohne Antwort bleibt er leer', async () => {
  net = mockFetch([['latitude=47.727', { locality: 'Kempten (Allgäu)', city: 'Kempten' }], ['latitude=48', 500]]);
  assert.equal(await fetchPlaceName(47.7265, 10.3139), 'Kempten (Allgäu)');
  assert.equal(await fetchPlaceName(48, 10), null);
});

test('Favoriten: derselbe Ort nur einmal, ein Nachbarort bleibt eigen, der Standort bekommt einen festen Namen', () => {
  const kempten = { name: 'Kempten', lat: 47.7265, lon: 10.3139, elevation: 674, country: 'Deutschland', isMountain: false };
  state.favorites = [];
  assert.equal(toggleFavoriteLocation(kempten), true);
  assert.equal(isFavorite({ ...kempten, lat: 47.7267 }), true);
  const neighbour = { ...kempten, name: 'Durach', lat: 47.695 };
  assert.equal(isFavorite(neighbour), false);
  toggleFavoriteLocation(neighbour);
  assert.deepEqual(state.favorites.map((f) => f.name), ['Kempten', 'Durach']);
  assert.equal(toggleFavoriteLocation(kempten), false);
  toggleFavoriteLocation({ ...kempten, name: 'Mein Standort (Kempten)', isGps: true, lat: 47.74 });
  assert.deepEqual(state.favorites.map((f) => [f.name, 'isGps' in f]), [['Durach', false], ['Kempten', false]]);
  assert.equal(isSamePlace(null, kempten), false);
});

test('für unterwegs: der geöffnete Ort und die ersten Favoriten, jeder nur einmal', () => {
  const place = (lat, name) => ({ name, lat, lon: 10, elevation: 700 });
  const favorites = [place(47, 'offen'), ...Array.from({ length: 8 }, (_, i) => place(48 + i / 10, `Ort ${i}`))];
  const names = placesForOffline(place(47.001, 'offen'), favorites).map((p) => p.name);
  assert.deepEqual(names, ['offen', 'Ort 0', 'Ort 1', 'Ort 2', 'Ort 3', 'Ort 4']);
  assert.deepEqual(placesForOffline(null, []), []);
});

test('Ort beim Öffnen: der eigene Standort, sonst der zuletzt gewählte, beim allerersten Mal ein Beispiel', () => {
  localStorage.clear();
  assert.deepEqual([startPlace().name, isExamplePlace()], ['Kempten (Allgäu)', true]);
  rememberChosenPlace({ name: 'Bamberg', lat: 49.8988, lon: 10.9028, elevation: 262 });
  assert.deepEqual([startPlace().name, isExamplePlace()], ['Bamberg', false]);
  rememberLocation({ name: 'Füssen', lat: 47.571, lon: 10.701, elevation: 808, isGps: true });
  assert.equal(startPlace().name, 'Füssen');
  forgetLocation();
  assert.equal(startPlace().name, 'Bamberg', 'ohne Erlaubnis zur Ortung gilt der letzte Standort nicht mehr');
});
