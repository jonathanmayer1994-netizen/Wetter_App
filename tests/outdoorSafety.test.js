import test from 'node:test';
import assert from 'node:assert/strict';
import { assessOutdoorSafety } from '../core/outdoorSafety.js';
import { mergeWarningResults, routeCheckPoints } from '../features/tour/trafficLight.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const H = 3600000;
const official = (warnings = [], status = 'ok', extra = {}) => ({ status, warnings, source: 'DWD', sourceUrl: 'https://www.dwd.de/warnungen', ...extra });
const bulletin = (dangerLevel) => ({ isOfficialBulletin: true, dangerLevel, dangerTitle: `${dangerLevel}`, officialLink: 'https://lawinen.report/' });
const tour = (over = {}) => assessOutdoorSafety({ category: 'skitour', startMs: NOW + H, endMs: NOW + 6 * H, nowMs: NOW, official: official(), avalanche: bulletin(1), hazards: [], ...over });
const warning = (level, event) => ({ level, event, headline: '', agency: 'DWD', url: '', onsetMs: NOW, expiresMs: NOW + 9 * H });

test('Grün nur, wenn jede Quelle geprüft ist', () => {
  assert.equal(tour().color, 'green');
  assert.equal(tour({ official: null }).color, 'grey');
  assert.equal(tour({ official: official([], 'unavailable') }).color, 'grey');
  assert.equal(tour({ official: official([], 'unsupported') }).color, 'grey');
  assert.equal(tour({ avalanche: { isOfficialBulletin: false, dangerLevel: null } }).color, 'grey');
  assert.equal(tour({ modelIncomplete: true }).color, 'grey');
  assert.equal(tour({ hazards: null }).color, 'grey');
  assert.equal(tour({ startMs: NOW + 90 * H, endMs: NOW + 96 * H }).color, 'grey', 'zu weit voraus für Warnungen');
});

test('die schlechteste Quelle entscheidet, fehlende Angaben verdecken keine Gefahr', () => {
  assert.equal(tour({ official: official([warning(3, 'Glatteis')]) }).color, 'red');
  assert.equal(tour({ official: official([warning(2, 'Gewitter')]) }).color, 'red', 'ausgesetzt schon ab Orange');
  assert.equal(tour({ official: official([warning(1, 'Nebel')]) }).color, 'yellow');
  assert.equal(tour({ avalanche: bulletin(2) }).color, 'yellow');
  assert.equal(tour({ avalanche: bulletin(3) }).color, 'yellow');
  assert.equal(tour({ avalanche: bulletin(4) }).color, 'red');
  const mixed = tour({ official: official([], 'unavailable'), hazards: [{ level: 'yellow', title: 'Nebel' }, { level: 'red', title: 'Sturmböen bis 90 km/h' }] });
  assert.deepEqual([mixed.color, mixed.missing.length, mixed.decisive], ['red', 1, 'Sturmböen bis 90 km/h']);
});

test('der Lawinenbericht zählt nur, wo er eine Rolle spielt', () => {
  assert.equal(tour({ category: 'bike', avalanche: null }).color, 'green');
  assert.equal(tour({ category: 'mountain', avalanche: null }).color, 'green');
  assert.equal(tour({ category: 'mountain', avalanche: null, snowOnRoute: true }).color, 'grey');
  assert.equal(tour({ category: 'mountain', avalanche: bulletin(4) }).color, 'red');
});

test('im Hochgebirge Österreichs gibt es kein Grün ohne amtliche Warnung', () => {
  const light = tour({ official: official([], 'ok', { aboveWarningArea: true }) });
  assert.equal(light.color, 'grey');
  assert.match(light.decisive, /Hochgebirge/);
  assert.equal(tour({ official: official([warning(3, 'Sturm')], 'ok', { aboveWarningArea: true }) }).color, 'red', 'eine Warnung zählt trotzdem');
});

test('Warnungen werden an Start, höchstem Punkt und Ziel geprüft', () => {
  const points = Array.from({ length: 21 }, (_, i) => ({ lat: 47 + i * 0.02, lon: 10, ele: i === 12 ? 2400 : 900, distFromStartKm: i * 2.2 }));
  const checked = routeCheckPoints(points);
  assert.ok(checked.length >= 3);
  assert.ok(checked.some((p) => p.ele === 2400));
  assert.ok(checked.some((p) => p.lat === points[0].lat) && checked.some((p) => p.lat === points[20].lat));
});

test('mehrere Warnabfragen: Ein Ausfall bleibt sichtbar, gleiche Warnungen erscheinen einmal', () => {
  const storm = warning(3, 'Sturm');
  const merged = mergeWarningResults([official([storm]), official([{ ...storm }]), official([], 'unavailable')]);
  assert.equal(merged.warnings.length, 1);
  assert.equal(merged.status, 'unavailable');
  assert.equal(mergeWarningResults([official(), official()]).status, 'ok');
});
