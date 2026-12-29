import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installStorage } from './helpers/browser.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';
import { gpx, mountain } from './helpers/track.js';

installStorage();
globalThis.document = /** @type {any} */ ({ getElementById: () => null, querySelector: () => null, addEventListener: () => {}, documentElement: { classList: { contains: () => false } } });
globalThis.window = /** @type {any} */ (globalThis);
const { softHyphens } = await import('../core/domUtils.js');
const { describeFoehn } = await import('../core/foehn.js');
const { formatRate } = await import('../core/conditions.js');
const { state } = await import('../core/state.js');
const { webcamsNear } = await import('../data/webcams.js');
const { parseGpx } = await import('../engines/gpx.js');
const { computeTour, forecastPoints, paceFor } = await import('../engines/tour.js');
const { niceTicks } = await import('../features/charts.js');
const { describeOutdoorDay } = await import('../features/dayModal.js');
const { describeSlopeWind } = await import('../features/details/slopeCard.js');
const { describeSummitCloud, stormText } = await import('../features/details/summitCard.js');
const { formatPosition } = await import('../features/emergency.js');
const { findForecastHazard } = await import('../features/hero.js');
const { findBestWindow } = await import('../features/hourlyStrip.js');
const { describeTour } = await import('../features/tour/heroCard.js');
const { describeMeasurement } = await import('../features/verificationUI.js');
const { describeDayWarnings } = await import('../features/dayWarnings.js');
const { describeWarningSource, describeWarningStatus, shouldShowWarningRow } = await import('../features/warnings.js');

const VALLEY = { name: 'Kempten', lat: 47.7265, lon: 10.3139, elevation: 674, isMountain: false };
const SUMMIT = { name: 'Nebelhorn', lat: 47.42, lon: 10.34, elevation: 2224, isMountain: true };
const time = hoursOf('2026-07-01', 2, 1);
const row = (base, hours, value) => series(time, base, hours ? during(hours, value) : {});

beforeEach(() => Object.assign(state, { currentLocation: VALLEY, unit: 'celsius', weatherData: forecast({ days: 2 }) }));

// --- Hinweis in der Hauptkarte ---

/** Hinweis am 1. Juli um 14:20 Uhr; `hourly` ersetzt Reihen */
function hazard(t, { current = {}, hourly = {}, place = VALLEY, micro = null } = {}) {
  t.mock.method(Date, 'now', () => at('2026-07-01T14:20'));
  const weather = forecast({ days: 2, hourly });
  state.weatherData = weather;
  return findForecastHazard({ temperature_2m: 15, precip_rate: 0, ...current }, weather.daily, weather.hourly, micro, place);
}

test('ein Hinweis erscheint nur für jetzt und die nächsten Stunden, nicht für Vergangenes', (t) => {
  assert.equal(hazard(t), null);
  assert.equal(hazard(t, { hourly: { weather_code: row(1, [12, 13], 95) } }), null, 'das Gewitter ist vorbei');
  assert.equal(hazard(t, { hourly: { weather_code: row(1, [14], 95) } }).badge, 'Gewitter laut Vorhersage');
  assert.equal(hazard(t, { hourly: { weather_code: row(1, [16], 96) } }).badge, 'Gewitter mit Hagel laut Vorhersage');
  assert.equal(hazard(t, { hourly: { wind_gusts_10m: row(20, [13], 110) } }), null);
  assert.equal(hazard(t, { hourly: { wind_gusts_10m: row(20, [20], 80) } }).badge, 'Sturmböen laut Vorhersage');
  assert.equal(hazard(t, { hourly: { wind_gusts_10m: row(20, [20], 104) } }).badge, 'Orkanartige Böen laut Vorhersage');
});

test('Glatteis, Glätte und Starkregen', (t) => {
  assert.equal(hazard(t, { hourly: { weather_code: row(1, [17], 66), precipitation: row(0, [17], 0.6) } }).badge, 'Glatteis laut Vorhersage');
  assert.equal(hazard(t, { hourly: { weather_code: row(1, [17], 56) } }).badge, 'Glätte möglich laut Vorhersage');
  assert.equal(hazard(t, { current: { temperature_2m: 0, precip_rate: 0.4 } }).badge, 'Glätte möglich laut Vorhersage');
  assert.equal(hazard(t, { current: { temperature_2m: -4, precip_rate: 0.4 }, place: SUMMIT }), null, 'auf dem Gipfel ist Schneefall kein Glättehinweis');
  assert.match(hazard(t, { hourly: { precipitation: row(1.6) } }).msg, /etwa 38 mm/);
});

test('die amtliche Lawinenstufe steht nur auf Bergen und nur aus einem amtlichen Bericht', (t) => {
  const micro = { avalanche: { isOfficialBulletin: true, dangerLevel: 3, dangerTitle: '3 (Erheblich)', criticalText: 'oberhalb 2.000 m', problems: [{ name: 'Triebschnee' }] } };
  assert.equal(hazard(t, { place: SUMMIT, micro }).badge, 'Amtliche Lawinenwarnstufe 3');
  assert.equal(hazard(t, { place: VALLEY, micro }), null);
  assert.equal(hazard(t, { place: SUMMIT, micro: { avalanche: { ...micro.avalanche, isOfficialBulletin: false } } }), null);
});

// --- Tag ---

const advice = (hourly, nowIso = '2026-06-30T12:00', day = 0) => {
  const weather = forecast({ days: 2, hourly: { apparent_temperature: series(time, 18), freezing_level_height: series(time, 3500), uv_index: series(time, 1), ...hourly } });
  state.weatherData = weather;
  return describeOutdoorDay(weather.daily, weather.hourly, day, at(nowIso));
};

test('Hinweise für unterwegs nennen Gefahren und geben keine Tour frei', () => {
  assert.match(advice().hike, /keine besonderen Gefahren .* amtliche Warnungen prüfen/);
  assert.equal(advice().bike, 'Zwischen 6 und 20 Uhr trocken und ohne starke Böen.');
  assert.match(advice({ weather_code: row(1, [14], 95), precipitation: row(0, [14], 5) }).hike, /^Ab etwa 14 Uhr rechnet das Modell mit Gewittern/);
  assert.match(advice({ precipitation: row(0, [15, 16], 1) }).hike, /^Regen ab etwa 15 Uhr/);
  assert.match(advice({ precipitation: row(0, [15], 2), snowfall: row(0, [15], 1.4), temperature_2m: series(time, -1) }).bike, /Glätte ist möglich.*1,4 cm Neuschnee/);
  assert.match(advice({ uv_index: series(time, 7) }).clothes, /Sonnenschutz/);
  assert.match(advice({ precipitation: series(time, null) }).hike, /fehlen Stundenwerte/);
});

test('heute zählt nur, was noch kommt', () => {
  const storm = { weather_code: row(1, [13], 95), precipitation: row(0, [13], 5) };
  assert.match(advice(storm, '2026-07-01T13:20').hike, /rechnet jetzt mit Gewittern/);
  assert.match(advice(storm, '2026-07-01T14:20').hike, /keine besonderen Gefahren/);
  assert.equal(advice(storm, '2026-07-01T14:20').bike, 'Bis 20 Uhr trocken und ohne starke Böen.');
  assert.equal(advice({}, '2026-07-01T20:10'), null, 'der Tag ist vorbei');
  assert.ok(advice({}, '2026-07-01T20:10', 1), 'der nächste Tag noch nicht');
});

test('die beste Zeit draußen ist trocken, hell und windarm', () => {
  const sunny = { sunshine_duration: series(time, 0, during([15, 16, 17], 3600)) };
  const window = (hourly) => findBestWindow(forecast({ days: 2, hourly: { ...sunny, ...hourly } }).hourly, 13);
  assert.deepEqual([window({}).start, window({}).end], [15, 18]);
  assert.notEqual(window({ precipitation: row(0, [16], 1) }).start, 15, 'nicht über einen Schauer hinweg');
  assert.notEqual(window({ wind_gusts_10m: row(15, [15, 16, 17], 55) }).start, 15, 'nicht bei Böen');
  assert.equal(window({ precipitation_probability: series(time, 90) }), null, 'nicht bei hohem Regenrisiko');
  assert.equal(findBestWindow(forecast({ hourly: { precipitation: series(hoursOf('2026-07-01', 1, 1), null) } }).hourly, 8), null);
});

// --- Berg ---

test('Gewitter am Berg: Uhrzeit, zu der man zurück sein sollte', () => {
  const { hourly } = forecast({ days: 2, hourly: { weather_code: row(1, [15, 16], 95), precipitation: row(0, [15, 16], 4) } });
  assert.equal(stormText(hourly, 9), 'Gewitter laut Vorhersage ab 15 Uhr. Sei spätestens um 14 Uhr zurück an der Hütte oder im Tal.');
  assert.equal(stormText(hourly, 14), 'Gewitter laut Vorhersage: Verlasse Gipfel und Grate jetzt.');
  assert.equal(stormText(forecast().hourly, 9), '');
});

test('Wolken am Gipfel wechseln erst, wenn es zwei Stunden so bleibt', () => {
  const cloud = (values) => describeSummitCloud({ relative_humidity_2m: [...values, ...Array(20).fill(values.at(-1))] }, 0);
  assert.deepEqual(cloud([99, 80, 99, 99]), { isInCloud: true, changeIndex: -1 });
  assert.deepEqual(cloud([80, 99, 99]), { isInCloud: false, changeIndex: 1 });
  assert.equal(cloud([null, 99]), null);
});

test('Wind am Hang und Föhn', () => {
  assert.deepEqual([describeSlopeWind(180, 180).name, describeSlopeWind(0, 180).name, describeSlopeWind(90, 180).name, describeSlopeWind(null, 180)], ['Luv', 'Lee', 'quer', null]);
  const [innsbruck, bolzano, berlin] = [{ lat: 47.27, lon: 11.39 }, { lat: 46.5, lon: 11.35 }, { lat: 52.5, lon: 13.4 }];
  assert.equal(describeFoehn(5.2, innsbruck).label, 'Südföhn möglich');
  assert.equal(describeFoehn(9, innsbruck).label, 'Südföhn, Sturmböen möglich');
  assert.equal(describeFoehn(-5, bolzano).kind, 'north');
  assert.deepEqual([describeFoehn(3, innsbruck), describeFoehn(5, bolzano), describeFoehn(5, berlin), describeFoehn(NaN, innsbruck)], [null, null, null, null]);
});

test('Webcams in der Nähe', () => {
  const near = webcamsNear(47.42, 10.34);
  assert.ok(near.length > 0 && near.length <= 4);
  assert.ok(near.every((cam) => /^https:\/\//.test(cam.url)));
  assert.deepEqual(webcamsNear(-33, 151), []);
});

// --- Tour und Quellen ---

test('der geteilte Tourtext nennt Zeiten, Wetter, Gefahren und den Stand', () => {
  const track = { ...parseGpx(gpx(mountain(10, 1000, 1600))), name: 'Testtour' };
  const weather = { ...forecast({ days: 2, hourly: { weather_code: row(1, [11], 95), precipitation: row(0, [11], 3) } }), _fetchedAt: at('2026-07-01T06:30') };
  const compute = (places, sportType = 'hiking') => computeTour({ track, sportType, pace: paceFor(sportType), startDate: '2026-07-01', startClock: '08:00', nowMs: at('2026-07-01T07:00'), places });
  state.sports.tour = compute(forecastPoints(track).map((p) => ({ ...p, forecast: weather })));
  const text = describeTour({ track, tour: state.sports.tour, avalanche: null });
  assert.match(text, /^Tour: Testtour \(Wandern\)\n/);
  assert.match(text, /Start 08:00 Uhr, Ankunft etwa 12:2\d Uhr \(4 h 2\d min\)/);
  assert.match(text, /10,0 km, 600 m Aufstieg, 600 m Abstieg, höchster Punkt 1\.600 m/);
  assert.match(text, /Achtung, Gewitter: Um 11:\d\d Uhr/);
  assert.match(text, /Vorhersage: Open-Meteo, Stand .*, 06:30 Uhr$/);
  state.sports.tour = compute([], 'ski_touring');
  const without = describeTour({ track, tour: state.sports.tour, avalanche: { isOfficialBulletin: false, serviceLink: { url: 'https://lawinen.report' } } });
  assert.match(without, /Wetter: keine Vorhersage für diesen Zeitraum/);
  assert.match(without, /kein amtlicher Bericht für diesen Tag, bitte beim Lawinenwarndienst nachsehen/);
});

test('eine Messung nennt Station, Höhe, Entfernung und Uhrzeit', (t) => {
  t.mock.method(Date, 'now', () => at('2026-07-01T14:20'));
  const measured = { stationName: 'Kempten', stationElevation: 705, distanceKm: 1.6, timeMs: at('2026-07-01T14:10'), temperature: 21.34, windKmh: 9 };
  assert.deepEqual(describeMeasurement(measured), { place: 'Kempten (705 m) · 1,6 km entfernt · 14:10 Uhr', value: '21,3\u202F°C' });
  assert.equal(describeMeasurement({ ...measured, temperature: null }).value, 'Wind 9 km/h');
  assert.equal(describeMeasurement({ ...measured, timeMs: at('2026-07-01T11:00') }), null);
});

test('der Stand der amtlichen Warnungen: „keine“ nur, wenn wirklich geprüft', () => {
  const ok = { status: 'ok', warnings: [], source: 'Deutscher Wetterdienst', checkedMs: at('2026-07-01T14:05') };
  assert.match(describeWarningStatus(ok).text, /^Keine amtliche Warnung · Deutscher Wetterdienst, \d\d:\d\d Uhr$/);
  assert.equal(describeWarningStatus(null).text, 'Amtliche Warnungen werden geprüft …');
  assert.equal(describeWarningStatus({ ...ok, status: 'unavailable', checkedMs: null }).text, 'Amtliche Warnungen konnten nicht geprüft werden');
  assert.equal(describeWarningStatus({ ...ok, warnings: [{ event: 'Gewitter', level: 2 }, { event: 'Wind', level: 1 }] }).text, 'Gewitter · Stufe Orange · 1 weitere');
});

test('die Warnzeile der Hauptkarte erscheint nur bei Warnungen (außerhalb des Banners) oder Ausfall', () => {
  const ok = { status: 'ok', warnings: [], source: 'Deutscher Wetterdienst', checkedMs: at('2026-07-01T14:05') };
  const warn = { ...ok, warnings: [{ event: 'Frost', level: 1 }] };
  assert.equal(shouldShowWarningRow(null), false);
  assert.equal(shouldShowWarningRow(ok), false);
  assert.equal(shouldShowWarningRow({ ...ok, status: 'unsupported' }), false);
  assert.equal(shouldShowWarningRow(warn), true);
  assert.equal(shouldShowWarningRow(warn, true), false);
  assert.equal(shouldShowWarningRow({ ...ok, status: 'unavailable', checkedMs: null }), true);
  assert.equal(shouldShowWarningRow({ ...warn, status: 'unavailable' }), true);
  assert.equal(shouldShowWarningRow({ ...warn, status: 'unavailable' }, true), false);
});

test('Position für den Notruf und kleine Mengen', () => {
  assert.equal(formatPosition(47.55498, 10.32004), '47,55498° N, 10,32004° O');
  assert.equal(formatPosition(-33.9, -70.5), '33,90000° S, 70,50000° W');
  assert.deepEqual([formatRate(0.04), formatRate(0), formatRate(2.46), formatRate(14.4), formatRate(null)], ['<\u20090,1 mm/h', '0,0 mm/h', '2,5 mm/h', '14 mm/h', '–']);
});

test('Achsen der Diagramme haben runde Werte und umschließen die Daten', () => {
  for (const [low, high] of [[3.2, 17.8], [-12, -3], [0, 0.4], [995, 1021], [0, 140]]) {
    const ticks = niceTicks(low, high);
    assert.ok(ticks[0] <= low && ticks.at(-1) >= high, `${low} bis ${high}: ${ticks}`);
    assert.ok(ticks.length >= 2 && ticks.length <= 7);
  }
});

test('die Tageszeile nennt die schwerste Warnung mit Stufe und Uhrzeit, Tage ohne Warnung bleiben leer', (t) => {
  t.mock.method(Date, 'now', () => at('2026-07-01T14:20'));
  state.weatherData = /** @type {any} */ ({ timezone: 'Europe/Berlin' });
  const warning = (event, level, from, to) => ({ event, level, onsetMs: at(from), expiresMs: at(to) });
  const storm = warning('Schwere Sturmböen', 2, '2026-07-02T15:00', '2026-07-03T06:00');
  const wind = warning('Windböen', 1, '2026-07-02T09:00', '2026-07-02T15:00');
  const result = { status: 'ok', source: 'Deutscher Wetterdienst', checkedMs: at('2026-07-01T14:05'), warnings: [storm, wind] };
  assert.equal(describeDayWarnings('2026-07-02', result).spoken, 'Amtliche Warnung: Schwere Sturmböen, Stufe Orange, ab 15 Uhr, dazu Windböen (Gelb)');
  assert.equal(describeDayWarnings('2026-07-03', result).spoken, 'Amtliche Warnung: Schwere Sturmböen, Stufe Orange, bis 6 Uhr');
  assert.equal(describeDayWarnings('2026-07-02', { ...result, warnings: [storm, wind, wind] }).others, ', dazu 2 weitere Warnungen');
  assert.equal(describeDayWarnings('2026-07-04', result), null);
  assert.equal(describeDayWarnings('2026-07-02', null), null);
  assert.equal(describeWarningSource(result), 'Deutscher Wetterdienst, geprüft heute, 14:05 Uhr');
  assert.equal(describeWarningSource({ ...result, status: 'unavailable' }), 'Deutscher Wetterdienst, nicht aktuell geprüft, Stand heute, 14:05 Uhr');
});

test('Lange Wetterwörter bekommen Trennstellen, der Text selbst bleibt gleich', () => {
  assert.equal(softHyphens('Überwiegend sonnig'), 'Über\u00ADwiegend sonnig');
  assert.equal(softHyphens('Gewitter und Hagel'), 'Ge\u00ADwitter und Hagel');
  assert.equal(softHyphens('Leichter Schneefall'), 'Leichter Schnee\u00ADfall');
  assert.equal(softHyphens('Sonnig'), 'Sonnig');
  assert.equal(softHyphens('Gefrierender Regen').replaceAll('\u00AD', ''), 'Gefrierender Regen');
});
