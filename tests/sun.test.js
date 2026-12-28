import test from 'node:test';
import assert from 'node:assert/strict';
import { slopeIrradiance, sunnySpans } from '../core/slopeSun.js';
import { getSolarPosition, getSunTimes, getTerminatorPolygon } from '../core/solarEngine.js';
import { pointInRing } from '../core/geo/terrain.js';
import { hoursOf, series } from './helpers/weather.js';

const KEMPTEN = { lat: 47.7265, lon: 10.3139 };
const minutesOf = (iso) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

test('Sonnenauf- und -untergang auf etwa zwei Minuten genau', () => {
  // Werte des Kalenders für Kempten (Sommerzeit und Winterzeit)
  for (const [day, offset, rise, set] of [['2026-06-21', 7200, '05:20', '21:18'], ['2026-12-21', 3600, '08:04', '16:29'], ['2026-03-20', 3600, '06:23', '18:31']]) {
    const sun = getSunTimes(day, KEMPTEN.lat, KEMPTEN.lon, offset);
    assert.ok(Math.abs(minutesOf(sun.sunriseIso) - minutesOf(`${day}T${rise}`)) <= 3, `${day} Aufgang ${sun.sunriseIso}`);
    assert.ok(Math.abs(minutesOf(sun.sunsetIso) - minutesOf(`${day}T${set}`)) <= 3, `${day} Untergang ${sun.sunsetIso}`);
  }
});

test('Polartag und Polarnacht haben keine Zeiten', () => {
  assert.deepEqual(getSunTimes('2026-06-21', 69.65, 18.96, 7200), { sunriseIso: null, sunsetIso: null, daylightSec: 86400 });
  assert.deepEqual(getSunTimes('2026-12-21', 69.65, 18.96, 3600), { sunriseIso: null, sunsetIso: null, daylightSec: 0 });
});

test('Sonnenhöhe mittags zur Sonnenwende', () => {
  const noon = Date.parse('2026-06-21T11:20:00Z');
  const { altitude, subSolarLat } = getSolarPosition(noon, KEMPTEN.lat, KEMPTEN.lon);
  assert.ok(Math.abs(altitude - (90 - KEMPTEN.lat + 23.44)) < 0.2, String(altitude));
  assert.ok(Math.abs(subSolarLat - 23.44) < 0.02);
  assert.ok(getSolarPosition(Date.parse('2026-06-21T23:20:00Z'), KEMPTEN.lat, KEMPTEN.lon).altitude < -15);
});

test('die Nachtseite der Erde liegt der Sonne gegenüber, auch zur Tagundnachtgleiche', () => {
  for (const iso of ['2026-06-21T12:00:00Z', '2026-12-21T06:00:00Z', '2026-03-20T14:45:00Z']) {
    const ms = Date.parse(iso);
    const { subSolarLat, subSolarLon } = getSolarPosition(ms, 0, 0);
    const ring = getTerminatorPolygon(ms).map(([lat, lon]) => [lon, lat]);
    assert.equal(pointInRing(subSolarLon, subSolarLat, ring), false, `${iso}: Sonne scheint`);
    const opposite = subSolarLon > 0 ? subSolarLon - 180 : subSolarLon + 180;
    assert.equal(pointInRing(opposite, -subSolarLat, ring), true, `${iso}: Nacht`);
  }
});

/** Klarer Sommertag um die Mittagszeit */
const clear = () => {
  const time = hoursOf('2026-06-21', 1, 1);
  return { utc_offset_seconds: 7200, hourly: { time, direct_normal_irradiance: series(time, 850), diffuse_radiation: series(time, 90), shortwave_radiation: series(time, 850) } };
};

test('Einstrahlung auf den Hang: Süd vor Nord, eben gleich der waagerechten Strahlung, nachts nur Streulicht', () => {
  const at = (slope, hour = 14) => slopeIrradiance(clear(), KEMPTEN, slope, hour);
  assert.ok(at({ tilt: 30, facing: 180 }) > at({ tilt: 0, facing: 0 }));
  assert.ok(at({ tilt: 30, facing: 0 }) < at({ tilt: 0, facing: 0 }) - 150);
  assert.ok(at({ tilt: 60, facing: 90 }, 9) > at({ tilt: 60, facing: 270 }, 9) + 300, 'morgens scheint die Sonne auf den Osthang');
  assert.equal(at({ tilt: 0, facing: 0 }, 2), 90);
  const gap = clear();
  gap.hourly.diffuse_radiation[14] = null;
  assert.equal(slopeIrradiance(gap, KEMPTEN, { tilt: 30, facing: 180 }, 14), null);
});

test('Sonnenzeiten eines Hangs', () => {
  const day = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const north = { tilt: 40, facing: 0 };
  assert.deepEqual(sunnySpans(day('2026-12-21') - 3600000, KEMPTEN, north), [], 'ein steiler Nordhang bekommt im Winter keine Sonne');
  assert.equal(sunnySpans(day('2026-06-21') - 7200000, KEMPTEN, { tilt: 70, facing: 0 }).length, 2, 'im Sommer morgens und abends');
  const [south] = sunnySpans(day('2026-12-21') - 3600000, KEMPTEN, { tilt: 30, facing: 180 });
  const hours = (south.endMs - south.startMs) / 3600000;
  assert.ok(hours > 7.5 && hours < 8.6, String(hours));
});
