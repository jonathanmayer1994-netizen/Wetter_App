import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGpx } from '../engines/gpx.js';
import {
  computeTour, describeGround, describeSlopes, findClimbs, forecastPoints, movingHours, paceFor, relativeWind, timePoints, worstLevel
} from '../engines/tour.js';
import { installStorage } from './helpers/browser.js';
import { gpx, line, mountain } from './helpers/track.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

installStorage();
const { gradesAlong, findLabelSpot } = await import('../features/tour/profile.js');
const { sportFromGpx } = await import('../features/tour/session.js');

const track = (points) => parseGpx(gpx(points));
/** 10 km, je 600 Höhenmeter auf und ab, höchster Punkt in der Mitte */
const HIKE = track(mountain(10, 1000, 1600));
const DAY = '2026-07-01';
const time = hoursOf(DAY, 2, 1);
const NOW = at('2026-07-01T06:00');

/** Berechnet eine Wanderung am 1. Juli; `hourly` ersetzt Reihen der Vorhersage. */
function tour({ route = HIKE, sportType = 'hiking', startClock = '08:00', hourly = {}, daily = {}, ...rest } = {}) {
  const weather = forecast({ day: DAY, days: 2, hourly, daily });
  return computeTour({
    track: route, sportType, pace: paceFor(sportType), startDate: DAY, startClock, nowMs: NOW,
    places: forecastPoints(route).map((p) => ({ ...p, forecast: weather })), ...rest
  });
}
const total = (route, sport) => movingHours(route, sport, paceFor(sport)).at(-1);
const near = (value, expected, tolerance = 0.03) => assert.ok(Math.abs(value - expected) <= tolerance, `${value} statt ${expected}`);

test('Gehzeit nach DIN 33466', () => {
  near(total(track(line(8, () => 1000)), 'hiking'), 2);
  // 10 km: 2,5 h; 600 m hinauf und hinunter: 2 h + 1,2 h; die kürzere Zeit zählt halb
  near(total(HIKE, 'hiking'), 3.2 + 1.25);
  near(total(track(line(8, () => null)), 'hiking'), 2, 0.01);
  assert.ok(total(HIKE, 'trailrun') < total(HIKE, 'hiking') / 1.9);
});

test('auf dem Rad kostet der Anstieg mehr, als die Abfahrt bringt; das E-Bike ist bergauf schneller', () => {
  const flat = track(line(10, () => 1000));
  near(total(flat, 'road_bike'), 10 / 26, 0.01);
  assert.ok(total(HIKE, 'road_bike') > total(flat, 'road_bike'));
  assert.ok(total(HIKE, 'e_bike') < total(HIKE, 'gravel_mtb'));
});

test('Pausen liegen am höchsten Punkt, bei Skitouren kommt das Abfellen dazu', () => {
  const hours = HIKE.points.map((_, i) => i / (HIKE.points.length - 1));
  const top = HIKE.points.findIndex((p) => p.ele === HIKE.maxElevationM);
  const [plain, ski] = [timePoints(HIKE, hours, 0, { pauseMinutes: 30 }), timePoints(HIKE, hours, 0, { pauseMinutes: 30, isSkitour: true })];
  assert.equal(plain[top].arrivalMs, Math.round(hours[top] * 3600000), 'bis zum Gipfel ohne Pause');
  assert.equal(plain.at(-1).arrivalMs, 1.5 * 3600000);
  assert.equal(ski.at(-1).arrivalMs - plain.at(-1).arrivalMs, 10 * 60000);
  const upwards = track(line(5, (km) => 1000 + km * 100));
  assert.equal(timePoints(upwards, upwards.points.map(() => 1), 0, { pauseMinutes: 30 }).at(-1).arrivalMs, 3600000, 'ist das Ziel der höchste Punkt, zählt die Pause nicht zur Ankunft');
});

test('eigene Vorhersagen für Start und Gipfel, auf langen Strecken etwa alle 20 km', () => {
  assert.deepEqual(forecastPoints(HIKE).map((p) => [Math.round(p.km), p.elevation]), [[0, 1000], [5, 1600]]);
  assert.equal(forecastPoints(track(line(3, () => 700))).length, 1);
  const long = forecastPoints(track(line(100, () => 700)));
  assert.ok(long.length >= 3 && long.length <= 6);
});

test('Wetter gilt für die Ankunftszeit und die Höhe des Punktes', () => {
  // Um 10 Uhr ist die Wanderung am Gipfel, 600 m über dem Start
  const result = tour({ hourly: { temperature_2m: series(time, (i) => i), precipitation: series(time, 0, during([10], 4)) } });
  const top = result.stops.find((s) => s.kind === 'top');
  assert.equal(new Date(top.ms + 7200000).toISOString().slice(11, 13), '10');
  near(top.weather.temp, 10.5, 0.6);
  assert.equal(top.weather.rate, 4, 'die Menge der laufenden Stunde, nicht der vergangenen');
  assert.equal(result.stops[0].weather.rate, 0);

  const start = forecast({ day: DAY, hourly: { temperature_2m: series(hoursOf(DAY, 1, 1), 20) } });
  const summit = forecast({ day: DAY, hourly: { temperature_2m: series(hoursOf(DAY, 1, 1), 14) } });
  const [low, high] = forecastPoints(HIKE);
  const both = computeTour({ track: HIKE, sportType: 'hiking', pace: paceFor('hiking'), startDate: DAY, startClock: '08:00', nowMs: NOW, places: [{ ...low, forecast: start }, { ...high, forecast: summit }] });
  const halfway = both.points.find((p) => p.ele >= 1300);
  near(both.weatherAt(halfway).temp, 17, 0.3);
});

test('das Radar geht der Vorhersage vor, wo es die Stelle schon kennt', () => {
  const result = tour({ hourly: { precipitation: series(time, 5), weather_code: series(time, 63) }, radarAt: (lat, lon, ms) => (ms < at('2026-07-01T09:00') ? 0 : null) });
  assert.equal(result.stops[0].weather.rate, 0);
  assert.equal(result.stops[0].weather.phase, 'dry');
  assert.equal(result.stops.at(-1).weather.rate, 5);
});

test('Regen im Tal, Schnee am Gipfel: Dazwischen entscheidet die Höhe, auch mit Radar', () => {
  const route = track(mountain(16, 700, 2900));
  const wet = (code, snow) => forecast({ day: DAY, days: 2, hourly: { precipitation: series(time, 2), weather_code: series(time, code), snowfall: series(time, snow), freezing_level_height: series(time, 2500) } });
  const [low, high] = forecastPoints(route);
  const phases = (radarAt = null) => {
    const { points, weatherAt } = computeTour({
      track: route, sportType: 'hiking', pace: paceFor('hiking'), startDate: DAY, startClock: '08:00', nowMs: NOW, radarAt,
      places: [{ ...low, forecast: wet(63, 0) }, { ...high, forecast: wet(73, 1.4) }]
    });
    return [700, 1900, 2300, 2600, 2890].map((z) => weatherAt(points.find((p) => p.ele >= z)).phase);
  };
  assert.deepEqual(phases(), ['rain', 'rain', 'sleet', 'snow', 'snow']);
  assert.deepEqual(phases(() => 0.4), ['rain', 'rain', 'sleet', 'snow', 'snow'], 'das Radar misst nur die Menge');
});

test('ohne Vorhersage bleiben Zeiten und Strecke, aber kein Wetter', () => {
  const result = tour({ places: [] });
  assert.equal(result.hasWeather, false);
  assert.equal(result.isCovered, false);
  assert.deepEqual([result.hazards, result.days, result.suggestion], [[], [], null]);
  assert.ok(result.stops.every((s) => s.weather === null));
  near(result.movingHours, 4.45);
  const late = tour({ startDate: '2026-07-09' });
  assert.equal(late.isCovered, false, 'ein Tag außerhalb der Vorhersage gilt nicht als sicher');
});

test('Gefahren nennen Ort, Uhrzeit und bei Gewitter, wann man in Sicherheit sein muss', () => {
  const storm = tour({ hourly: { weather_code: series(time, 1, during([11], 95)), precipitation: series(time, 0, during([11], 12)), wind_gusts_10m: series(time, 15, during([11], 70)) } });
  assert.equal(worstLevel(storm.hazards), 'red');
  const thunder = storm.hazards.find((h) => h.id === 'storm');
  assert.equal(thunder.title, 'Starkes Gewitter');
  assert.match(thunder.detail, /^Um 11:\d\d Uhr bei km \d+,\d \(1\.\d{3} m\).* Bis 10:\d\d Uhr einen sicheren Ort erreichen\.$/);
  assert.equal(storm.hazards.find((h) => h.id === 'wind').title, 'Sturmböen bis 70 km/h');
  assert.deepEqual(tour().hazards, []);
  const ice = (code, mm) => tour({ hourly: { weather_code: series(time, 1, during([9], code)), precipitation: series(time, 0, during([9], mm)) } }).hazards.map((h) => [h.id, h.level]);
  assert.deepEqual(ice(66, 0.8), [['ice', 'red']]);
  assert.deepEqual(ice(56, 0), [['ice', 'yellow']]);
  const felt = (value) => tour({ hourly: { apparent_temperature: series(time, value) } }).hazards.map((h) => [h.id, h.level]);
  assert.deepEqual([felt(-16), felt(-28), felt(33), felt(39)], [[['cold', 'yellow']], [['cold', 'red']], [['heat', 'yellow']], [['heat', 'red']]]);
});

test('Dunkelheit am Ziel und beim Start', () => {
  assert.match(tour({ startClock: '18:30' }).hazards.find((h) => h.id === 'dark').detail, /Sonnenuntergang 21:15 Uhr, Ziel 22:5\d Uhr/);
  assert.equal(tour({ startClock: '04:00' }).hazards.find((h) => h.id === 'dawn').detail, 'Sonnenaufgang 05:30 Uhr.');
});

test('der Startvorschlag weicht dem Gewitter aus und nennt keinen, wenn schon alles passt', () => {
  assert.equal(tour().suggestion, null);
  const stormy = { weather_code: series(time, 1, during([12, 13, 14, 15, 16], 95)), precipitation: series(time, 0, during([12, 13, 14, 15, 16], 6)) };
  const result = tour({ startClock: '10:00', hourly: stormy });
  assert.deepEqual([result.suggestion.clock, result.suggestion.reason], ['07:00', 'vermeidet Gewitter']);
  assert.equal(result.days.length, 2);
  assert.deepEqual(result.days.map((d) => d.level), ['red', 'none']);
});

test('Gegenwind und Rückenwind nach der Fahrtrichtung', () => {
  const north = HIKE.points;
  assert.deepEqual(relativeWind(north, 3, { wind: 20, windDir: 0 }), { headwindKmh: 20, label: 'Gegenwind' });
  assert.deepEqual(relativeWind(north, 3, { wind: 20, windDir: 180 }), { headwindKmh: -20, label: 'Rückenwind' });
  assert.equal(relativeWind(north, 3, { wind: 20, windDir: 90 }).label, 'Seitenwind');
  assert.equal(relativeWind(north, 3, { wind: null, windDir: 90 }), null);
});

test('Anstiege ab 100 Höhenmetern', () => {
  const [climb] = findClimbs(HIKE);
  near(climb.lengthKm, 5, 0.3);
  near(climb.gainM, 600, 15);
  near(climb.gradePct, 12, 0.6);
  assert.deepEqual(findClimbs(track(line(10, (km) => 1000 + 40 * Math.sin(km)))), [], 'welliges Gelände ist kein Anstieg');
  const two = track(line(20, (km) => (km % 10 < 5 ? 1000 + (km % 10) * 60 : 1300 - ((km % 10) - 5) * 60)));
  assert.equal(findClimbs(two).length, 2);
});

test('Hangneigung am Weg nach Länge, nicht nach Zahl der Punkte', () => {
  const terrain = HIKE.points.map((p) => ({ slopeDeg: p.distFromStartKm <= 5 ? 20 : 36, aspectDeg: 0 }));
  const slopes = describeSlopes(HIKE, terrain);
  near(slopes.share.under30, 50, 1);
  near(slopes.share.from35, 50, 1);
  assert.equal(slopes.maxDeg, 36);
  assert.equal(describeSlopes(HIKE, terrain.map((t, i) => (i === 2 ? null : t))), null, 'mit Lücken keine Aussage');
});

test('Skitour: Gefahrenstufe aus dem gültigen Bericht nach Höhe und Tageszeit', () => {
  const bulletin = {
    validStartMs: at('2026-07-01T00:00'), validEndMs: at('2026-07-01T17:00'),
    ratings: [{ level: 3, period: 'all_day', lower: 1500, upper: null }, { level: 1, period: 'all_day', lower: null, upper: 1500 }]
  };
  const levels = tour({ sportType: 'ski_touring', bulletin }).stops.map((s) => [s.kind, s.avalancheLevel]);
  assert.deepEqual([levels[0], levels.find(([kind]) => kind === 'top')], [['start', 1], ['top', 3]]);
  const outdated = { ...bulletin, validStartMs: at('2026-06-29T17:00'), validEndMs: at('2026-06-30T17:00') };
  assert.ok(tour({ sportType: 'ski_touring', bulletin: outdated }).stops.every((s) => s.avalancheLevel === null), 'ein abgelaufener Bericht gilt nicht');
});

test('Hinweise zum Boden folgen aus der Vorhersage', () => {
  const cold = { temperature_2m: series(time, -2), precipitation: series(time, 0, during([9, 10], 1)), snow_depth: series(time, 0.35) };
  const result = tour({ hourly: cold });
  const notes = describeGround(result, [{ forecast: forecast({ day: DAY, days: 2 }) }], NOW);
  assert.ok(notes.some((n) => n.includes('35 cm Schnee')));
  assert.ok(notes.some((n) => n.includes('Glätte ist möglich')));
  assert.deepEqual(describeGround(tour(), [], NOW), []);
});

test('Höhenprofil: Steigung über 100 m und Platz für die Beschriftung', () => {
  const grades = gradesAlong(HIKE.points);
  near(grades[Math.floor(grades.length / 4)], 12, 0.5);
  const spot = findLabelSpot(HIKE.points, 1300, 700, 0.3);
  assert.equal(spot.hits, 0, 'die Linie läuft nicht durch die Schrift');
});

test('die Sportart steht oft in der Datei', () => {
  const sport = (type) => sportFromGpx(`<trk><type>${type}</type></trk>`);
  assert.deepEqual(['Ski Touring', 'trail_running', 'e-bike', 'mountain_biking', 'cycling', 'hiking', 'other'].map(sport),
    ['ski_touring', 'trailrun', 'e_bike', 'gravel_mtb', 'road_bike', 'hiking', null]);
  assert.equal(sportFromGpx('<trk/>'), null);
});
