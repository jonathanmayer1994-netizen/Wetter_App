import test from 'node:test';
import assert from 'node:assert/strict';
import {
  altitudeSteps, completeLayers, computeWetBulbTemp, findInversion, heightDuring, interpolateLayer, pressureAtHeight, pressureLayers, pressureLevelsFor, snowLineWhenWet
} from '../core/alpinePhysics.js';

/** Eine Stunde mit drei Druckflächen; Temperaturen auf 925, 850 und 700 hPa */
function layers(t925, t850, t700, rh = 95, extra = {}) {
  const h = {
    time: ['2026-12-01T12:00', '2026-12-01T13:00'],
    temperature_925hPa: [t925, t925], temperature_850hPa: [t850, t850], temperature_700hPa: [t700, t700],
    relative_humidity_925hPa: [rh, rh], relative_humidity_850hPa: [rh, rh], relative_humidity_700hPa: [rh, rh],
    geopotential_height_850hPa: [1500, 1500], ...extra
  };
  completeLayers(h);
  return h;
}

test('Feuchtkugeltemperatur: gesättigt gleich der Lufttemperatur, sonst darunter', () => {
  assert.ok(Math.abs(computeWetBulbTemp(10, 100) - 10) < 0.4);
  assert.ok(Math.abs(computeWetBulbTemp(20, 50) - 13.7) < 0.3, 'Tabellenwert 13,7 °C');
  assert.ok(computeWetBulbTemp(5, 50, 700) < computeWetBulbTemp(5, 50), 'in der Höhe verdunstet es schneller');
  assert.equal(computeWetBulbTemp(null, 50), null);
  assert.equal(computeWetBulbTemp(5, undefined), null, 'ohne Feuchte kein angenommener Wert');
});

test('Höhen der Druckflächen folgen der barometrischen Höhenformel', () => {
  const h = layers(3, -1, -10);
  const z = pressureLayers(h, 0).map((l) => l.z);
  assert.equal(z[1], 1500);
  assert.ok(Math.abs(z[0] - 825) < 20, `925 hPa bei ${z[0]} m`);
  assert.ok(Math.abs(z[2] - 3040) < 40, `700 hPa bei ${z[2]} m`);
});

test('Nullgradgrenze liegt zwischen den Schichten, Schneefallgrenze darunter', () => {
  const h = layers(3, -1, -10);
  assert.ok(h.freezing_level_height[0] > 1250 && h.freezing_level_height[0] < 1400, String(h.freezing_level_height[0]));
  assert.ok(h.snowfall_height[0] < h.freezing_level_height[0]);
  const dry = layers(3, -1, -10, 40);
  assert.ok(dry.snowfall_height[0] < h.snowfall_height[0], 'in trockener Luft schmilzt Schnee später und fällt tiefer hinab');
});

test('liegt alles unter null Grad, reichen beide Grenzen bis zum Boden', () => {
  const h = layers(-8, -10, -18);
  assert.deepEqual([h.freezing_level_height[0], h.snowfall_height[0]], [0, 0]);
});

test('ohne Schichten gilt für die Nullgradgrenze der Wert des Dienstes, die Schneefallgrenze bleibt offen', () => {
  const h = { time: ['a'], freezing_level_height: [2140.4] };
  completeLayers(h);
  assert.deepEqual([h.freezing_level_height[0], h.snowfall_height[0]], [2140, null]);
});

test('eine Schneefallgrenze gibt es nur in Stunden mit Niederschlag, als Mittel aus Anfang und Ende', () => {
  const h = { precipitation: [0, 0, 0.5, 1, 0], snowfall_height: [900, 1100, 1300, 1500, 1700] };
  assert.deepEqual(snowLineWhenWet(h, 0, 5), { min: 1200, max: 1400 });
  assert.equal(heightDuring({ snowfall_height: [null, 800] }, 'snowfall_height', 1), 800, 'ein Wert genügt');
  assert.equal(heightDuring({ snowfall_height: [null, null] }, 'snowfall_height', 1), null);
  assert.equal(snowLineWhenWet({ precipitation: [0, 0], snowfall_height: [900, 900] }, 0, 2), null);
});

test('freie Luft zwischen zwei Druckflächen, außerhalb nichts Erfundenes', () => {
  const list = [
    { hpa: 850, z: 1500, temp: 4, rh: 80, wind: 20, dir: 350 },
    { hpa: 700, z: 3000, temp: -6, rh: 40, wind: 40, dir: 30 }
  ];
  const mid = interpolateLayer(list, 2250);
  assert.deepEqual([mid.temp, mid.rh, mid.wind, mid.dir], [-1, 60, 30, 10], 'Windrichtung dreht über Nord');
  assert.ok(mid.pressure > 765 && mid.pressure < 778);
  assert.equal(interpolateLayer(list, 1200), null);
  assert.equal(interpolateLayer(list, 3300), null);
});

test('Höhenstufen und Druckflächen passen zum Berg', () => {
  assert.deepEqual(altitudeSteps(2224), [2000, 1500, 1000]);
  assert.deepEqual(altitudeSteps(4478), [4000, 3000, 2000]);
  assert.deepEqual(pressureLevelsFor(2224), [925, 850, 700]);
  assert.ok(pressureLevelsFor(4478).includes(500));
});

test('Luftdruck am Ort', () => {
  assert.equal(pressureAtHeight(1013.25, 15, 0), 1013.3);
  assert.ok(Math.abs(pressureAtHeight(1013.25, 8.5, 1000) - 898.7) < 0.5, 'Normatmosphäre in 1.000 m');
  assert.equal(pressureAtHeight(1013, 15, null), null);
});

test('Inversion: oben wärmer als unten, mit und ohne Wolkendecke', () => {
  const h = layers(-2, 4, -5, 98);
  assert.equal(findInversion(h, 0).strengthC, 6);
  assert.equal(findInversion(h, 0).cloudLayer, false, 'auch oben feucht');
  const fog = layers(-2, 4, -5, 98, { relative_humidity_850hPa: [30, 30] });
  assert.equal(findInversion(fog, 0).cloudLayer, true);
  assert.equal(findInversion(layers(6, 1, -8), 0), null);
});
