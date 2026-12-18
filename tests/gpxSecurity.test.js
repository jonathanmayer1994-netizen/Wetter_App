import test from 'node:test';
import assert from 'node:assert/strict';
import { MicroEngine } from '../microEngine.js';

test('parseGPXData accepts unordered attributes and self-closing trkpt elements', () => {
  const xml = [
    '<gpx><trk><trkseg>',
    '<trkpt lon="10.30" lat="47.60"><ele>850</ele></trkpt>',
    '<trkpt lat="47.61" lon="10.31" />',
    '</trkseg></trk></gpx>'
  ].join('');
  const parsed = MicroEngine.parseGPXData(xml);
  assert.equal(parsed.points.length, 2);
  assert.equal(parsed.points[0].ele, 850);
  assert.equal(parsed.points[1].ele, 1000);
});

test('parseGPXData rejects out-of-range coordinates and sanitizes invalid elevation', () => {
  const xml = [
    '<gpx><trk><trkseg>',
    '<trkpt lat="999" lon="10.30"><ele>800</ele></trkpt>',
    '<trkpt lat="47.60" lon="-999"><ele>800</ele></trkpt>',
    '<trkpt lat="47.62" lon="10.32"><ele>99999</ele></trkpt>',
    '</trkseg></trk></gpx>'
  ].join('');
  const parsed = MicroEngine.parseGPXData(xml);
  assert.equal(parsed.points.length, 1);
  assert.equal(parsed.points[0].ele, 1000);
});

test('parseGPXData rejects empty and oversized (>10 MB) GPX inputs', () => {
  assert.equal(MicroEngine.parseGPXData('').success, false);
  assert.equal(MicroEngine.parseGPXData('x'.repeat(10 * 1024 * 1024 + 1)).success, false);
});
