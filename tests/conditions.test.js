import test from 'node:test';
import assert from 'node:assert/strict';
import { currentValues, describeConditions, describeNow, forecastAt, formatRate, hourAt, staysDry, weatherAt } from '../core/conditions.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const time = hoursOf('2026-07-01', 1, 1);
const now = at('2026-07-01T14:20');

test('eine Stunde nennt Temperatur zu Beginn und Menge während der Stunde', () => {
  const { hourly } = forecast({
    hourly: {
      temperature_2m: series(time, (i) => i), precipitation: series(time, 0, during([14], 1.5)), weather_code: series(time, 1, during([14], 80)),
      wind_gusts_10m: series(time, 15, during([14], 55)), cloud_cover: series(time, (i) => i)
    }
  });
  const hour = hourAt(hourly, 14);
  assert.deepEqual([hour.temp, hour.rate, hour.code, hour.gusts, hour.cloudCover], [14, 1.5, 80, 55, 14.5]);
  assert.equal(hourAt(hourly, 13).rate, 0);
  assert.equal(hourAt(hourly, 24).rate, null, 'hinter dem Ende der Reihe');
});

test('jetzt: aktuelle Werte nur, solange sie frisch sind', () => {
  const f = forecast({ hourly: { temperature_2m: series(time, (i) => i) }, current: { time: '2026-07-01T14:15', temperature_2m: 21, precip_rate: 0 } });
  assert.equal(currentValues(f, now).temperature_2m, 21);
  assert.equal(currentValues(f, now + 60 * 60000).temperature_2m, 15, 'danach die nächste Vorhersagestunde');
  assert.equal(currentValues(f, now + 48 * 3600000), null, 'nach dem Ende der Vorhersage nichts');
});

test('ohne frische Istwerte gelten Regen, Böen und Wettercode der laufenden Stunde', () => {
  const f = forecast({
    hourly: {
      precipitation: series(time, 0, during([13], 9)), weather_code: series(time, 1, during([13], 95)), wind_gusts_10m: series(time, 15, during([14], 60))
    }
  });
  const values = currentValues(f, now);
  assert.deepEqual([values.precip_rate, values.weather_code, values.wind_gusts_10m], [0, 1, 60], 'das Gewitter von 13 bis 14 Uhr ist vorbei');
});

test('zwischen zwei Stunden wird die Temperatur gemittelt, eine Regenmenge nie', () => {
  const f = forecast({ hourly: { temperature_2m: series(time, (i) => i), precipitation: series(time, 0, during([14], 2)) } });
  const point = forecastAt(f, at('2026-07-01T14:30'));
  assert.equal(point.temp, 14.5);
  assert.equal(point.rate, 2);
  assert.equal(forecastAt(f, at('2026-07-01T15:00')).rate, 0, 'ab 15 Uhr gilt die nächste Stunde');
});

test('das Viertelstundenraster wird auf mm je Stunde umgerechnet', () => {
  const f = forecast({ minutely_15: { time: ['2026-07-01T14:15', '2026-07-01T14:30', '2026-07-01T14:45'], temperature_2m: [18, 18, 18], precipitation: [0, 0.5, 0], weather_code: [1, 61, 1] } });
  assert.equal(forecastAt(f, at('2026-07-01T14:20')).rate, 2);
  assert.equal(forecastAt(f, at('2026-07-01T14:20')).code, 61);
});

test('das Radar am Ort geht dem Modell vor', () => {
  const wet = forecast({ hourly: { precipitation: series(time, 0, during([14], 2)), weather_code: series(time, 1, during([14], 61)), cloud_cover: series(time, 95) } });
  assert.equal(describeNow(wet, null, now).label, 'Leichter Regen');
  assert.equal(describeNow(wet, 0, now).label, 'Bedeckt', 'trockenes Radar');
  const dry = forecast();
  assert.equal(describeNow(dry, null, now).isWet, false);
  assert.deepEqual([describeNow(dry, 4, now).label, describeNow(dry, 4, now).phase], ['Regen', 'rain']);
  assert.equal(weatherAt(dry, now, 4, now).fromRadar, true);
});

test('reiner Schneefall bleibt Schnee, auch wenn Radar oder Viertelstunde eine andere Menge nennen', () => {
  const cold = { temperature_2m: series(time, -5), cloud_cover: series(time, 100) };
  const snow = { ...cold, precipitation: series(time, 0, during([14], 2)), snowfall: series(time, 0, during([14], 1.4)), weather_code: series(time, 3, during([14], 73)) };
  const current = { time: '2026-07-01T14:15', temperature_2m: -5, precipitation: 0.5, precip_rate: 2, snowfall: 0.35, weather_code: 73, is_day: 1 };
  for (const radar of [null, 0.4, 5]) assert.equal(describeNow(forecast({ hourly: snow, current }), radar, now).phase, 'snow', `Radar ${radar}`);
  assert.equal(describeNow(forecast({ hourly: { ...snow, snowfall: series(time, 0, during([14], 0.7)) } }), null, now).phase, 'sleet', 'zur Hälfte Regen');
  assert.equal(describeNow(forecast({ hourly: cold }), 0.8, now).phase, 'snow', 'das Modell rechnet trocken, das Radar misst bei −5 °C');
  assert.equal(describeNow(forecast({ hourly: { temperature_2m: series(time, 0.5) } }), 0.8, now).phase, 'sleet');
  assert.equal(describeNow(forecast(), 0.8, now).phase, 'rain');
});

test('Symbol und Text widersprechen der Menge nicht', () => {
  const say = (values) => describeConditions(values).label;
  assert.equal(say({ code: 61, rate: 0, cloudCover: 100 }), 'Bedeckt', 'Regencode ohne Regen');
  assert.equal(say({ code: 3, rate: 12 }), 'Starker Regen');
  assert.equal(say({ code: 80, rate: 1, sunMinutes: 30 }), 'Sonne und Schauer');
  assert.equal(say({ code: 73, rate: 1, snowCm: 0.7 }), 'Schneefall');
  assert.equal(say({ code: 61, rate: 2, snowCm: 0.7 }), 'Schneeregen');
  assert.equal(say({ code: 3, rate: 2, snowCm: 0.63 }), 'Schneeregen', 'ohne Regencode zählt der Schneeanteil');
  assert.equal(say({ code: 45, rate: 0, sunMinutes: 0 }), 'Nebel');
  assert.equal(say({ code: 45, rate: 0, sunMinutes: 55 }), 'Sonnig');
  assert.equal(say({ code: 0, isDay: false }), 'Klar');
  assert.equal(describeConditions({ code: 95, rate: 0 }).isWet, true, 'Gewitter bleibt Gewitter');
  assert.equal(describeConditions({ code: 66, rate: 0.3 }).phase, 'freezing_rain');
  assert.notEqual(describeConditions({ code: 56, rate: 0, cloudCover: 100 }).phase, 'freezing_rain', 'ohne messbare Menge kein Glatteis');
});

test('Regenmengen in Worten', () => {
  assert.deepEqual([0.8, 0.04, 12.4, 0, null].map((v) => formatRate(v)), ['0,8 mm/h', '<\u20090,1 mm/h', '12 mm/h', '0,0 mm/h', '–']);
  assert.equal(formatRate(1.25, { withUnit: false }), '1,3');
});

test('trocken zum Planen heißt: kein Regen und kein hohes Risiko', () => {
  const hourly = { precipitation: [0, 0.3, 0, null], precipitation_probability: [20, 20, 80, 0] };
  assert.deepEqual([0, 1, 2, 3].map((i) => staysDry(hourly, i)), [true, false, false, false]);
});
