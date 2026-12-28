import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE_TOURS, getSampleTour } from '../data/sample-tours.js';
import { GPX_LIMITS, parseGpx, withTerrainHeights } from '../engines/gpx.js';
import { gpx, line, mountain } from './helpers/track.js';

test('Länge und Höhenmeter einer Tour', () => {
  const track = parseGpx(gpx(mountain(10, 1000, 1600)));
  assert.equal(track.name, 'Testtour');
  assert.deepEqual([track.totalDistanceKm, track.totalAscentM, track.totalDescentM, track.minElevationM, track.maxElevationM], [10, 600, 600, 1000, 1600]);
  assert.equal(track.points[0].index, 0);
  assert.equal(track.points.at(-1).index, track.points.length - 1);
});

test('Messrauschen zählt nicht als Anstieg', () => {
  const noisy = parseGpx(gpx(line(10, (km) => 1000 + (Math.round(km * 10) % 2) * 3)));
  assert.deepEqual([noisy.totalAscentM, noisy.totalDescentM], [0, 0]);
});

test('unbrauchbare Dateien nennen den Grund', () => {
  const reason = (xml, message) => assert.throws(() => parseGpx(xml), { message });
  reason('', 'Die Datei ist leer.');
  reason('kein XML', 'In der Datei stehen keine Streckenpunkte.');
  reason(gpx(line(0, () => 500)), 'Die Datei enthält keine Strecke.');
  reason('x'.repeat(GPX_LIMITS.bytes + 1), 'Die Datei ist größer als 10 MB.');
  reason('<gpx><trk><trkseg><trkpt lat="95" lon="10"/><trkpt lat="abc" lon="10"/></trkseg></trk></gpx>', 'In der Datei stehen keine Streckenpunkte.');
});

test('Höhen werden nicht erfunden', () => {
  const gap = parseGpx(gpx(line(2, (km) => (km > 0.45 && km < 0.95 ? null : 1000 + km * 100))));
  assert.equal(Math.round(gap.points.find((p) => p.distFromStartKm > 0.69).ele), 1070, 'eine Lücke schließt sich zwischen bekannten Höhen');
  const without = parseGpx(gpx(line(2, () => null)));
  assert.equal(without.hasHeights, false);
  assert.deepEqual([without.totalAscentM, without.maxElevationM, without.points[0].ele], [null, null, null]);
  assert.equal(parseGpx(gpx(line(2, () => 0))).hasHeights, false, 'überall 0 m heißt: keine Höhe bekannt');
  assert.equal(parseGpx(gpx(line(2, (km) => (km < 0.5 ? 800 : null)))).hasHeights, false, 'fehlt mehr als die Hälfte, zählt keine');
});

test('fehlende Höhen kommen nur aus dem vollständigen Geländemodell', () => {
  const track = parseGpx(gpx(line(2, () => null)));
  const terrain = track.points.map((p) => ({ elevation: 900 + p.distFromStartKm * 100 }));
  const filled = withTerrainHeights(track, terrain);
  assert.deepEqual([filled.totalAscentM, filled.heightsFromTerrain], [200, true]);
  assert.equal(withTerrainHeights(track, terrain.map((t, i) => (i === 3 ? null : t))), track);
});

test('eine Lücke zwischen zwei Abschnitten zählt nicht als Weg', () => {
  const [first, second] = [line(1, () => 500), line(1, () => 500).map((p) => ({ ...p, lat: p.lat + 0.2 }))];
  assert.equal(parseGpx(gpx(first, second)).totalDistanceKm, 2);
});

test('geplante Routen, Namensräume, Wegpunkte und Sonderzeichen', () => {
  const [a, b] = [{ lat: 47.5, lon: 10.3 }, { lat: 47.52, lon: 10.3 }];
  const track = parseGpx(`<gpx:gpx><!-- <trkpt lat="1" lon="1"/> -->
    <gpx:wpt lat="47.511" lon="10.301"><gpx:name><![CDATA[Hütte & Rast]]></gpx:name></gpx:wpt><gpx:wpt lat="48" lon="11"><gpx:name>Weit weg</gpx:name></gpx:wpt>
    <gpx:rte><gpx:name>Plan &quot;A&quot; &#8211; Süd</gpx:name>
    <gpx:rtept lat="${a.lat}" lon='${a.lon}'><gpx:ele>800</gpx:ele></gpx:rtept><gpx:rtept lat="${b.lat}" lon="${b.lon}"><gpx:ele>900</gpx:ele></gpx:rtept></gpx:rte></gpx:gpx>`);
  assert.equal(track.name, 'Plan "A" – Süd');
  assert.deepEqual(track.waypoints.map((w) => w.name), ['Hütte & Rast'], 'nur Wegpunkte an der Strecke');
  assert.ok(track.points.length > 10, 'weite Abstände einer Planung werden aufgefüllt');
  assert.equal(parseGpx(gpx(line(1, () => 500)).replace('<name>Testtour</name>', ''), { fallbackName: 'datei' }).name, 'datei');
});

test('auch eine sehr große Aufzeichnung mit vielen Höhenlücken ist schnell gelesen', () => {
  const points = Array.from({ length: 60000 }, (_, i) => ({ lat: 47 + i * 0.00001, lon: 10 + Math.sin(i / 500) * 0.01, ele: i % 5 < 2 ? null : 800 + (i % 1000) }));
  const started = Date.now();
  const track = parseGpx(gpx(points));
  assert.ok(track.points.length < 1500, `${track.points.length} Punkte`);
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test('die Beispieltouren sind vollständig und plausibel', () => {
  for (const id of Object.keys(SAMPLE_TOURS)) {
    const { xml, name, sportType } = getSampleTour(id);
    const track = parseGpx(xml);
    assert.ok(track.hasHeights && track.totalAscentM > 300 && track.totalDistanceKm > 5, id);
    assert.equal(track.name, name);
    assert.ok(sportType);
    assert.ok(SAMPLE_TOURS[id].points.length <= 600, `${id} bleibt klein`);
  }
});
