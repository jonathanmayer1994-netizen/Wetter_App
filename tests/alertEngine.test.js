import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAlertRules, getLocalTimeInfo, isHourInQuietWindow, isInMorningBriefingWindow } from '../core/push/alertEngine.js';
import { describeRainCourse, describeThunderstorm, describeWhen, findThunderstorms, rainStepsFromModel } from '../core/nowcastEngine.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const DAY = '2026-07-01';
const time = hoursOf(DAY, 2, 1);
const noon = at(`${DAY}T12:20`);
const weather = (hourly = {}, extra = {}) => forecast({ day: DAY, days: 2, timezone: 'Europe/Berlin', hourly, daily: { temperature_2m_max: [22, 22], temperature_2m_min: [11, 11] }, ...extra });
const RULES = { windAlert: true, windThreshold: 60, frostAlert: true, frostThreshold: 0, severeAlert: true, hailAlert: true, hailThreshold: 75, nowcastRainAlert: true, pollenAlert: true, pollenThreshold: 2 };
const timeInfo = (nowMs) => getLocalTimeInfo('Europe/Berlin', 22, 6, new Date(nowMs));
const run = (w, { rules = RULES, state = {}, nowMs = noon, outlook = null } = {}) => evaluateAlertRules(
  { location: { name: 'Kempten' }, rules, pollenOutlook: outlook }, w, state, timeInfo(nowMs), nowMs
);
const types = (alerts) => alerts.map((a) => a.type);

test('Ruhezeit über Mitternacht und Zeitfenster des täglichen Berichts', () => {
  assert.deepEqual([21, 22, 3, 6].map((h) => isHourInQuietWindow(h)), [false, true, true, false]);
  assert.deepEqual([[6, 40], [6, 50], [11, 30], [13, 0]].map(([h, m]) => isInMorningBriefingWindow('07:00', h, m)), [false, true, true, false]);
  const info = getLocalTimeInfo('America/New_York', 22, 6, new Date('2026-07-01T03:30:00Z'));
  assert.deepEqual([info.dateString, info.formattedTime, info.isQuietHours], ['2026-06-30', '23:30', true]);
});

test('ruhiges Wetter und fehlende Werte lösen nichts aus', () => {
  assert.deepEqual(run(weather()), []);
  const gaps = Object.fromEntries(['temperature_2m', 'wind_gusts_10m', 'weather_code', 'precipitation'].map((key) => [key, series(time, null)]));
  assert.deepEqual(run(weather(gaps)), []);
  assert.deepEqual(run({}), []);
});

test('der tägliche Bericht kommt einmal am Tag im gewählten Zeitraum', () => {
  const rules = { briefingAlert: true, briefingTime: '07:00' };
  const state = {};
  const morning = at(`${DAY}T07:05`);
  assert.deepEqual(types(run(weather(), { rules, state, nowMs: at(`${DAY}T06:30`) })), []);
  assert.deepEqual(types(run(weather(), { rules, state, nowMs: morning })), ['briefing']);
  assert.deepEqual(types(run(weather(), { rules, state, nowMs: morning + 600000 })), []);
  assert.deepEqual(types(run(weather(), { rules, state, nowMs: morning + 86400000 })), ['briefing'], 'am nächsten Tag wieder');
});

test('Gewitter: Warnung vor dem Beginn, nicht für das vergangene', () => {
  const past = weather({ weather_code: series(time, 1, during([11], 95)) });
  assert.deepEqual(run(past), [], 'das Gewitter von 11 bis 12 Uhr ist vorbei');
  const [ahead] = run(weather({ weather_code: series(time, 1, during([14], 95)) }));
  assert.equal(ahead.type, 'severe');
  assert.match(ahead.title, /^⛈️ Gewitter laut Vorhersage$/);
  assert.match(ahead.body, /^Kempten: gegen 14:00 Uhr\./);
  assert.deepEqual(run(weather({ weather_code: series(time, 1, during([17], 95)) })), [], 'erst in fünf Stunden');
});

test('starkes Gewitter: eigene Regel, auch nachts, keine doppelte Meldung', () => {
  const storm = weather({ weather_code: series(time, 1, during([13], 96)), precipitation: series(time, 0, during([13], 18)), wind_gusts_10m: series(time, 15, during([13], 90)) });
  const [alert, ...rest] = run(storm);
  assert.deepEqual([alert.type, alert.isEmergency, rest.length], ['hail', true, 0], 'keine zweite Meldung wegen der Böen');
  assert.match(alert.title, /Gewitter mit Hagel/);
  assert.match(alert.body, /Regen bis 18 mm\/h, Böen bis 90 km\/h/);
  assert.deepEqual(types(run(storm, { rules: { ...RULES, hailAlert: false } })), ['severe']);
  const night = weather({ weather_code: series(time, 1, during([23], 96)) });
  assert.deepEqual(types(run(night, { nowMs: at(`${DAY}T22:30`) })), ['hail']);
  const mildNight = weather({ weather_code: series(time, 1, during([23], 95)) });
  assert.deepEqual(run(mildNight, { nowMs: at(`${DAY}T22:30`) }), []);
});

test('das Viertelstundenraster nennt den genauen Beginn, die Böen kommen aus derselben Stunde', () => {
  const quarter = Array.from({ length: 12 }, (_, i) => new Date(Date.parse(`${DAY}T12:15:00Z`) + i * 900000).toISOString().slice(0, 16));
  const w = weather({ wind_gusts_10m: series(time, 15, during([13], 80)) }, { minutely_15: { time: quarter, precipitation: quarter.map(() => 0), weather_code: quarter.map((t) => (t.endsWith('13:30') ? 95 : 1)) } });
  const [alert] = run(w);
  assert.match(alert.body, /gegen 13:15 Uhr, Böen bis 80 km\/h/);
  assert.equal(alert.type, 'hail', 'Böen ab 65 km/h machen das Gewitter stark');
});

test('Böen: nur aus den nächsten Stunden, dann Pause bis zu einer deutlichen Steigerung', () => {
  assert.deepEqual(run(weather({ wind_gusts_10m: series(time, 15, during([11], 95)) })), [], 'die Böen von 11 bis 12 Uhr sind vorbei');
  const state = {};
  const gusts = (max) => weather({ wind_gusts_10m: series(time, 15, during([14], max)) });
  const [alert] = run(gusts(70), { state });
  assert.equal(alert.title, '💨 Böen bis 70 km/h');
  assert.deepEqual(run(gusts(75), { state }), []);
  assert.deepEqual(types(run(gusts(90), { state })), ['wind']);
  assert.deepEqual(run(gusts(90), { nowMs: at(`${DAY}T22:30`) }), [], 'nachts still');
});

test('Glatteis wird zwölf Stunden vorher gemeldet, Sprühregen ohne Menge nur als mögliche Glätte', () => {
  const evening = at(`${DAY}T19:10`);
  const winter = (code, mm) => weather({ temperature_2m: series(time, 1), weather_code: series(time, 3, during([28], code)), precipitation: series(time, 0, during([28], mm)) });
  const state = {};
  const [drizzle] = run(winter(56, 0), { nowMs: evening, state });
  assert.match(drizzle.title, /Glätte möglich in Kempten/);
  assert.equal(drizzle.isEmergency, false);
  const [ice] = run(winter(66, 0.6), { nowMs: evening + 3600000, state });
  assert.match(ice.title, /Glatteis möglich in Kempten/, 'die höhere Stufe kommt trotz der ersten Meldung');
  assert.match(ice.body, /ab etwa 04:00 Uhr/);
  assert.deepEqual(run(winter(66, 0.6), { nowMs: evening + 7200000, state }), []);
});

test('Frost: Zeitpunkt, an dem die Schwelle erreicht wird', () => {
  const cooling = weather({ temperature_2m: series(time, (i) => Math.max(-3, 17 - i)) });
  const [alert] = run(cooling, { nowMs: at(`${DAY}T13:00`), rules: { frostAlert: true, frostThreshold: 0 } });
  assert.equal(alert.title, '❄️ Frost ab etwa 17:00 Uhr');
  assert.match(alert.body, /fällt auf -2 °C/);
});

test('Regen: angekündigt wird nur der Beginn innerhalb der nächsten Stunde', () => {
  const quarter = Array.from({ length: 12 }, (_, i) => new Date(Date.parse(`${DAY}T12:15:00Z`) + i * 900000).toISOString().slice(0, 16));
  const rainAt = (from, hourly = {}) => weather(hourly, { minutely_15: { time: quarter, precipitation: quarter.map((_, i) => (i >= from && i < from + 3 ? 0.5 : 0)), weather_code: quarter.map(() => 1) } });
  const [alert] = run(rainAt(3));
  assert.equal(alert.title, '🌧️ Regen beginnt in etwa 25 Minuten und dauert etwa 45 Minuten');
  assert.match(alert.body, /bis 2 mm pro Stunde/);
  assert.deepEqual(run(rainAt(7)), [], 'erst in eineinhalb Stunden');
  assert.deepEqual(run(rainAt(0)), [], 'es regnet schon');
  const winter = (temp) => run(rainAt(3, { temperature_2m: series(time, temp) }), { rules: { nowcastRainAlert: true } })[0].title;
  assert.equal(winter(-3), '🌨️ Schneefall beginnt in etwa 25 Minuten und dauert etwa 45 Minuten');
  assert.match(winter(0.5), /^🌨️ Schneeregen beginnt/);
});

test('Pollen: ab der gewählten Stufe, ein zweites Mal nur bei höherer', () => {
  const outlook = (level) => ({ level, top: { name: 'Birke', icon: '🌿', value: 90 }, others: [], peakStart: 12, peakEnd: 15, calmFrom: null });
  const state = {};
  assert.deepEqual(run(weather(), { outlook: outlook(1), state }), []);
  assert.deepEqual(types(run(weather(), { outlook: outlook(2), state })), ['pollen']);
  assert.deepEqual(run(weather(), { outlook: outlook(2), state }), []);
  assert.deepEqual(types(run(weather(), { outlook: outlook(3), state })), ['pollen']);
});

test('eine Sperrzeit beginnt erst nach der Zustellung', () => {
  const state = {};
  const w = weather({ wind_gusts_10m: series(time, 15, during([14], 90)) });
  const evaluate = () => evaluateAlertRules({ location: { name: 'Kempten' }, rules: RULES }, w, state, timeInfo(noon), noon, { deferStateCommit: true });
  const [alert] = evaluate();
  assert.deepEqual(state, {});
  assert.equal(evaluate().length, 1, 'nicht zugestellt, also noch einmal');
  alert._onSent();
  assert.equal(evaluate().length, 0);
});

test('Gewitterstufen folgen den Kriterien des DWD', () => {
  const level = (values) => describeThunderstorm(values).level;
  assert.deepEqual([level({}), level({ cape: 900 }), level({ cape: 900, rainRate: 1 }), level({ weatherCode: 95 }), level({ weatherCode: 95, gusts: 70 }), level({ weatherCode: 99 })], [0, 0, 1, 2, 3, 3]);
  assert.equal(level({ rainRate: 20 }), 0, 'starker Regen allein ist kein Gewitter');
  const { hourly } = weather({ weather_code: series(time, 1, { ...during([15], 95), ...during([16], 96) }) });
  const found = findThunderstorms(hourly, 12);
  assert.deepEqual([found.start, found.end, found.peak.label], [15, 16, 'Gewitter mit Hagel']);
  assert.equal(findThunderstorms(hourly, 17), null);
});

test('Regenverlauf in Worten', () => {
  const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
  const now = Date.parse('2026-07-01T12:00:00Z');
  const steps = (...rates) => rates.map((rate, i) => ({ ms: now + i * 5 * 60000, rate }));
  const say = (...rates) => describeRainCourse(steps(...rates), now, { clock });
  assert.equal(say(0, 0, 0, 0, 0).text, 'Kein Niederschlag bis 12:20 Uhr');
  assert.equal(say(0, 0, 1, 1, 0, 0).text, 'Regen beginnt in etwa 8 Minuten und dauert etwa 10 Minuten');
  assert.equal(say(1, 1, 0, 1, 0, 0).text, 'Regen hört in etwa 20 Minuten auf', 'eine einzelne Lücke zählt nicht');
  assert.equal(say(1, 1, 1, 1, 1).text, 'Regen bis mindestens 12:20 Uhr');
  assert.equal(say(null, null, null, null), null);
  assert.equal(describeWhen(now + 95 * 60000, now, clock), 'gegen 13:35 Uhr');
  assert.deepEqual(rainStepsFromModel({ utc_offset_seconds: 0, minutely_15: { time: ['2026-07-01T12:15'], precipitation: [0.5] } }, now), [{ ms: now + 7.5 * 60000, rate: 2 }]);
});
