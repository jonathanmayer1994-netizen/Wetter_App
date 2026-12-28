import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDay, getDayHours, getDaySunshine, glazeByHour, summarizeDays } from '../core/dayData.js';
import { during, forecast, hoursOf, series } from './helpers/weather.js';

const time = hoursOf('2026-07-01', 1, 1);
const span = (from, to, value) => during(Array.from({ length: to - from }, (_, i) => from + i), value);

/** Tag aus stündlichen Angaben samt Tageswerten; `sun` in Minuten je Stunde */
function dayWith({ rain = {}, snow = {}, codes = {}, sun = {}, clouds = 95, temperature = 15 } = {}) {
  const f = forecast({
    hourly: {
      precipitation: series(time, 0, rain), snowfall: series(time, 0, snow), weather_code: series(time, 3, codes), temperature_2m: series(time, temperature),
      sunshine_duration: series(time, 0, Object.fromEntries(Object.entries(sun).map(([i, min]) => [i, min * 60]))), cloud_cover: series(time, clouds)
    }
  });
  f.daily = summarizeDays(f.daily, f.hourly);
  return f;
}
const labelOf = (options) => {
  const f = dayWith(options);
  return describeDay(f.daily, f.hourly, 0).label;
};

test('Mengen am Ende einer Stunde zählen zu dieser Stunde, Temperaturen gelten ab ihrem Beginn', () => {
  const f = dayWith({ rain: during([14], 2), temperature: 15 });
  f.hourly.temperature_2m = series(time, (i) => i);
  const day = getDayHours(f.daily, f.hourly, 0);
  assert.equal(day.precip[14], 2, 'Regen von 14 bis 15 Uhr');
  assert.equal(day.temps[14], 14);
  assert.equal(day.precip.length, 24);
  assert.deepEqual([day.sunriseText, day.sunsetText], ['05:30', '21:15']);
  assert.deepEqual([day.isDay[4], day.isDay[5], day.isDay[20], day.isDay[21]], [false, true, true, false], 'es zählt, was in der Stunde überwiegt');
});

test('ein Tag mit zu vielen Lücken bekommt keine Summe', () => {
  const f = forecast({ hourly: { precipitation: series(time, (i) => (i < 12 ? null : 1)), wind_gusts_10m: series(time, 30, during([23], 70)) } });
  const daily = summarizeDays(f.daily, f.hourly);
  assert.deepEqual(daily.precipitation_sum, [null]);
  assert.deepEqual(daily.wind_gusts_10m_max, [70], 'Böen bis 24 Uhr');
  assert.deepEqual(daily.uv_index_max, [0]);
});

test('Sonnenstunden und Anteil an der Tageslänge', () => {
  const f = dayWith({ sun: span(8, 16, 60) });
  const sun = getDaySunshine(f.daily, getDayHours(f.daily, f.hourly, 0), 0);
  assert.equal(sun.hours, 8);
  assert.equal(Math.round(sun.ratio * 100), 51);
  const unknown = forecast({ hourly: { sunshine_duration: series(time, null) } });
  assert.deepEqual(getDaySunshine(unknown.daily, getDayHours(unknown.daily, unknown.hourly, 0), 0), { hours: null, ratio: null });
});

test('Wolken und Sonne', () => {
  assert.equal(labelOf({ sun: span(6, 20, 60), clouds: 5 }), 'Sonnig');
  assert.equal(labelOf({ sun: span(8, 16, 60), clouds: 45 }), 'Heiter');
  assert.equal(labelOf({ sun: span(10, 14, 50), clouds: 70 }), 'Teils wolkig');
  assert.equal(labelOf({ sun: span(12, 13, 40), clouds: 90 }), 'Stark bewölkt');
  assert.equal(labelOf({ clouds: 100 }), 'Bedeckt');
  assert.equal(labelOf({ codes: span(7, 18, 45), clouds: 100 }), 'Dichter Nebel');
  assert.equal(labelOf({ codes: span(5, 9, 45), sun: span(10, 17, 60), clouds: 40 }), 'Frühnebel, sonnig');
});

test('Regen: Dauer, Menge und Tageszeit entscheiden über den Text', () => {
  assert.equal(labelOf({ rain: during([13], 0.6), codes: during([13], 61) }), 'Leichter Regen');
  assert.equal(labelOf({ rain: during([13], 0.6), codes: during([13], 80) }), 'Regenschauer');
  assert.equal(labelOf({ rain: span(8, 18, 0.8), codes: span(8, 18, 61) }), 'Dauerregen');
  assert.equal(labelOf({ rain: span(8, 18, 3), codes: span(8, 18, 63) }), 'Viel Regen');
  assert.equal(labelOf({ rain: span(22, 24, 1), codes: span(22, 24, 61), sun: span(7, 19, 60) }), 'Sonnig, abends Regen');
  assert.equal(labelOf({ rain: span(1, 4, 1), codes: span(1, 4, 61), sun: span(7, 19, 60) }), 'Sonnig, nachts Regen');
  assert.equal(labelOf({ rain: span(14, 16, 2), codes: span(14, 16, 80), sun: span(6, 14, 60) }), 'Sonne und Schauer');
});

test('Schnee heißt ein Tag nur, wenn überwiegend Schnee fällt', () => {
  const winter = { temperature: 0, clouds: 100 };
  assert.equal(labelOf({ ...winter, rain: span(8, 18, 1), snow: span(8, 18, 0.7), codes: span(8, 18, 73) }), 'Kräftiger Schnee');
  assert.equal(labelOf({ ...winter, rain: span(8, 12, 1), snow: span(8, 12, 0.6), codes: span(8, 12, 71) }), 'Schneefall');
  assert.equal(labelOf({ ...winter, rain: span(8, 11, 0.1), snow: span(8, 11, 0.07), codes: span(8, 11, 71) }), 'Leichter Schneefall');
  assert.equal(labelOf({ ...winter, codes: span(8, 11, 71) }), 'Leichter Schneefall', 'Schneegriesel ohne messbare Menge');
  // Ein einziger Schneecode macht aus einem Regentag keinen Schneetag
  assert.equal(labelOf({ ...winter, rain: span(8, 15, 1), codes: { ...span(8, 15, 61), ...during([14], 71) } }), 'Dauerregen');
  assert.equal(labelOf({ ...winter, rain: span(8, 14, 1), snow: span(8, 11, 0.7), codes: { ...span(8, 11, 73), ...span(11, 14, 61) } }), 'Schnee und Regen');
});

test('Schneeregen ist eine eigene Wetterlage, auch bei wenig Menge', () => {
  const sleet = (from, to, mm) => ({ temperature: 1, rain: span(from, to, mm), snow: span(from, to, Math.round(mm * 31.5) / 100), codes: span(from, to, 68) });
  assert.equal(labelOf(sleet(8, 11, 0.3)), 'Schneeregen');
  assert.equal(labelOf(sleet(8, 18, 2)), 'Schneeregen');
  assert.equal(labelOf({ ...sleet(22, 24, 1), sun: span(7, 19, 60) }), 'Sonnig, abends Schneeregen');
  assert.equal(labelOf({ temperature: 1, rain: span(8, 16, 1), snow: span(8, 11, 0.7), codes: { ...span(8, 11, 73), ...span(11, 16, 61) } }), 'Regen und Schnee', 'nacheinander ist nicht vermischt');
});

test('Gewitter und Glatteis gelten rund um die Uhr', () => {
  assert.equal(labelOf({ codes: during([15], 95), rain: during([15], 5) }), 'Gewitter');
  assert.equal(labelOf({ codes: during([2], 96), rain: during([2], 5) }), 'Gewitter und Hagel nachts');
  const ice = dayWith({ codes: during([3], 66), rain: during([3], 0.4), temperature: -1 });
  assert.equal(describeDay(ice.daily, ice.hourly, 0).label, 'Gefrierender Regen');
  assert.equal(describeDay(ice.daily, ice.hourly, 0).icon, '🌧️');
  assert.equal(glazeByHour(getDayHours(ice.daily, ice.hourly, 0))[3], 2);
  const drizzle = dayWith({ codes: during([3], 56), temperature: -1 });
  const said = describeDay(drizzle.daily, drizzle.hourly, 0);
  assert.equal(said.label, 'Bedeckt');
  assert.match(said.synopNote, /Gefrierender Sprühregen ist möglich/);
});

test('ohne Daten gibt es keine Wetterlage', () => {
  const f = forecast({ hourly: { temperature_2m: series(time, null) } });
  assert.equal(describeDay(f.daily, f.hourly, 0).label, 'Keine Daten');
  assert.equal(describeDay({}, {}, 0).label, 'Keine Daten');
});
