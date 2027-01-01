import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installStorage, mockFetch } from './helpers/browser.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null });
const { decodeTerrarium, metresPerPixel, sampleHeight, slopeAt, tilePositionOf } = await import('../core/geo/terrainTiles.js');
const { state } = await import('../core/state.js');
const { pickTileTemplate, shadeRelief } = await import('../features/map/baseMap.js');
const { isobarStep, pressureCenters } = await import('../features/map/fieldLayers.js');
const { createMercatorViewport, latLonToViewportPx, viewportPxToLatLon } = await import('../features/map/mapMercator.js');
const { buildFrames, describeFrameTime, frameIndexForTime, getInterpolatedRadarSpec } = await import('../features/map/mapTimeline.js');
const { nextPlayTime } = await import('../features/map/mapPlayer.js');
const { MAP_RANGES } = await import('../features/map/mapRange.js');
const { MIN_MAP_ZOOM, ModelGrid, VIEW_POINTS, pointValuesAt } = await import('../features/map/modelGrid.js');
const { PointGrid, nearestPoint, sampleLayer } = await import('../features/map/pointGrid.js');
const { pollenAt } = await import('../features/map/pollenGrid.js');
const { PRECIP_CLASSES, PRECIP_STEPS, phaseIndex, precipColor, precipTier, tierColor } = await import('../features/map/precipColors.js');
const { pointWeather } = await import('../features/map/mapWeather.js');
const { precipitationAt } = await import('../features/map/precipLayer.js');
const { WET_BULB_LAPSE_RATE, phaseFromSnowShare, snowShareFromWetBulb } = await import('../core/physics/precipAndComfort.js');

let net = null;
afterEach(() => { net?.restore(); net = null; });
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-07-01T12:07:00Z');
const near = (value, expected, tolerance) => assert.ok(Math.abs(value - expected) <= tolerance, `${value} statt ${expected}`);

// --- Zeitleiste ---

/** Radarbilder alle fünf Minuten: Messung bis 12:05 Uhr, danach zwei Stunden Vorhersage */
const radar = Array.from({ length: 38 }, (_, i) => {
  const timeMs = Date.parse('2026-07-01T11:05:00Z') + i * 5 * MINUTE;
  return { timeMs, path: `r${i}`, isNowcast: timeMs > Date.parse('2026-07-01T12:05:00Z'), data: '' };
});

test('die Zeitleiste sagt, woher jeder Zeitpunkt stammt', () => {
  const frames = buildFrames(radar, NOW);
  const live = frames.findIndex((f) => f.isLive);
  assert.deepEqual([frames[0].minuteOffset, frames[0].kind, frames[live].kind, frames[live].measuredAtMs], [-60, 'measured', 'measured', Date.parse('2026-07-01T12:05:00Z')]);
  assert.equal(frames[live + 1].kind, 'nowcast');
  assert.equal(frames.find((f) => f.minuteOffset === 180).kind, 'model', 'die Radar-Vorhersage reicht zwei Stunden');
  assert.ok(frames.at(-1).timestampMs <= NOW + 48 * HOUR && frames.at(-1).timestampMs > NOW + 47 * HOUR);
  assert.ok(frames.slice(1).every((f, i) => f.timestampMs > frames[i].timestampMs), 'die Zeit läuft immer vorwärts');
  assert.ok(frames.filter((f) => f.isFullHour).every((f) => f.timestampMs % HOUR === 0));
});

test('ohne oder mit veraltetem Radar heißt es Wettermodell, nie Messung', () => {
  const short = buildFrames([], NOW, { reachMs: NOW + 44.4 * 60 * MINUTE });
  assert.ok(short.at(-1).timestampMs <= NOW + 44.4 * 60 * MINUTE && short.at(-1).minuteOffset > 43 * 60, 'reicht die Vorhersage kürzer, endet die Leiste dort');
  assert.ok(buildFrames([], NOW).every((f) => f.kind === 'model' && f.radarPath === '' && f.measuredAtMs === null));
  const old = buildFrames(radar, NOW + 45 * MINUTE);
  assert.equal(old.find((f) => f.isLive).kind, 'model', 'eine 45 Minuten alte Messung ist nicht „Jetzt“');
});

test('der Zeitraum bestimmt das Ende der Leiste', () => {
  for (const { hours } of MAP_RANGES) {
    const frames = buildFrames(radar, NOW, { hours });
    assert.deepEqual([frames[0].minuteOffset, frames.at(-1).minuteOffset], [-60, hours * 60], `${hours} Stunden`);
    assert.ok(frames.slice(1).every((f, i) => f.timestampMs > frames[i].timestampMs));
  }
  const short = buildFrames([], NOW, { hours: 12, reachMs: NOW + 8.5 * HOUR });
  assert.ok(short.at(-1).timestampMs <= NOW + 8.5 * HOUR, 'nie weiter als die Vorhersage');
});

test('abgespielt wird gleichmäßig, mit Pause bei „Jetzt“ und am Ende', () => {
  for (const range of MAP_RANGES) {
    const bounds = { startMs: NOW - HOUR, liveMs: NOW, endMs: NOW + range.hours * HOUR };
    let ms = NOW;
    let seconds = 0;
    for (; ms < bounds.endMs && seconds < 100; seconds += 0.04) {
      const next = nextPlayTime(ms, 40, bounds, range);
      assert.ok(next.ms === bounds.endMs || Math.abs(next.ms - ms - 0.04 * range.pace * MINUTE) < 1, 'jede Sekunde gleich viel Wetterzeit');
      assert.equal(next.holdMs > 0, next.ms === bounds.endMs);
      ms = next.ms;
    }
    near(seconds, (range.hours * 60) / range.pace, 0.1);
    assert.equal(nextPlayTime(bounds.endMs, 40, bounds, range).ms, range.start === 'past' ? bounds.startMs : NOW, 'danach von vorn');
    const now = nextPlayTime(NOW - 1000, 40, bounds, range);
    assert.ok(now.ms === NOW && now.holdMs > 0, 'hält bei „Jetzt“');
    assert.ok(nextPlayTime(NOW, 40, bounds, range).ms > NOW, 'und bleibt dort nicht hängen');
    const [calm, fast] = [1, 3].map((speed) => nextPlayTime(NOW + MINUTE, 40, bounds, range, speed).ms - NOW - MINUTE);
    near(fast, 3 * calm, 1);
    assert.ok(nextPlayTime(NOW - 1000, 40, bounds, range, 3).holdMs < now.holdMs, 'im schnellen Tempo sind auch die Pausen kürzer');
  }
});

test('Stellen zwischen zwei Zeitschritten', () => {
  const frames = buildFrames(radar, NOW);
  state.map.unifiedRadarFrames = frames;
  const spec = getInterpolatedRadarSpec(4.4);
  assert.deepEqual([spec.nearestIdx, spec.frame.timestampMs, spec.frame.isLive], [4, NOW + 2 * MINUTE, false]);
  assert.equal(getInterpolatedRadarSpec(4).frame.isLive, true);
  assert.equal(getInterpolatedRadarSpec(999).nearestIdx, frames.length - 1);
  near(frameIndexForTime(frames, NOW + 7.5 * MINUTE), 5.5, 0.001);
  assert.deepEqual([frameIndexForTime(frames, 0), frameIndexForTime(frames, NOW + 99 * HOUR), frameIndexForTime([], NOW)], [0, frames.length - 1, 0]);
  state.map.unifiedRadarFrames = [];
  assert.equal(getInterpolatedRadarSpec(0), null);
});

test('Tag, Uhrzeit und Abstand zu jetzt in Ortszeit', () => {
  const text = (minutes) => {
    const { day, clock, relative } = describeFrameTime({ timestampMs: NOW + minutes * MINUTE, minuteOffset: minutes }, NOW, 7200);
    return [day, clock, relative];
  };
  assert.deepEqual(text(0), ['Heute', '14:07', 'Jetzt']);
  assert.deepEqual(text(-15), ['Heute', '13:52', 'vor 15 min']);
  assert.deepEqual(text(75), ['Heute', '15:22', '+1 h 15 min']);
  assert.deepEqual(text(593), ['Morgen', '00:00', '+10 h']);
  assert.equal(text(48 * 60)[0].slice(0, 2), 'Fr');
});

// --- Wettermodell ---

/** Ein Modellpunkt mit vier Stunden ab 12 Uhr */
const point = (hourly = {}, elevation = 0) => ({
  lat: 47, lon: 10, elevation, fetchedAt: NOW, times: [12, 13, 14, 15].map((h) => Date.parse(`2026-07-01T${h}:00:00Z`)),
  hourly: {
    temperature_2m: [10, 20, 20, 20], relative_humidity_2m: [50, 50, 50, 50], precipitation: [0, 0, 3, 0], snowfall: [0, 0, 0, 0], weather_code: [1, 1, 63, 1], cloud_cover: [0, 100, 100, 100],
    cloud_cover_low: [0, 0, 0, 0], pressure_msl: [1010, 1010, 1010, 1010], wind_speed_10m: [10, 10, 10, 10], wind_direction_10m: [350, 10, 10, 10], wind_gusts_10m: [20, 25, 80, 30], cape: [0, 0, 0, 0], ...hourly
  }
});
const T = (clock) => Date.parse(`2026-07-01T${clock}:00Z`);

test('Zustände werden gemittelt, Böen und Wettercode gelten für ihre Stunde, eine Menge für deren Mitte', () => {
  const half = pointValuesAt(point(), T('12:30'));
  assert.deepEqual([half.temp, half.clouds, half.rate, half.gusts, half.code], [15, 50, 0, 25, 1]);
  const full = pointValuesAt(point(), T('13:00'));
  assert.deepEqual([full.temp, full.gusts, full.code], [20, 80, 63], 'um 13 Uhr beginnt die Stunde, die bei 14 Uhr steht');
  assert.deepEqual(['13:00', '13:15', '13:30'].map((clock) => pointValuesAt(point(), T(clock)).rate), [1.5, 2.25, 3], 'ihre 3 mm gelten für 13:30 Uhr');
  near(Math.atan2(half.u, half.v), Math.PI, 0.01, 'zwischen 350° und 10° weht Nordwind nach Süden');
  assert.equal(pointValuesAt(point(), T('20:00')), null);
});

test('Temperatur auf Meereshöhe, damit die Karte sie an das Gelände anpassen kann', () => {
  const high = pointValuesAt(point({}, 2000), T('13:00'));
  near(high.seaTemp, 20 + 2000 * 0.0065, 0.6);
  assert.ok(Number.isNaN(pointValuesAt(point({ temperature_2m: [null, null, null, null] }), T('13:00')).temp));
});

test('ein Gitterpunkt auf einem kalten Berg meldet Schnee statt Regen', () => {
  const cold = { temperature_2m: [-2, -2, -2, -2], relative_humidity_2m: [95, 95, 95, 95] };
  const summit = pointValuesAt(point(cold, 2900), T('13:30'));
  assert.deepEqual([summit.code, summit.rate, summit.snowCm], [73, 3, 2.1]);
  const fallsAt = (z) => phaseFromSnowShare(snowShareFromWetBulb(summit.seaWetBulb - z * WET_BULB_LAPSE_RATE));
  assert.deepEqual([fallsAt(2900), fallsAt(1500)], ['snow', 'rain'], 'im Tal daneben zeichnet die Karte Regen');
  assert.equal(pointValuesAt(point({ ...cold, weather_code: [3, 3, 67, 3] }, 300), T('13:00')).code, 67, 'gefrierender Regen bleibt');
});

/** Vier gleiche Gitterpunkte zwischen 47 und 48 Grad Nord, 10 und 11 Grad Ost */
function uniformField(values) {
  const layers = Object.fromEntries(Object.entries(values).filter(([, v]) => typeof v === 'number').map(([key, v]) => [key, Float32Array.from([v, v, v, v])]));
  return { lattice: { step: 1, lonStep: 1, row0: 47, col0: 10, rows: 2, cols: 2 }, layers, points: [values, values, values, values] };
}

test('die eigene Vorhersage eines Gipfels macht das Tal daneben nicht weiß', () => {
  // Gitter: 700 m, Feuchtkugeltemperatur 4,8 °C; auf 2.500 m sind das −5 °C
  const field = uniformField({ rate: 2, elevation: 700, seaWetBulb: 4.8 + 700 * WET_BULB_LAPSE_RATE });
  const phaseAt = (terrain, home) => precipitationAt(47.5, 10.5, { a: { radarPath: '', field, home } }, terrain).phase;
  assert.deepEqual([phaseAt(2500, null), phaseAt(700, null)], ['snow', 'rain']);
  assert.deepEqual([phaseAt(1300, null), phaseAt(1450, null)], ['sleet', 'sleet'], 'um die Schneefallgrenze bei 1.380 m fällt beides');
  // Ein Ort auf 1.200 m nennt Schnee, das Gitter ergäbe Regen: Die Grenze sinkt dort, im Tal regnet es weiter
  const home = { lat: 47.5, lon: 10.5, rate: 2, wetBulbShift: -1.8, radius: 0.05 };
  assert.deepEqual([phaseAt(1200, null), phaseAt(1200, home), phaseAt(700, home)], ['rain', 'snow', 'rain']);
  assert.equal(precipitationAt(47.9, 10.5, { a: { radarPath: '', field, home } }, 1200).phase, 'rain', 'weit entfernt ändert sich nichts');
});

test('angetippter Punkt: Regen oder Schnee nach seiner Höhe, nicht nach dem Code des nächsten Gitterpunkts', (t) => {
  const values = { code: 63, rate: 2, snowCm: 0, elevation: 700, seaTemp: 5 + 700 * 0.0065, seaWetBulb: 4 + 700 * WET_BULB_LAPSE_RATE, clouds: 100, speed: 10, gusts: 20, u: 0, v: -10 };
  const { map } = state;
  t.after(() => { state.map = map; });
  t.mock.method(ModelGrid, 'fieldAt', () => uniformField(values));
  const bounds = { getSouth: () => 47, getNorth: () => 48, getWest: () => 10, getEast: () => 11 };
  const tap = (elevation, code = 63) => {
    values.code = code;
    state.map = /** @type {any} */ ({ instance: { getBounds: () => bounds }, inspectedPoint: { lat: 47.5, lon: 10.5, elevation } });
    const frame = { timestampMs: NOW, radarPath: '', kind: 'model' };
    return pointWeather(/** @type {any} */ ({ frame, frameA: frame, frameB: null, morphAlpha: 0 }));
  };
  assert.deepEqual([tap(700).label, tap(700).phase], ['Leichter Regen', 'rain']);
  assert.deepEqual([tap(2500).label, tap(2500).phase], ['Schneefall', 'snow']);
  assert.ok(tap(2500).temp < -5);
  assert.equal(tap(700, 95).label, 'Gewitter');
  assert.equal(tap(700, 66).phase, 'freezing_rain');
});

test('das Gitter deckt jeden Ausschnitt ab und lädt nur so viele Punkte, wie das Budget erlaubt', () => {
  for (const [width, height] of [[402, 700], [1032, 1100], [1440, 800]]) {
    for (let zoom = MIN_MAP_ZOOM; zoom <= 14; zoom++) {
      const vp = createMercatorViewport(47.7, 10.3, zoom, width, height);
      const [nw, se] = [viewportPxToLatLon(vp, 0, 0), viewportPxToLatLon(vp, width, height)];
      const l = ModelGrid.latticeFor({ south: se.lat, north: nw.lat, west: nw.lon, east: se.lon });
      assert.ok(l.rows * l.cols <= VIEW_POINTS.rain, `${width} × ${height}, Stufe ${zoom}: ${l.rows * l.cols} Punkte`);
      assert.ok(l.row0 * l.step <= se.lat && (l.row0 + l.rows - 1) * l.step >= nw.lat && l.col0 * l.lonStep <= nw.lon && (l.col0 + l.cols - 1) * l.lonStep >= se.lon);
    }
  }
});

const field = (values, layer = 'temp') => ({ lattice: { step: 1, lonStep: 1.5, row0: 47, col0: 6, rows: 2, cols: 2 }, points: values, layers: { [layer]: Float32Array.from(values) }, isComplete: true });

test('zwischen vier Punkten wird gemittelt; fehlt einer, bleibt die Stelle leer', () => {
  assert.equal(sampleLayer(field([10, 20, 30, 40]), 'temp', 47.5, 9.75), 25);
  assert.ok(Number.isNaN(sampleLayer(field([10, NaN, 30, 40]), 'temp', 47.5, 9.75)));
  assert.ok(Number.isNaN(sampleLayer(field([10, 20, 30, 40]), 'temp', 49, 9.75)), 'außerhalb gibt es keinen Wert');
  assert.equal(nearestPoint(field([10, 20, 30, 40]), 47.9, 9.1), 30);
  assert.equal(nearestPoint(field([10, 20, 30, 40]), 60, 9.1), null);
});

test('geladen wird nur, was fehlt; nach einem Ausfall wartet die Karte', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const grid = new PointGrid({ label: 'Test', endpoint: 'https://karte.example.org/v1', hourly: ['temperature_2m'], layers: ['temp'], steps: [1, 2, 4], maxPoints: 20, ttlMs: HOUR, staleMs: 2 * HOUR, valuesAt: (p) => ({ temp: p.hourly.temperature_2m[0] }) });
  const bounds = { south: 47.2, north: 47.8, west: 9.2, east: 10.4 };
  const times = [Date.now() / 1000];
  net = mockFetch([['karte.example.org', (url) => new URL(url).searchParams.get('latitude').split(',').map(() => ({ elevation: 500, hourly: { time: times, temperature_2m: [12] } }))]]);
  await grid.load(bounds);
  await grid.load(bounds);
  assert.equal(net.calls.length, 1);
  assert.equal(sampleLayer(grid.fieldAt(Date.now(), bounds), 'temp', 47.5, 10), 12);
  net.restore();
  net = mockFetch([['karte.example.org', 503]]);
  const elsewhere = { south: 52, north: 52.5, west: 13, east: 13.5 };
  await grid.load(elsewhere);
  await grid.load(elsewhere);
  assert.deepEqual([net.calls.length, grid.hasFailed, grid.fieldAt(Date.now(), elsewhere)], [1, true, null]);
});

test('Luftdruck: Linienabstand und Kerne nur im großen Maßstab', () => {
  assert.deepEqual([5, 12, 30, 60].map(isobarStep), [1, 2, 4, 8]);
  // Überall 1010 hPa, außer an den genannten Punkten (Zeile, Spalte im Ausschnitt)
  const grid = (step, size, row0, col0, peaks) => {
    const pressure = new Float32Array(size * size).fill(1010);
    for (const [row, col, value] of peaks) pressure[row * size + col] = value;
    return { lattice: { step, lonStep: step * 1.5, row0, col0, rows: size, cols: size }, layers: { pressure } };
  };
  assert.deepEqual(pressureCenters(grid(4, 5, 10, 2, [[2, 2, 1022]])), [{ lat: 48, lon: 24, pressure: 1022, isHigh: true }]);
  assert.deepEqual(pressureCenters(grid(0.5, 5, 90, 10, [[2, 2, 1022]])), [], 'ein kleiner Ausschnitt zeigt keine Kerne');
  // Auf dem feinen Gitter zählt nur jeder vierte Punkt; eine einzelne Zacke dazwischen ist kein Hoch
  const fine = [[8, 8, 1022], [5, 5, 1040], [12, 13, 990]];
  assert.deepEqual(pressureCenters(grid(0.5, 20, 88, 8, fine)), [{ lat: 48, lon: 12, pressure: 1022, isHigh: true }]);
  // Beim Verschieben um einen Punkt bleibt der Kern derselbe
  assert.deepEqual(pressureCenters(grid(0.5, 20, 89, 9, fine.map(([row, col, value]) => [row - 1, col - 1, value]))), [{ lat: 48, lon: 12, pressure: 1022, isHigh: true }]);
});

test('Pollen an einer Stelle: stärkste Art zuerst, ohne Daten keine Angabe', () => {
  const grass = field([80, 80, 80, 80], 'grass');
  Object.assign(grass.layers, Object.fromEntries(['alder', 'birch', 'mugwort', 'ragweed', 'olive'].map((key) => [key, Float32Array.from([0, 0, 0, 0])])));
  const profile = { enabled: true, species: { grass: true, birch: true }, sensitivity: 'normal' };
  assert.equal(pollenAt(null, 47.5, 9.5, 'all', profile), null);
  const found = pollenAt(grass, 47.5, 9.5, 'grass', profile);
  assert.deepEqual([found[0].key, found[0].value], ['grass', 80]);
  assert.equal(pollenAt(grass, 60, 9.5, 'grass', profile), null);
});

// --- Farben, Gelände und Adressen ---

test('Farbstufen des Niederschlags', () => {
  assert.deepEqual([0, 0.05, 0.1, 0.29, 0.3, 1, 2.4, 2.5, 5, 9.9, 10, 24.9, 25, 80, NaN].map(precipTier), [0, 0, 1, 1, 2, 3, 3, 4, 5, 5, 6, 6, 7, 7, 0]);
  for (const { until, tiers } of PRECIP_CLASSES) {
    if (until) assert.deepEqual([precipTier(until - 0.01), precipTier(until)], [tiers.at(-1), tiers.at(-1) + 1], `die Legende stimmt bei ${until} mm/h`);
  }
  assert.deepEqual([0, 0.3, 0.9].map(phaseIndex), [1, 2, 3]);
  const out = [0, 0, 0, 0];
  precipColor(0, 0.01, 0, 0, true, out);
  assert.equal(out[3], 0, 'trocken bleibt durchsichtig');
  precipColor(3.5, 0.001, 0, 0.001, true, out);
  assert.deepEqual(out.map(Math.round), tierColor(precipTier(3.5), 1, true));
  precipColor(PRECIP_STEPS[1], 0.5, 0, 0.001, false, out);
  const [below, above] = [tierColor(2, 1, false), tierColor(3, 1, false)];
  assert.ok(out[0] >= Math.min(below[0], above[0]) && out[0] <= Math.max(below[0], above[0]), 'an der Grenze ein Übergang');
  for (const isDark of [true, false]) {
    const colors = [1, 2, 3].flatMap((phase) => [1, 2, 3, 4, 5, 6, 7].map((tier) => tierColor(tier, phase, isDark).join()));
    assert.equal(new Set(colors).size, 21, 'jede Stufe jeder Art ist zu unterscheiden');
  }
});

test('Kacheladressen nur vom Kartenanbieter selbst', () => {
  const valid = 'https://tiles.openfreemap.org/planet/20260701_001001_pt/{z}/{x}/{y}.pbf';
  assert.equal(pickTileTemplate({ tiles: [valid] }), valid);
  for (const tiles of [['https://evil.example/{z}/{x}/{y}.pbf'], ['http://tiles.openfreemap.org/a/{z}/{x}/{y}.pbf'], [`${valid}?key=1`], ['https://tiles.openfreemap.org.evil.example/a/{z}/{x}/{y}.pbf'], [], null]) assert.equal(pickTileTemplate({ tiles }), null);
});

test('Höhen, Neigung und Hangrichtung aus einer Geländekachel', () => {
  near(decodeTerrarium(Uint8Array.from([139, 146, 128, 255]))[0], 2962.5, 0.01);
  // Ebene, die nach Süden um einen Meter je Meter fällt: 45° Südhang
  const south = new Float32Array(256 * 256).map((_, i) => 3000 - Math.floor(i / 256) * 10);
  const { slopeDeg, aspectDeg } = slopeAt(south, 100, 100, 10);
  near(slopeDeg, 45, 0.01);
  near(aspectDeg, 180, 0.01);
  near(sampleHeight(south, 20, 50.5), 2495, 0.01);
  near(metresPerPixel(47.5, 13), 12.9, 0.1);
  // Kachel nach der Formel von OpenStreetMap
  const { x, y } = tilePositionOf(47.421, 10.985, 13);
  const rad = (47.421 * Math.PI) / 180;
  assert.deepEqual([x, y], [Math.floor((190.985 / 360) * 8192), Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 8192)]);
});

test('Relief: Licht von Nordwesten, ebenes Gelände bleibt neutral', () => {
  const size = 8;
  const slope = (fx, fy) => Float32Array.from({ length: size * size }, (_, i) => 1000 + (i % size) * fx + Math.floor(i / size) * fy);
  const middle = (heights) => shadeRelief(heights, size, 10, 1, 'tint').slice((4 * size + 4) * 4, (4 * size + 4) * 4 + 4);
  assert.equal(middle(slope(0, 0))[3], 0);
  const sunny = middle(slope(5, 5));
  const shaded = middle(slope(-5, -5));
  assert.ok(sunny[0] === 255 && sunny[3] > 0 && shaded[0] === 0 && shaded[3] > 0);
});

test('Umrechnung zwischen Bildpunkt und Koordinate', () => {
  const vp = createMercatorViewport(47.7, 10.3, 9, 800, 600);
  const centre = latLonToViewportPx(vp, 47.7, 10.3);
  near(centre.x, 400, 0.001);
  const back = viewportPxToLatLon(vp, 123, 456);
  const forth = latLonToViewportPx(vp, back.lat, back.lon);
  near(forth.x, 123, 0.001);
  near(forth.y, 456, 0.001);
});
