import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWarningSteps, describeWarningOnDay, findWarningsOfDay, pickShortWarningText } from '../core/warningDays.js';

const ZONE = 'Europe/Berlin';
/** Winterzeit in Berlin */
const at = (time) => Date.parse(`${time}:00+01:00`);
const NOW = at('2026-11-24T13:20');
const warn = (event, level, from, to, extra = {}) => /** @type {any} */ ({ event, level, onsetMs: from && at(from), expiresMs: to && at(to), headline: '', description: '', instruction: '', lang: 'de', ...extra });
const STORM = warn('Schwere Sturmböen', 2, '2026-11-26T15:00', '2026-11-27T06:00');
const WIND = warn('Windböen', 1, '2026-11-26T09:00', '2026-11-26T15:00');
const SNOW = warn('Leichter Schneefall', 1, '2026-11-27T05:00', '2026-11-27T13:00');
const daysOf = (warning) => Array.from({ length: 10 }, (_, i) => `2026-11-${24 + i}`).filter((day) => findWarningsOfDay([warning], day, { timeZone: ZONE, nowMs: NOW }).length);
const span = (warning, day) => describeWarningOnDay(warning, day, ZONE);

test('eine Warnung steht an jedem Tag, den sie berührt', () => {
  assert.deepEqual(daysOf(STORM), ['2026-11-26', '2026-11-27']);
  assert.deepEqual(daysOf(WIND), ['2026-11-26']);
  // Bis 0 Uhr gehört noch zum Tag davor, eine Minute später nicht mehr
  assert.deepEqual(daysOf(warn('Frost', 1, '2026-11-25T18:00', '2026-11-26T00:00')), ['2026-11-25']);
  assert.deepEqual(daysOf(warn('Frost', 1, '2026-11-25T18:00', '2026-11-26T00:01')), ['2026-11-25', '2026-11-26']);
});

test('abgelaufene Warnungen verschwinden, die Reihenfolge bleibt', () => {
  assert.deepEqual(daysOf(warn('Nebel', 1, '2026-11-24T06:00', '2026-11-24T13:20')), []);
  assert.deepEqual(daysOf(warn('Nebel', 1, '2026-11-24T06:00', '2026-11-24T13:21')), ['2026-11-24']);
  assert.deepEqual(findWarningsOfDay([STORM, WIND], '2026-11-26', { timeZone: ZONE, nowMs: NOW }), [STORM, WIND]);
  assert.deepEqual(findWarningsOfDay(undefined, '2026-11-26', { timeZone: ZONE, nowMs: NOW }), []);
});

test('fehlende Zeiten werden nicht geschätzt', () => {
  const [openEnd, running, noStart, nothing] = [warn('A', 1, '2026-11-26T15:00', null), warn('B', 1, '2026-11-23T15:00', null), warn('C', 1, null, '2026-11-25T06:00'), warn('D', 1, null, null)];
  assert.deepEqual([openEnd, running, noStart, nothing].map(daysOf), [['2026-11-26'], ['2026-11-24'], ['2026-11-24', '2026-11-25'], ['2026-11-24']]);
  assert.equal(span(openEnd, '2026-11-26'), 'ab 15 Uhr');
  assert.equal(span(running, '2026-11-24'), 'Ende nicht angegeben');
  assert.equal(span(noStart, '2026-11-24'), 'Beginn nicht angegeben');
  assert.deepEqual(buildWarningSteps([nothing], '2026-11-24', ZONE), [{ time: '–', warning: nothing, until: 'Ende nicht angegeben', ended: [], level: 1, nextLevel: 1 }]);
});

test('der Zeitraum gilt für den jeweiligen Tag, in der Zeit am Ort', () => {
  assert.equal(span(STORM, '2026-11-26'), 'ab 15 Uhr');
  assert.equal(span(STORM, '2026-11-27'), 'bis 6 Uhr');
  assert.equal(span(WIND, '2026-11-26'), '9 bis 15 Uhr');
  assert.equal(span(warn('Frost', 1, '2026-11-25T17:30', '2026-11-27T00:00'), '2026-11-25'), 'ab 17:30 Uhr');
  assert.equal(span(warn('Frost', 1, '2026-11-25T17:30', '2026-11-27T00:00'), '2026-11-26'), 'ganztägig');
  assert.equal(describeWarningOnDay(WIND, '2026-11-26', 'America/New_York'), '3 bis 9 Uhr');
});

test('der Ablauf nennt Beginn und Ende und die höchste Stufe dazwischen', () => {
  const short = (steps) => steps.map((s) => [s.time, s.warning?.event ?? `Ende ${s.ended.join('+')}`, s.until, s.nextLevel]);
  // Um 15 Uhr löst Orange Gelb ab: kein eigener Schritt für das Ende der Windböen
  assert.deepEqual(short(buildWarningSteps([STORM, WIND], '2026-11-26', ZONE)), [
    ['09:00', 'Windböen', 'bis 15:00 Uhr', 1], ['15:00', 'Schwere Sturmböen', 'bis Fr, 06:00 Uhr', 2], ['Fr, 06:00', 'Ende Schwere Sturmböen', '', 0]]);
  assert.deepEqual(short(buildWarningSteps([STORM, SNOW], '2026-11-27', ZONE)), [
    ['Do, 15:00', 'Schwere Sturmböen', 'bis 06:00 Uhr', 2], ['05:00', 'Leichter Schneefall', 'bis 13:00 Uhr', 2],
    ['06:00', 'Ende Schwere Sturmböen', '', 1], ['13:00', 'Ende Leichter Schneefall', '', 0]]);
});

test('ab einer Woche Abstand steht das Datum statt des Wochentags', () => {
  const untilOf = (to) => buildWarningSteps([warn('Hochwasser', 1, '2026-11-26T09:00', to)], '2026-11-26', ZONE)[0].until;
  assert.equal(untilOf('2026-12-02T06:00'), 'bis Mi, 06:00 Uhr');
  assert.equal(untilOf('2026-12-03T06:00'), 'bis 3.12., 06:00 Uhr');
});

test('lange Meldungen werden um ganze Teile kürzer, nie mitten im Satz', () => {
  const text = (length) => 'x'.repeat(length);
  assert.equal(pickShortWarningText({ headline: 'H', description: 'Es treten\nBöen auf.', instruction: 'Achten Sie auf Äste.' }), 'Es treten Böen auf. Achten Sie auf Äste.');
  assert.equal(pickShortWarningText({ headline: 'H', description: text(320), instruction: 'Hinweis' }), text(320));
  assert.equal(pickShortWarningText({ headline: 'H', description: text(321), instruction: 'Hinweis' }), 'H');
  assert.equal(pickShortWarningText({ headline: '', description: '', instruction: '' }), '');
});
