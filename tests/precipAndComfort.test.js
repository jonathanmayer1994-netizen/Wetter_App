import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeApparentTemp, computeDewPoint, describePhase, glazeLevel, isPlainPrecipCode, phaseFromCode, phaseFromSnowShare, snowShareFromWetBulb, wetBulbForPhase
} from '../core/physics/precipAndComfort.js';

test('gefühlte Temperatur sinkt mit dem Wind und steigt mit der Feuchte', () => {
  assert.ok(computeApparentTemp(20, 50, 40) < computeApparentTemp(20, 50, 0));
  assert.ok(computeApparentTemp(28, 80, 5) > computeApparentTemp(28, 30, 5));
  assert.equal(computeApparentTemp(NaN, 50, 10), null);
});

test('Taupunkt höchstens so hoch wie die Temperatur und nie ohne Feuchte', () => {
  assert.ok(Math.abs(computeDewPoint(12, 100) - 12) < 0.2);
  assert.ok(Math.abs(computeDewPoint(20, 50) - 9.3) < 0.2, 'Tabellenwert 9,3 °C');
  assert.equal(computeDewPoint(20), null);
});

test('die Niederschlagsart folgt dem Wettercode und den Mengen', () => {
  assert.equal(phaseFromCode(61, { precipMm: 2 }), 'rain');
  assert.equal(phaseFromCode(73, { precipMm: 2, snowCm: 1.4 }), 'snow');
  assert.equal(phaseFromCode(73, { precipMm: 2, snowCm: 0.7 }), 'sleet', 'ein Teil fällt als Regen');
  assert.equal(phaseFromCode(61, { precipMm: 1, snowCm: 0.7 }), 'snow', 'alles als Schnee');
  assert.equal(phaseFromCode(3), null);
  assert.equal(phaseFromCode(null), null);
});

test('Glatteis nur bei messbar flüssigem Niederschlag', () => {
  assert.equal(glazeLevel(66, 0.4), 2);
  assert.equal(glazeLevel(66), 2, 'Menge unbekannt: im Zweifel warnen');
  assert.equal(glazeLevel(56, 0), 1);
  assert.equal(glazeLevel(67, 1, 0.7), 1, 'fällt als Schnee');
  assert.equal(glazeLevel(61, 3), 0);
});

test('Feuchtkugeltemperatur: um die Schneefallgrenze bei 1 °C fällt beides', () => {
  const phaseAt = (wetBulb) => phaseFromSnowShare(snowShareFromWetBulb(wetBulb));
  assert.deepEqual([-3, 0.4, 0.5, 1, 1.5, 1.6, 8].map(phaseAt), ['snow', 'snow', 'sleet', 'sleet', 'sleet', 'rain', 'rain']);
  for (const phase of ['rain', 'sleet', 'snow']) {
    for (const wetBulb of [-4, 0.9, 6]) assert.equal(phaseAt(wetBulbForPhase(phase, wetBulb)), phase, `${phase} bei ${wetBulb} °C`);
  }
  assert.equal(wetBulbForPhase('rain', 5), 5, 'was schon passt, bleibt');
});

test('Glatteis und Gewitter hängen nicht nur von der Höhe ab', () => {
  assert.deepEqual([61, 68, 73, 85].map(isPlainPrecipCode), [true, true, true, true]);
  assert.deepEqual([null, 3, 56, 66, 95].map(isPlainPrecipCode), [false, false, false, false, false]);
});

test('Darstellung der Niederschlagsart', () => {
  assert.equal(describePhase('freezing_rain').label, 'Gefr. Regen');
  assert.equal(describePhase('freezing_rain').icon, '🌧️');
  assert.equal(describePhase('dry').label, 'Regen', 'ohne Angabe gilt Regen');
});
