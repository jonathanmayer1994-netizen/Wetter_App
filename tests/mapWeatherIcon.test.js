import test from 'node:test';
import assert from 'node:assert/strict';
import { describeMapWeather, formatPrecipRate } from '../core/mapWeatherIcon.js';

test('precipitation on the map always wins over a clear-sky code', () => {
  const w = describeMapWeather({ precip: 0.2, precipPhase: 'rain', weatherCode: 0, cloudCover: 10, isDay: true });
  assert.deepEqual([w.phase, w.icon], ['rain', '🌧️']);
  assert.equal(describeMapWeather({ precip: 0.06, precipPhase: 'trace', weatherCode: 0 }).icon, '🌧️');
  assert.equal(describeMapWeather({ precip: 1, precipPhase: 'snow', weatherCode: 1 }).icon, '❄️');
  assert.equal(describeMapWeather({ precip: 1, precipPhase: 'sleet', weatherCode: 1 }).icon, '🌨️');
});

test('a rain code without precipitation on the map falls back to cloud cover', () => {
  assert.equal(describeMapWeather({ precip: 0, weatherCode: 61, cloudCover: 95, isDay: true }).icon, '☁️');
  assert.equal(describeMapWeather({ precip: 0, weatherCode: 80, cloudCover: 5, isDay: false }).icon, '🌙');
});

test('thunderstorms stay visible with and without precipitation', () => {
  for (const precip of [0, 3]) assert.equal(describeMapWeather({ precip, precipPhase: 'rain', weatherCode: 95 }).icon, '⛈️');
});

test('missing data shows no invented weather', () => {
  assert.equal(describeMapWeather(null).label, 'Keine Daten');
});

test('visible drizzle is never labelled as 0.0 mm/h', () => {
  assert.equal(formatPrecipRate(0.04), '< 0.1 mm/h');
  assert.equal(formatPrecipRate(0), '0 mm/h');
  assert.equal(formatPrecipRate(0.24), '0.2 mm/h');
});
