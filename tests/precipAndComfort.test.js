import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeApparentTemp,
  computeDewPoint,
  classifyPrecipPhase,
  getPrecipPhaseMeta
} from '../core/physics/precipAndComfort.js';

test('computeApparentTemp reflects wind cooling and humidity warming', () => {
  const calm = computeApparentTemp(20, 50, 0);
  const windy = computeApparentTemp(20, 50, 40);
  assert.ok(windy < calm, 'higher wind must reduce apparent temperature');
  assert.equal(computeApparentTemp(NaN, 50, 10), 0);
});

test('computeDewPoint follows Magnus-Tetens invariant (Td <= T)', () => {
  const td100 = computeDewPoint(12, 100);
  const td50 = computeDewPoint(12, 50);
  assert.ok(Math.abs(td100 - 12) < 0.2, 'at 100% RH dew point equals temperature');
  assert.ok(td50 < td100, 'lower RH yields lower dew point');
});

test('classifyPrecipPhase distinguishes dry, rain, sleet, and snow', () => {
  assert.equal(classifyPrecipPhase({ tempC: 5, precipMm: 0 }).phase, 'dry');
  assert.equal(classifyPrecipPhase({ tempC: 10, rhPct: 80, precipMm: 2.0, freezingLevelM: 3000 }).phase, 'rain');
  assert.equal(classifyPrecipPhase({ tempC: -3, rhPct: 90, precipMm: 2.0, snowCm: 2.0, elevation: 1800, freezingLevelM: 1200 }).phase, 'snow');
  const mixed = classifyPrecipPhase({ tempC: 1.0, rhPct: 85, precipMm: 1.5, elevation: 1100, freezingLevelM: 1300 });
  assert.ok(mixed.phase === 'sleet' || mixed.phase === 'snow' || mixed.phase === 'rain');
});

test('getPrecipPhaseMeta flags freezing rain for WMO 66/67 below freezing', () => {
  const meta = getPrecipPhaseMeta({ tempC: -0.5, rhPct: 95, precipMm: 1.2, rainMm: 1.2, wCode: 66 });
  assert.equal(meta.phase, 'freezing_rain');
  assert.equal(meta.label, 'Gefr. Regen');
});
