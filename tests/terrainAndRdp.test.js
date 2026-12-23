import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLandform,
  getAspectName,
  calculateBearing,
  pointInRing,
  pointInGeoJsonGeom
} from '../core/geo/terrain.js';
import { rdpDecimateIterative } from '../core/gpx/rdp.js';
import { getEawsScaleMeta } from '../engines/avalancheMeta.js';
import { SAMPLE_TOURS } from '../data/sample-tours.js';

test('classifyLandform classifies alpine TPI and tilt regimes', () => {
  assert.match(classifyLandform(30, 10), /Gipfel/);
  assert.match(classifyLandform(15, 10), /Kamm/);
  assert.match(classifyLandform(-30, 10), /Schlucht/);
  assert.match(classifyLandform(-15, 10), /Mulde/);
  assert.match(classifyLandform(0, 40), /Steilwand/);
  assert.match(classifyLandform(0, 10), /Offener Hang/);
});

test('getAspectName maps azimuth sectors correctly', () => {
  assert.match(getAspectName(0), /^Nordwand/);
  assert.match(getAspectName(350), /^Nordwand/);
  assert.match(getAspectName(90), /^Ostwand/);
  assert.match(getAspectName(180), /^Südwand/);
  assert.match(getAspectName(270), /^Westwand/);
});

test('calculateBearing computes cardinal directions accurately', () => {
  assert.ok(Math.abs(calculateBearing(47, 10, 48, 10) - 0) < 0.1);
  assert.ok(Math.abs(calculateBearing(47, 10, 47, 11) - 90) < 1.0);
  assert.ok(Math.abs(calculateBearing(48, 10, 47, 10) - 180) < 0.1);
});

test('pointInRing and pointInGeoJsonGeom handle Polygon and MultiPolygon', () => {
  const square = [[10, 47], [11, 47], [11, 48], [10, 48], [10, 47]];
  assert.equal(pointInRing(10.5, 47.5, square), true);
  assert.equal(pointInRing(9.5, 47.5, square), false);
  assert.equal(pointInGeoJsonGeom(10.5, 47.5, { type: 'Polygon', coordinates: [square] }), true);
  assert.equal(pointInGeoJsonGeom(10.5, 47.5, { type: 'MultiPolygon', coordinates: [[square]] }), true);
  assert.equal(pointInGeoJsonGeom(10.5, 47.5, null), false);
});

test('getEawsScaleMeta knows levels 1 to 5 and never turns anything else into a level', () => {
  for (const level of [0, 99, null, undefined]) assert.equal(getEawsScaleMeta(level).level, null);
  assert.equal(getEawsScaleMeta(3).label, 'Erheblich');
  assert.equal(getEawsScaleMeta(5).level, 5);
});

test('rdpDecimateIterative handles 50,000 points without stack overflow', () => {
  const pts = Array.from({ length: 50000 }, (_, i) => ({
    lat: 47 + i * 0.00001,
    lon: 10 + Math.sin(i / 500) * 0.01
  }));
  const simplified = rdpDecimateIterative(pts, 25);
  assert.ok(simplified.length > 2 && simplified.length < 500);
  assert.deepEqual(simplified[0], pts[0]);
  assert.deepEqual(simplified[simplified.length - 1], pts[pts.length - 1]);
});

test('allgaeu-radtour sample tour is optimized below 600 points', () => {
  assert.ok(SAMPLE_TOURS['allgaeu-radtour'].points.length <= 600);
});
