import test from 'node:test';
import assert from 'node:assert/strict';
import { requestWeight } from '../core/apiBudget.js';
import { buildForecastUrl } from '../core/forecast.js';
import { buildWidget, widgetUrls } from '../core/widgetForecast.js';
import { at, during, forecast, series } from './helpers/weather.js';

const NOW = at('2026-07-01T14:20');
const MINUTE = 60 * 1000;
const base = forecast({ days: 3 });
const { time } = base.hourly;
const place = { name: 'Testdorf' };

/** Vorhersage mit Regen in den genannten Stunden des ersten Tages */
const withRain = (hours, mm = 1) => forecast({
  days: 3, elevation: 700,
  daily: { temperature_2m_max: [24.4, 20, 20], temperature_2m_min: [11.6, 10, 10] },
  hourly: {
    temperature_2m: series(time, 18), relative_humidity_2m: series(time, 60),
    precipitation: series(time, 0, during(hours, mm)), weather_code: series(time, 1, during(hours, 61)), precipitation_probability: series(time, 5, during(hours, 80))
  }
});

/** Antwort des Radars: 0,01 mm in 5 Minuten je Schritt ab Lauf `run` */
const radar = (amount, run = NOW - 5 * MINUTE) => ({
  latlon_position: { x: 0, y: 0 },
  radar: Array.from({ length: 37 }, (_, i) => run + (i - 12) * 5 * MINUTE).map((ms) => ({
    timestamp: new Date(ms).toISOString(), source: `radar::${new Date(run).toISOString()}`, precipitation_5: [[amount((ms - NOW) / MINUTE)]]
  }))
});

test('Widget: Adressen nennen den Ort höchstens auf 100 m genau', () => {
  const urls = widgetUrls({ lat: 47.72649, lon: 10.31391, elevation: 674.4 }, NOW);
  assert.match(urls.forecast, /latitude=47\.726&longitude=10\.314&/);
  assert.match(urls.forecast, /forecast_days=3&/);
  assert.match(urls.radar, /lat=47\.726&lon=10\.314&/);
  assert.equal(widgetUrls({ lat: 36.7, lon: -4.4 }, NOW).radar, undefined, 'außerhalb der Radarabdeckung');
  assert.equal(widgetUrls({ lat: NaN, lon: 1 }, NOW), null);
});

test('Widget: fragt nur ab, was es zeigt, und kostet höchstens halb so viel wie die App', () => {
  const place = { lat: 47.726, lon: 10.314, elevation: 674 };
  const url = widgetUrls(place, NOW).forecast;
  assert.ok(requestWeight(url) <= requestWeight(buildForecastUrl(place)) / 2, `${requestWeight(url)} Abrufe`);
  const fields = new URL(url).searchParams.get('hourly').split(',');
  // Ohne diese Werte zeigte das Widget nachts Sonne oder im Gebirge Regen statt Schnee
  for (const key of ['is_day', 'snowfall', 'sunshine_duration', 'relative_humidity_925hPa', 'geopotential_height_850hPa']) assert.ok(fields.includes(key), key);
});

test('Widget: die aktuellen Werte kommen aus der Viertelstunde mit demselben Stempel', () => {
  const weather = (current) => ({
    ...withRain([]), current,
    minutely_15: {
      time: ['2026-07-01T14:00', '2026-07-01T14:15', '2026-07-01T14:30', '2026-07-01T14:45', '2026-07-01T15:00'],
      temperature_2m: [21, 22, 26, 26, 26], precipitation: [0, 0.8, 0, 0, 0], weather_code: [1, 63, 1, 1, 1]
    }
  });
  const now = (current) => buildWidget({ place, forecast: weather(current), nowMs: NOW }).entries[0];
  const slim = now({ time: '2026-07-01T14:15', interval: 900, is_day: 1 });
  assert.equal(slim.temp, '22°');
  assert.equal(slim.label, 'Regen', '0,8 mm in 15 Minuten sind 3,2 mm je Stunde');
  assert.deepEqual(slim, now({ time: '2026-07-01T14:15', interval: 900, is_day: 1, temperature_2m: 22, precipitation: 0.8, weather_code: 63 }), 'wie mit abgefragten Werten');
  assert.equal(now({ time: '2026-07-01T14:15', interval: 900, is_day: 1, temperature_2m: 19 }).temp, '19°', 'gelieferte Werte gehen vor');
});

test('Widget: eine Stunden alte Vorhersage zeigt trotzdem die Werte von jetzt und nennt ihren eigenen Stand', () => {
  const kept = {
    ...withRain([]), current: { time: '2026-07-01T12:00', interval: 900, is_day: 1, temperature_2m: 12, precipitation: 0, weather_code: 1 },
    minutely_15: {
      time: ['2026-07-01T12:00', '2026-07-01T14:00', '2026-07-01T14:15', '2026-07-01T14:30'],
      temperature_2m: [12, 21, 22, 26], precipitation: [0, 0, 0.8, 0], weather_code: [1, 1, 63, 1]
    }
  };
  const widget = buildWidget({ place, forecast: kept, nowMs: NOW, loadedMs: at('2026-07-01T12:03') });
  assert.equal(widget.asOf, '12:03 Uhr', 'der Stand ist der wirkliche Abruf');
  assert.equal(widget.entries[0].temp, '22°');
  assert.equal(widget.entries[0].label, 'Regen');
  const later = buildWidget({ place, forecast: kept, nowMs: at('2026-07-01T17:40'), loadedMs: at('2026-07-01T12:03') });
  assert.equal(later.entries[0].temp, '18°', 'reichen die Viertelstunden nicht mehr, gilt die Stunde');
});

test('Widget: jetzt, Tageswerte und die nächsten Stunden', () => {
  const widget = buildWidget({ place, forecast: withRain([16, 17]), nowMs: NOW });
  const [now] = widget.entries;
  assert.equal(widget.place, 'Testdorf');
  assert.equal(widget.asOf, '14:20 Uhr');
  assert.deepEqual([now.temp, now.high, now.low], ['18°', '24°', '12°']);
  assert.deepEqual(now.hours.map((h) => h.clock), ['15 Uhr', '16 Uhr', '17 Uhr', '18 Uhr', '19 Uhr', '20 Uhr']);
  assert.deepEqual(now.hours.map((h) => h.symbol.includes('rain')), [false, true, true, false, false, false]);
  assert.deepEqual(now.hours.map((h) => h.chance), [null, '80 %', '80 %', null, null, null]);
  assert.equal(widget.credit, 'Open-Meteo');
  const dry = buildWidget({ place, forecast: withRain([]), radar: radar(() => 0), nowMs: NOW }).entries[0].rain;
  assert.deepEqual([dry.status, dry.short], ['dry', 'Trocken bis 16:15'], 'auch ohne Regen nennt das Widget, bis wann');
});

test('Widget: Ansichten für zwölf Stunden, jede mit ihren eigenen Werten', () => {
  const { entries } = buildWidget({ place, forecast: withRain([16, 17]), nowMs: NOW });
  assert.equal(entries[0].ms, NOW);
  assert.equal(entries[1].ms, at('2026-07-01T14:30'));
  assert.equal(entries.at(-1).ms, at('2026-07-02T02:00'));
  assert.ok(entries.every((e, i) => i === 0 || e.ms > entries[i - 1].ms));
  const later = entries.find((e) => e.ms === at('2026-07-01T17:00'));
  assert.match(later.label, /Regen/);
  assert.equal(entries.at(-1).high, '20°', 'nach Mitternacht gelten die Werte des neuen Tages');
});

test('Widget: Regen aus dem Radar mit festen Uhrzeiten', () => {
  const { entries, spoken, credit } = buildWidget({ place, forecast: withRain([]), radar: radar((m) => (m >= 30 && m < 60 ? 25 : 0)), nowMs: NOW });
  const { rain } = entries[0];
  assert.equal(rain.source, 'radar');
  assert.equal(rain.status, 'starts');
  assert.match(rain.text, /^Regen beginnt gegen 14:50 Uhr und dauert etwa 30 Minuten$/);
  assert.equal(rain.short, 'Regen ab 14:50');
  assert.equal(rain.bars.filter((b) => b > 0).length, 6);
  assert.equal(entries.find((e) => e.ms === at('2026-07-01T15:00')).rain.short, 'Regen bis 15:20');
  assert.match(spoken.rain, /^Testdorf: Regen beginnt gegen 14:50 Uhr/);
  assert.equal(credit, 'Open-Meteo · DWD');
});

test('Widget: gefrierender Regen steht kurz da, damit die Uhrzeit auch im kleinen Widget lesbar bleibt', () => {
  const icy = withRain([14, 15, 16, 17]);
  icy.hourly.temperature_2m = series(time, -3);
  icy.hourly.weather_code = series(time, 1, during([14, 15, 16, 17], 67));
  const { rain } = buildWidget({ place, forecast: icy, radar: radar(() => 25), nowMs: NOW }).entries[0];
  assert.equal(rain.short, 'Gefr. Regen bis nach 16:15');
  assert.match(rain.text, /^Gefrierender Regen/, 'Siri sagt es ausgeschrieben');
});

test('Widget: ein altes Radarbild zählt nicht, Grad Fahrenheit und Minusgrade', () => {
  const old = buildWidget({ place, forecast: withRain([]), radar: radar(() => 25, NOW - 40 * MINUTE), nowMs: NOW });
  assert.ok(!old.entries[0].rain || old.entries[0].rain.source === 'model');
  assert.equal(buildWidget({ place, unit: 'fahrenheit', forecast: withRain([]), nowMs: NOW }).entries[0].temp, '64°');
  const frost = withRain([]);
  frost.hourly.temperature_2m = series(time, -4);
  assert.match(buildWidget({ place, forecast: frost, nowMs: NOW }).spoken.weather, /minus 4 Grad/);
});

test('Widget: ohne brauchbare Vorhersage keine Ansicht', () => {
  assert.equal(buildWidget({ place, forecast: { error: true }, nowMs: NOW }), null);
  assert.equal(buildWidget({ place, forecast: withRain([]), nowMs: NOW + 10 * 86400000 }), null);
});
