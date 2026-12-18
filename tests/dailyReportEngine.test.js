import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyReport } from '../core/dailyReportEngine.js';

test('buildDailyReport uses target day index (dIdx/hDayStart) instead of mixing day 0', () => {
  const hours = [];
  const rain = [];
  const snow = [];
  const gust = [];
  const code = [];
  const freeze = [];
  const uv = [];
  const pop = [];
  const clouds = [];

  for (let d = 0; d < 2; d++) {
    const dayStr = d === 0 ? '2026-12-18' : '2026-12-19';
    for (let h = 0; h < 24; h++) {
      hours.push(`${dayStr}T${String(h).padStart(2, '0')}:00`);
      // Day 0 is stormy/rainy; Day 1 is calm/dry
      rain.push(d === 0 ? 5.0 : 0.0);
      snow.push(0);
      gust.push(d === 0 ? 80 : 12);
      code.push(d === 0 ? 95 : 1);
      freeze.push(d === 0 ? 900 : 2400);
      uv.push(d === 0 ? 1 : 4);
      pop.push(d === 0 ? 100 : 5);
      clouds.push(d === 0 ? 100 : 10);
    }
  }

  const weather = {
    current: { temperature_2m: 2 },
    hourly: {
      time: hours,
      precipitation: rain,
      rain,
      showers: rain.map(() => 0),
      snowfall: snow,
      wind_gusts_10m: gust,
      weather_code: code,
      freezing_level_height: freeze,
      uv_index: uv,
      precipitation_probability: pop,
      cloud_cover: clouds
    },
    daily: {
      time: ['2026-12-18', '2026-12-19'],
      weather_code: [95, 1],
      temperature_2m_max: [4, 9],
      temperature_2m_min: [-2, 1],
      precipitation_sum: [25, 0],
      precipitation_probability_max: [100, 5],
      wind_gusts_10m_max: [80, 12],
      sunshine_duration: [0, 21600],
      uv_index_max: [1, 4],
      snowfall_sum: [0, 0]
    }
  };

  const report = buildDailyReport(
    { location: { name: 'Durach', isMountain: false } },
    weather,
    { dateString: '2026-12-19', hour: 7, minute: 0 }
  );

  assert.equal(report.type, 'briefing');
  assert.doesNotMatch(report.body, /Gewitter|Sturm|80 km\/h|100% Regen/i);
  assert.match(report.body, /1° bis 9°C|1°C bis 9°C/);
});
