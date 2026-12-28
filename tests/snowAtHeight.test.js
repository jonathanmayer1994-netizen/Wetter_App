import test from 'node:test';
import assert from 'node:assert/strict';
import { describeConditions, describeNow, forecastAt, hourAt } from '../core/conditions.js';
import { prepareForecast } from '../core/forecast.js';
import { computeAltitudeProfile } from '../core/physics/altitudeProfile.js';
import { phaseAtHeight, precipAs, snowInsteadOfRain } from '../core/physics/snowAtHeight.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const time = hoursOf('2026-07-01', 1, 1);
const now = at('2026-07-01T14:20');

/** Luft mit 6,5 °C Abnahme je Kilometer: Nullgradgrenze bei etwa 2.500 m, Schneefallgrenze gut 200 m darunter */
const layers = Object.fromEntries([[925, 780], [850, 1520], [700, 3120]].flatMap(([hpa, z]) => [
  [`temperature_${hpa}hPa`, series(time, (2500 - z) * 0.0065)], [`relative_humidity_${hpa}hPa`, series(time, 95)]
]));
/** Antwort des Wetterdienstes für einen Ort: von 14 bis 15 Uhr fallen 2 mm, laut Dienst als Regenschauer */
const answer = ({ elevation, code = 80, hourly = {}, ...rest }) => ({
  ...forecast({
    hourly: {
      ...layers, geopotential_height_850hPa: series(time, 1520), temperature_2m: series(time, Math.round((2500 - elevation) * 0.065) / 10),
      precipitation: series(time, 0, during([14], 2)), weather_code: series(time, 3, during([14], code)), ...hourly
    }
  }),
  elevation, ...rest
});

test('über der Schneefallgrenze ist der Regen des Wetterdienstes Schnee, mit passender Menge', () => {
  const summit = prepareForecast(answer({ elevation: 2900 }));
  const hour = hourAt(summit.hourly, 14);
  assert.deepEqual([hour.temp, hour.rate, hour.code, hour.snowCm], [-2.6, 2, 85, 1.4]);
  assert.equal(describeConditions(hour).phase, 'snow');
  assert.equal(summit.daily.snowfall_sum[0], 1.4, 'auch in der Tagessumme');
  assert.equal(summit.daily.precipitation_sum[0], 2, 'die Wassermenge bleibt');
  const valley = prepareForecast(answer({ elevation: 700 }));
  assert.deepEqual([hourAt(valley.hourly, 14).code, hourAt(valley.hourly, 14).snowCm], [80, 0], 'im Tal bleibt es Regen');
});

test('rund um die Schneefallgrenze fällt Schnee und Regen vermischt', () => {
  assert.deepEqual([1399, 1400, 1599, 1600].map((z) => phaseAtHeight(z, 1500)), ['rain', 'sleet', 'sleet', 'snow']);
  // Schneefallgrenze gut 200 m unter der Nullgradgrenze von 2.500 m
  const slope = prepareForecast(answer({ elevation: 2300 }));
  const hour = hourAt(slope.hourly, 14);
  assert.deepEqual([hour.rate, hour.code, hour.snowCm], [2, 68, 0.63]);
  assert.deepEqual([describeConditions(hour).label, describeConditions(hour).phase], ['Schneeregen', 'sleet']);
  // Nennt der Dienst dort schon mehr Schnee, bleibt es dabei
  assert.deepEqual([precipAs('sleet', 73, 2, 1.4), precipAs('sleet', 61, 1, 0.7)], [{ code: 73, snowCm: 1.4 }, { code: 61, snowCm: 0.7 }]);
  assert.deepEqual([precipAs('sleet', 65, 5, 0), precipAs('snow', 65, 5, 0), precipAs('rain', 65, 5, 0)].map((p) => [p.code, p.snowCm]), [[69, 1.58], [75, 3.5], [65, 0]]);
});

test('gefrierender Regen und Gewitter behalten ihren Code, Schnee wird nie zu Regen', () => {
  const codeAt = (elevation, code) => hourAt(prepareForecast(answer({ elevation, code })).hourly, 14).code;
  assert.deepEqual([codeAt(2900, 66), codeAt(2900, 95), codeAt(2900, 73), codeAt(700, 73)], [66, 95, 73, 73]);
  assert.equal(hourAt(prepareForecast(answer({ elevation: 2900, code: 66 })).hourly, 14).snowCm, 0);
  assert.equal(describeConditions(hourAt(prepareForecast(answer({ elevation: 2900, code: 95 })).hourly, 14)).phase, 'snow', 'im Gewitter fällt dort Schnee');
});

test('„Jetzt“ und die Viertelstunden folgen derselben Regel, der Zwischenspeicher bleibt unverändert', () => {
  const quarters = { time: ['2026-07-01T14:15', '2026-07-01T14:30', '2026-07-01T14:45'], temperature_2m: [-2, -2, -2], precipitation: [0.5, 0.5, 0.5], weather_code: [61, 61, 63] };
  const current = { time: '2026-07-01T14:15', interval: 900, temperature_2m: -2, precipitation: 0.5, snowfall: 0, weather_code: 61, cloud_cover: 100 };
  const raw = answer({ elevation: 2900, current, minutely_15: quarters });
  const summit = prepareForecast(raw);
  assert.deepEqual([summit.current.weather_code, summit.current.snowfall], [71, 0.35]);
  assert.deepEqual(summit.minutely_15.weather_code, [71, 71, 73]);
  assert.deepEqual([raw.minutely_15.weather_code, raw.hourly.weather_code[15], raw.current.weather_code], [[61, 61, 63], 80, 61]);
  assert.deepEqual([describeNow(summit, null, now).phase, describeConditions(forecastAt(summit, at('2026-07-01T14:40'))).phase], ['snow', 'snow']);
});

test('Touren ohne Feuchte richten sich nach der Nullgradgrenze, ohne Luftschichten nach der Temperatur', () => {
  const wet = { precipitation: series(time, 1), weather_code: series(time, 61) };
  const codeAt = (elevation, hourly) => {
    const f = structuredClone(forecast({ hourly: { ...wet, ...hourly } }));
    snowInsteadOfRain({ elevation, hourly: f.hourly });
    return f.hourly.weather_code[12];
  };
  const tour = { freezing_level_height: series(time, 2500), snowfall_height: series(time, null), temperature_2m: series(time, 1) };
  assert.deepEqual([2400, 2350, 2250, 2150].map((z) => codeAt(z, tour)), [71, 68, 68, 61], 'die Schneefallgrenze liegt im Mittel 200 m unter der Nullgradgrenze');
  assert.deepEqual([-1.1, 0.9, 1.1].map((temp) => codeAt(1500, { temperature_2m: series(time, temp) })), [71, 68, 61]);
  assert.equal(codeAt(null, { snowfall_height: series(time, 500), temperature_2m: series(time, 8) }), 61, 'ohne Höhe zählt die Temperatur');
});

test('Bergansicht: Gipfel, Stufen und Schneefallgrenze passen zusammen', () => {
  const profile = computeAltitudeProfile({ weatherData: prepareForecast(answer({ elevation: 2900 })), peakElevation: 2900, nowMs: at('2026-07-01T14:10') });
  const { snowLevel, levels } = profile[0];
  assert.ok(snowLevel > 2200 && snowLevel < 2450, String(snowLevel));
  assert.deepEqual(levels.map(({ z, phase }) => [z, phase]), [[2900, 'snow'], [2500, 'snow'], [2000, 'rain'], [1500, 'rain']]);
});
