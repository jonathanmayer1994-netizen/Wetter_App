import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyReport } from '../core/dailyReportEngine.js';
import { completeLayers } from '../core/alpinePhysics.js';
import { summarizeDays } from '../core/dayData.js';
import { during, forecast, hoursOf, series } from './helpers/weather.js';

const time = hoursOf('2026-11-20', 2, 1);
const span = (from, to, value) => during(Array.from({ length: to - from }, (_, i) => from + i), value);

function report({ place = { name: 'Durach', elevation: 714 }, day = '2026-11-20', pollenOutlook = null, layers = null, ...hourly }) {
  const f = forecast({ day: '2026-11-20', days: 2, offset: 3600, hourly, daily: { sunrise: ['2026-11-20T07:30', '2026-11-21T07:31'], sunset: ['2026-11-20T16:35', '2026-11-21T16:34'] } });
  if (layers) {
    const [t925, t850, t700] = layers;
    Object.assign(f.hourly, {
      temperature_925hPa: series(time, t925), temperature_850hPa: series(time, t850), temperature_700hPa: series(time, t700), geopotential_height_850hPa: series(time, 1450),
      relative_humidity_925hPa: series(time, 95), relative_humidity_850hPa: series(time, 95), relative_humidity_700hPa: series(time, 95)
    });
    completeLayers(f.hourly);
  }
  f.daily = summarizeDays(f.daily, f.hourly);
  return buildDailyReport({ location: place, pollenOutlook }, f, { dateString: day });
}
const lines = (options) => report(options).body.split('\n');

test('der Bericht gehört zum genannten Tag und nicht zum vorherigen', () => {
  const stormy = { weather_code: series(time, 1, span(0, 24, 95)), wind_gusts_10m: series(time, 12, span(0, 24, 80)), precipitation: series(time, 0, span(0, 24, 2)), temperature_2m: series(time, (i) => (i < 24 ? 3 : 1 + ((i - 24) % 9))) };
  assert.match(report(stormy).body, /Gewitter/);
  const next = report({ ...stormy, day: '2026-11-21' });
  assert.doesNotMatch(next.body, /Gewitter|Böen|Regen/);
  assert.match(next.body, /1 bis 9 °C/);
  assert.deepEqual([next.type, next.id, next.title], ['briefing', 'briefing-2026-11-21', 'Heute in Durach']);
});

test('Regentag im Tal mit Schneefallgrenze der nassen Stunden', () => {
  const [first, second] = lines({ temperature_2m: series(time, 4), weather_code: series(time, 3, span(8, 16, 61)), precipitation: series(time, 0, span(8, 16, 1)), precipitation_probability: series(time, 10, span(8, 16, 80)), layers: [4, 0, -10] });
  assert.equal(first, 'Dauerregen • 4 bis 4 °C • kaum Sonne');
  assert.match(second, /^🌧️ 8,0 mm Regen, Risiko 80 % • Schnee ab etwa 1\.\d50 m$/);
});

test('Schneetag am Berg mit Neuschnee und Böen', () => {
  const [first, second] = lines({
    place: { name: 'Nebelhorn', elevation: 2224 }, temperature_2m: series(time, -6), weather_code: series(time, 3, span(8, 18, 73)),
    precipitation: series(time, 0, span(8, 18, 1.2)), snowfall: series(time, 0, span(8, 18, 0.84)), wind_gusts_10m: series(time, 20, span(12, 13, 65))
  });
  assert.match(first, /^Kräftiger Schnee • -6 bis -6 °C/);
  assert.match(second, /❄️ 8,4 cm Neuschnee.*💨 Böen bis 65 km\/h/);
});

test('Sommertag mit Hitze, UV und Gewitter am Nachmittag', () => {
  const [first, second] = lines({
    place: { name: 'Bozen', elevation: 262 }, temperature_2m: series(time, (i) => (i % 24 === 15 ? 34 : 19)), uv_index: series(time, (i) => (i % 24 === 13 ? 8.4 : 0)),
    weather_code: series(time, 1, span(15, 17, 96)), precipitation: series(time, 0, span(15, 17, 2.5)), sunshine_duration: series(time, 0, span(8, 14, 3600))
  });
  assert.match(first, /^Gewitter und Hagel • 19 bis 34 °C • 6 h Sonne, vor allem vormittags$/);
  assert.match(second, /5,0 mm Regen, vor allem von 14 bis 17 Uhr|5,0 mm Regen, vor allem von 15 bis 18 Uhr/);
  assert.match(second, /⚡ Gewitter mit Hagel möglich ab etwa 15 Uhr • 🥵 Hitze bis 34 °C • UV-Index 8 \(sehr hoch\)/);
});

test('Glatteis steht im Bericht, Pollen nur ab „mäßig“', () => {
  const ice = lines({ temperature_2m: series(time, -1), weather_code: series(time, 3, during([8], 66)), precipitation: series(time, 0, during([8], 0.5)) });
  assert.match(ice[0], /^Gefrierender Regen/);
  assert.match(ice[1], /🧊 Glatteis möglich ab etwa 8 Uhr/);
  const outlook = (level) => ({ level, top: { name: 'Birke', icon: '🌿', value: 90 }, others: [], peakStart: 12, peakEnd: 15, calmFrom: null });
  assert.match(report({ pollenOutlook: outlook(3) }).body, /🌿 Birke: hohe Pollenbelastung/);
  assert.doesNotMatch(report({ pollenOutlook: outlook(1) }).body, /Birke/);
});

test('ohne Vorhersage für den Tag gibt es keinen Bericht', () => {
  assert.equal(report({ day: '2026-11-25' }), null);
  assert.equal(buildDailyReport({}, null, { dateString: '2026-11-20' }), null);
});
