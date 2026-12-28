import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { avalancheServiceLink, bulletinForSpan, bulletinUrlsForRegion, candidateRegionsForPoint, findBulletinsForRegion, isRegionActive, ratingAt } from '../core/avalancheRegions.js';
import { parseNveWarnings } from '../core/avalancheServices.js';
import { buildAvalancheReport, buildSnowReport, describeValidity, fetchAvalancheBulletin, officialDays, parseCaamlBulletin } from '../engines/avalanche.js';
import { getEawsScaleMeta } from '../engines/avalancheMeta.js';
import { clearHttpCache } from '../httpClient.js';
import { installStorage, mockFetch } from './helpers/browser.js';
import { at, forecast, hoursOf, series } from './helpers/weather.js';

installStorage();
beforeEach(clearHttpCache);
let net = null;
afterEach(() => { net?.restore(); net = null; });

const NOW = Date.parse('2026-12-23T10:00:00Z');
const hour = (h) => new Date(NOW + h * 3600000).toISOString();
const square = (id, lat0, lat1, lon0, lon1, extra = {}) => ({
  type: 'Feature', properties: { id, ...extra },
  geometry: { type: 'MultiPolygon', coordinates: [[[[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]]]] }
});
const bulletin = (regionIDs, mainValue, extra = {}) => ({
  bulletinID: regionIDs.join('+'), lang: 'de', validTime: { startTime: hour(-6), endTime: hour(12) }, regions: regionIDs.map((regionID) => ({ regionID })),
  dangerRatings: mainValue ? [{ mainValue, validTimePeriod: 'all_day' }] : [], avalancheProblems: [], ...extra
});
const load = (lat, lon) => fetchAvalancheBulletin(lat, lon, { nowMs: NOW });

test('der Bericht gehört zur genauen Warnregion, nie zu einem Anfang der Kennung', () => {
  const data = { bulletins: [bulletin(['AT-07-04'], 'low'), bulletin(['AT-07-04-01', 'AT-07-05'], 'high')] };
  assert.equal(findBulletinsForRegion(data, 'AT-07-04-01')[0].bulletinID, 'AT-07-04-01+AT-07-05');
  assert.deepEqual(findBulletinsForRegion(data, 'AT-07-0'), []);
  assert.deepEqual(findBulletinsForRegion(data, null), []);
  assert.equal(isRegionActive({ end_date: '2025-10-01' }, '2025-10-01'), false, 'abgelöste Region');
  assert.equal(isRegionActive({ start_date: '2025-10-01' }, '2026-12-23'), true);
});

test('bekannte Orte finden ihre Region', () => {
  const ids = (lat, lon) => candidateRegionsForPoint(lat, lon).map((r) => r.id);
  assert.ok(ids(47.27, 11.39).includes('AT-07'), 'Innsbruck');
  assert.ok(ids(47.25, 13.56).includes('AT-05'), 'Obertauern');
  assert.ok(ids(46.56, 13.27).includes('AT-02'), 'Nassfeld');
  assert.deepEqual(ids(52.5, 13.4), [], 'Berlin');
});

test('ab dem späten Nachmittag gilt auch die Datei des nächsten Tages', () => {
  const region = candidateRegionsForPoint(47.5, 13.0).find((r) => r.id === 'AT-05');
  const base = 'https://static.at-05.lawinen-warnung.eu/bulletins';
  assert.deepEqual(bulletinUrlsForRegion(region, Date.parse('2026-12-23T11:00:00Z')), [`${base}/latest/AT-05_de_CAAMLv6.json`, `${base}/2026-12-23/2026-12-23_AT-05_de_CAAMLv6.json`]);
  assert.equal(bulletinUrlsForRegion(region, Date.parse('2026-12-23T17:00:00Z'))[2], `${base}/2026-12-24/2026-12-24_AT-05_de_CAAMLv6.json`);
});

test('ein Tourtag nutzt den Bericht, der ihn abdeckt, sonst keinen', () => {
  const day = (d, h) => Date.parse(`2026-12-${d}T${h}:00:00Z`);
  const upcoming = { dangerLevel: 4, validStartMs: day(23, 16), validEndMs: day(24, 16) };
  const current = { dangerLevel: 2, validStartMs: day(22, 16), validEndMs: day(23, 16), upcoming };
  assert.equal(bulletinForSpan(current, day(23, '06'), day(23, 14)).dangerLevel, 2);
  assert.equal(bulletinForSpan(current, day(24, '06'), day(24, 14)).dangerLevel, 4);
  assert.equal(bulletinForSpan(current, day(26, '06'), day(26, 14)), null);
  assert.deepEqual(officialDays(current, ['2026-12-23', '2026-12-24', '2026-12-26'], 3600).map((d) => [d.dateKey, d.level]), [['2026-12-23', 2], ['2026-12-24', 4]]);
});

test('Stufen nach Höhe und Tageszeit genau wie veröffentlicht', () => {
  const b = {
    ratings: [{ level: 3, period: 'all_day', lower: 2000, upper: null }, { level: 1, period: 'earlier', lower: null, upper: 2000 }, { level: 2, period: 'later', lower: null, upper: 2000 }]
  };
  assert.deepEqual([ratingAt(b, 2500, false), ratingAt(b, 1500, false), ratingAt(b, 1500, true), ratingAt(null, 1500, true)], [3, 1, 2, null]);
  assert.equal(ratingAt(b, NaN, true), 3, 'ohne bekannte Höhe die höchste');
  assert.equal(ratingAt({ ratings: b.ratings.slice(0, 1) }, 1500, false), null, 'nicht bewertete Höhe bekommt keine Stufe');
});

test('Lawinenprobleme, Höhengrenzen und Texte des Berichts', () => {
  const report = parseCaamlBulletin(bulletin(['AT-07-04'], null, {
    dangerRatings: [{ mainValue: 'considerable', elevation: { lowerBound: '2200' } }, { mainValue: 'moderate', elevation: { upperBound: '2200' } }],
    avalancheProblems: [
      { problemType: 'wind_slab', aspects: ['NW', 'N', 'E'], elevation: { lowerBound: 'treeline' }, avalancheSize: 2, frequency: 'some', snowpackStability: 'poor', comment: '<p>Frischer Triebschnee&nbsp;ist st&ouml;ranf&auml;llig &amp; dick.</p>' },
      { problemType: 'favourable_situation', aspects: ['S'] }
    ],
    tendency: [{ tendencyType: 'increasing' }]
  }), { agency: 'Dienst', link: 'https://example.org', nowMs: NOW });
  assert.deepEqual([report.dangerLevel, report.criticalElevation, report.criticalText, report.tendency], [3, 2200, 'über 2.200 m', 'zunehmend']);
  const [slab] = report.problems;
  assert.deepEqual([slab.name, slab.aspects, slab.elevationText, slab.elevationLower, slab.size], ['Triebschnee', ['N', 'O', 'NW'], 'über der Waldgrenze', null, 'Lawinengröße 2 (mittel)']);
  assert.deepEqual(report.criticalAspects, ['N', 'O', 'NW'], 'günstige Lagen sind keine Gefahrenstellen');
  assert.match(slab.text, /^Frischer Triebschnee ist .* & dick\.$/);
});

test('Innsbruck bekommt den Tiroler Bericht, nicht den überlappenden bayerischen', async () => {
  net = mockFetch([
    ['DE-BY_micro-regions', { features: [square('DE-BY-30', 47.4, 47.8, 11.0, 11.8)] }],
    ['AT-07_micro-regions', { features: [square('AT-07-04', 47.0, 47.4, 11.0, 11.8), square('AT-07-01', 47.0, 47.4, 10.1, 11.0)] }],
    ['DE-BY_de_CAAML', { bulletins: [bulletin(['DE-BY-30'], 'low')] }],
    ['EUREGIO_de', { bulletins: [bulletin(['AT-07-01'], 'low'), bulletin(['AT-07-04'], 'considerable')] }]
  ]);
  const res = await load(47.27, 11.39);
  assert.deepEqual([res.dangerLevel, res.microRegionId], [3, 'AT-07-04']);
  assert.match(res.agency, /Tirol/);
  assert.deepEqual([res.criticalAspects, res.criticalElevation], [[], null], 'nichts ergänzt, was der Bericht nicht nennt');
});

test('ohne Stufe, abgelaufen oder andere Region: nur der zuständige Dienst, nie Stufe 1', async () => {
  const polygons = ['AT-05_micro-regions', { features: [square('AT-05-10', 47.0, 47.4, 13.3, 13.8)] }];
  for (const [name, entry] of [
    ['nur andere Region', bulletin(['AT-05-01'], 'high')], ['ohne Bewertung', bulletin(['AT-05-10'], 'no_rating')],
    ['abgelaufen', bulletin(['AT-05-10'], 'high', { validTime: { startTime: hour(-40), endTime: hour(-16) } })]
  ]) {
    await clearHttpCache();
    net = mockFetch([polygons, ['AT-05_de_CAAML', { bulletins: [entry] }]]);
    const res = await load(47.25, 13.56);
    net.restore();
    assert.deepEqual(Object.keys(res), ['service'], name);
    const report = buildAvalancheReport({ lat: 47.25, lon: 13.56, bulletin: res, startMs: NOW });
    assert.deepEqual([report.isOfficialBulletin, report.dangerLevel, report.dangerTitle, report.problems], [false, null, 'Kein amtlicher Bericht', []], name);
    assert.match(describeValidity(report), /schätzt keine Gefahrenstufe/);
  }
});

test('außerhalb der Berge wird kein Dienst gefragt', async () => {
  net = mockFetch([]);
  assert.equal(await load(52.5, 13.4), null);
  assert.equal(net.calls.length, 0);
});

test('Schweiz: das SLF antwortet für den genauen Punkt', async () => {
  const report = { ...bulletin([], 'high'), customData: {} };
  net = mockFetch([['aws.slf.ch', { features: [{ ...square('x', 45.9, 46.1, 7.6, 7.9), properties: report }] }]]);
  assert.deepEqual([(await load(46.0, 7.75)).dangerLevel, (await load(46.0, 7.75)).service.name], [4, 'SLF']);
});

test('Orte ohne Bericht in der App bekommen den Link des zuständigen Dienstes', () => {
  const url = (lat, lon) => avalancheServiceLink(lat, lon).url;
  assert.match(url(45.92, 6.87), /meteofrance\.com/, 'Chamonix');
  assert.match(url(46.02, 7.75), /slf\.ch/, 'Zermatt');
  assert.match(url(45.79, 6.97), /aineva/, 'Courmayeur');
  assert.match(url(69.65, 18.96), /varsom\.no/, 'Tromsø');
  assert.match(url(47.25, 13.56), /lawinen-warnung\.eu/, 'Obertauern');
  assert.match(url(39.6, -106.4), /^https:\/\/avalanche\.org\//, 'Vail');
});

test('Norwegen: abgelaufene und unbewertete Tage werden keine Stufe', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const day = (level, from, to) => ({ DangerLevel: String(level), ValidFrom: from, ValidTo: to, AvalancheProblems: [] });
  const parsed = parseNveWarnings([
    day(4, '2026-12-22T00:00:00', '2026-12-22T23:59:59'), day(2, '2026-12-23T00:00:00', '2026-12-23T23:59:59'), day(3, '2026-12-24T00:00:00', '2026-12-24T23:59:59')
  ], now);
  assert.deepEqual([parsed.dangerLevel, parsed.upcoming.dangerLevel, parsed.validStartMs], [2, 3, Date.parse('2026-12-22T23:00:00Z')]);
  assert.equal(parseNveWarnings([day(0, '2026-12-23T00:00:00', '2026-12-23T23:59:59')], now), null);
  assert.equal(parseNveWarnings({}, now), null);
});

test('die Gefahrenskala kennt nur die Stufen 1 bis 5', () => {
  for (const level of [0, 6, null, undefined]) assert.equal(getEawsScaleMeta(level).level, null);
  assert.deepEqual([getEawsScaleMeta(3).label, getEawsScaleMeta(5).level], ['Erheblich', 5]);
});

test('Schnee: gefallen und vorhergesagt bleiben getrennt, Messung ist Messung', () => {
  const time = hoursOf('2026-12-23', 2, 1);
  const past = hoursOf('2026-12-22', 2).slice(13, 37);
  const f = forecast({ day: '2026-12-23', days: 2, offset: 3600, hourly: { snowfall: series(time, (i) => (i > 12 && i <= 24 ? 1 : 0)) }, daily: { snowfall_sum: [12, 0] } });
  f._past = { time: past, snowfall: series(past, 0) };
  const report = buildSnowReport({ forecast: f, nowMs: at('2026-12-23T12:10', 3600) });
  assert.deepEqual([report.past24hCm, report.next24hCm, report.top, report.stations], [0, 12, null, []]);
  assert.deepEqual(report.days.map((d) => [d.dateKey, d.snowCm, d.official]), [['2026-12-23', 12, null], ['2026-12-24', 0, null]]);
});
