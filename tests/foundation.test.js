import test from 'node:test';
import assert from 'node:assert/strict';

import {
  escapeHtml,
  calculateHaversineDistanceKm,
  formatTemp,
  formatTempDelta
} from '../core/domUtils.js';
import { validateLocation } from '../core/contracts.js';
import {
  computeWetBulbTemp,
  calculatePressureLapseRate,
  calculateWetBulbSnowLevel
} from '../core/alpinePhysics.js';
import { SAMPLE_TOURS, getSampleGPXTrack } from '../data/sample-tours.js';

test('escapeHtml neutralizes HTML injection characters', () => {
  assert.equal(escapeHtml('<script>"test"&\'x\'</script>'), '&lt;script&gt;&quot;test&quot;&amp;&#39;x&#39;&lt;/script&gt;');
  assert.equal(escapeHtml(null), '');
});

test('calculateHaversineDistanceKm computes Munich to Zugspitze accurately', () => {
  const distKm = calculateHaversineDistanceKm(48.1351, 11.5820, 47.4211, 10.9853);
  assert.ok(distKm > 85 && distKm < 98, `Expected ~91 km, got ${distKm}`);
});

test('formatTemp and formatTempDelta convert Celsius to Fahrenheit accurately', () => {
  assert.equal(formatTemp(0, { unit: 'fahrenheit', withUnit: true }), '32°F');
  assert.equal(formatTempDelta(2.0, { unit: 'fahrenheit', withUnit: true }), '3.6°F');
});

test('validateLocation sanitizes invalid input and bounds coordinates', () => {
  const fallback = validateLocation(null);
  assert.equal(typeof fallback.lat, 'number');
  assert.equal(typeof fallback.lon, 'number');
  const clamped = validateLocation({ name: '  Gipfel  ', lat: 120, lon: -200, elevation: 2500 });
  assert.equal(clamped.name, 'Gipfel');
  assert.equal(clamped.lat, 90);
  assert.equal(clamped.lon, -180);
  assert.equal(clamped.isMountain, true);
});

test('alpinePhysics calculates wet-bulb, lapse rate, and snow level consistently', () => {
  const tw = computeWetBulbTemp(2.0, 80, 900);
  assert.ok(Number.isFinite(tw) && tw < 2.0);
  const lr = calculatePressureLapseRate({
    temperature_850hPa: [4.0],
    geopotential_height_850hPa: [1500],
    temperature_700hPa: [-5.75],
    geopotential_height_700hPa: [3000]
  }, 0, 2000);
  assert.equal(lr.isFallback, false);
  assert.ok(Math.abs(lr.lapseRatePer100m - (-0.65)) < 0.05);
  const snow = calculateWetBulbSnowLevel({
    temperature_2m: [4.0],
    relative_humidity_2m: [80],
    temperature_850hPa: [0.0],
    geopotential_height_850hPa: [1450],
    relative_humidity_850hPa: [90]
  }, 0, 1500);
  assert.ok(snow.snowLevelMeters >= 200 && snow.snowLevelMeters <= 5000);
});

test('sample tours catalog produces valid GPX XML', () => {
  assert.ok(Object.keys(SAMPLE_TOURS).length >= 2);
  const sample = getSampleGPXTrack('hausberg-ballern');
  assert.ok(sample.xml.includes('<gpx') && sample.xml.includes('<trkpt'));
});
