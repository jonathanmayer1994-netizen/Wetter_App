import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateBearing, classifyLandform, getAspectName, pointInGeoJsonGeom, pointInRing } from '../core/geo/terrain.js';
import { rdpDecimateIterative } from '../core/gpx/rdp.js';

test('Geländeform aus Lage und Neigung', () => {
  const forms = [[30, 10, /Gipfel/], [15, 10, /Kamm/], [-30, 10, /Schlucht/], [-15, 10, /Mulde/], [0, 40, /Steilwand/], [0, 10, /Offener Hang/]];
  for (const [position, tilt, name] of forms) assert.match(classifyLandform(position, tilt), name);
});

test('Hangrichtung und Kurs in Himmelsrichtungen', () => {
  for (const [degrees, name] of [[0, 'Nordhang'], [350, 'Nordhang'], [90, 'Osthang'], [180, 'Südhang'], [225, 'Südwesthang'], [-90, 'Westhang']]) assert.equal(getAspectName(degrees), name);
  assert.ok(calculateBearing(47, 10, 48, 10) < 0.1);
  assert.ok(Math.abs(calculateBearing(47, 10, 47, 11) - 90) < 1);
  assert.ok(Math.abs(calculateBearing(48, 10, 47, 10) - 180) < 0.1);
});

test('Punkt in einer Fläche: Löcher gehören nicht dazu', () => {
  const square = (from, to) => [[from, from], [to, from], [to, to], [from, to], [from, from]];
  const withHole = { type: 'Polygon', coordinates: [square(10, 20), square(14, 16)] };
  assert.equal(pointInRing(12, 12, square(10, 20)), true);
  assert.equal(pointInGeoJsonGeom(12, 12, withHole), true);
  assert.equal(pointInGeoJsonGeom(15, 15, withHole), false);
  assert.equal(pointInGeoJsonGeom(25, 12, withHole), false);
  assert.equal(pointInGeoJsonGeom(31, 31, { type: 'MultiPolygon', coordinates: [withHole.coordinates, [square(30, 32)]] }), true);
  assert.equal(pointInGeoJsonGeom(12, 12, null), false);
  assert.equal(pointInGeoJsonGeom(12, 12, { type: 'Point', coordinates: [12, 12] }), false);
});

test('eine sehr lange Aufzeichnung lässt sich vereinfachen, Anfang und Ende bleiben', () => {
  const points = Array.from({ length: 50000 }, (_, i) => ({ lat: 47 + i * 0.00001, lon: 10 + Math.sin(i / 500) * 0.01 }));
  const simplified = rdpDecimateIterative(points, 25);
  assert.ok(simplified.length > 2 && simplified.length < 500);
  assert.deepEqual([simplified[0], simplified.at(-1)], [points[0], points.at(-1)]);
});
