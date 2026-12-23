import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  avalancheServiceLink,
  bulletinForSpan,
  bulletinUrlsForRegion,
  candidateRegionsForPoint,
  findBulletinsForRegion,
  findMicroRegionId,
  ratingAt
} from '../core/avalancheRegions.js';
import { parseNveWarnings, parseUsMapLayer } from '../core/avalancheServices.js';
import { MicroEngine } from '../microEngine.js';
import { clearPersistentHttpCache } from '../httpClient.js';

const square = (id, lat0, lat1, lon0, lon1, extra = {}) => ({
  type: 'Feature',
  properties: { id, ...extra },
  geometry: { type: 'MultiPolygon', coordinates: [[[[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]]]] }
});
const hoursFromNow = (h) => new Date(Date.now() + h * 3600000).toISOString();
const bulletin = (regionIDs, mainValue, extra = {}) => ({
  bulletinID: regionIDs.join('+'),
  lang: 'de',
  validTime: { startTime: hoursFromNow(-6), endTime: hoursFromNow(12) },
  regions: regionIDs.map((regionID) => ({ regionID })),
  dangerRatings: mainValue ? [{ mainValue, validTimePeriod: 'all_day' }] : [],
  avalancheProblems: [],
  ...extra
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** routes: [substring, json]; everything else is a 404 */
function mockFetch(routes) {
  clearPersistentHttpCache();
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const hit = routes.find(([part]) => String(url).includes(part));
    return new Response(JSON.stringify(hit ? hit[1] : {}), { status: hit ? 200 : 404 });
  };
  return calls;
}

test('micro-region lookup honours the point and the validity dates of a polygon', () => {
  const geo = { features: [
    square('OLD', 47, 48, 10, 11, { end_date: '2025-10-01' }),
    square('NEW', 47, 48, 10, 11, { start_date: '2025-10-01' }),
    square('EAST', 47, 48, 11, 12)
  ] };
  assert.equal(findMicroRegionId(geo, 47.5, 10.5, '2026-12-23'), 'NEW');
  assert.equal(findMicroRegionId(geo, 47.5, 10.5, '2025-09-30'), 'OLD');
  assert.equal(findMicroRegionId(geo, 47.5, 11.5, '2026-12-23'), 'EAST');
  assert.equal(findMicroRegionId(geo, 46.5, 10.5, '2026-12-23'), null);
  assert.equal(findMicroRegionId(null, 47.5, 10.5, '2026-12-23'), null);
});

test('bulletin lookup needs the exact region id, never a prefix or the first entry', () => {
  const data = { bulletins: [bulletin(['AT-07-04'], 'low'), bulletin(['AT-07-04-01', 'AT-07-05'], 'high')] };
  assert.equal(findBulletinsForRegion(data, 'AT-07-04-01')[0].bulletinID, 'AT-07-04-01+AT-07-05');
  assert.deepEqual(findBulletinsForRegion(data, 'AT-07-0'), []);
  assert.deepEqual(findBulletinsForRegion(data, null), []);
});

test('candidate regions cover the known problem places', () => {
  const ids = (lat, lon) => candidateRegionsForPoint(lat, lon).map((r) => r.id);
  assert.ok(ids(47.27, 11.39).includes('AT-07'), 'Innsbruck');
  assert.ok(ids(47.25, 13.56).includes('AT-05'), 'Obertauern');
  assert.ok(ids(46.56, 13.27).includes('AT-02'), 'Nassfeld');
  assert.ok(ids(46.54, 12.14).includes('IT-34'), 'Cortina');
  assert.deepEqual(ids(52.5, 13.4), [], 'Berlin');
});

test('bulletins come from the publisher and the evening also reads the next day', () => {
  const [region] = candidateRegionsForPoint(47.5, 13.0).filter((r) => r.id === 'AT-05');
  const base = 'https://static.at-05.lawinen-warnung.eu/bulletins';
  assert.deepEqual(bulletinUrlsForRegion(region, Date.parse('2026-12-23T11:00:00Z')), [
    `${base}/latest/AT-05_de_CAAMLv6.json`,
    `${base}/2026-12-23/2026-12-23_AT-05_de_CAAMLv6.json`
  ]);
  const evening = bulletinUrlsForRegion(region, Date.parse('2026-12-23T17:00:00Z'));
  assert.equal(evening[2], `${base}/2026-12-24/2026-12-24_AT-05_de_CAAMLv6.json`);
});

test('a tour day uses the bulletin that covers it, otherwise none', () => {
  const day = (d, h) => Date.parse(`2026-12-${d}T${h}:00:00Z`);
  const upcoming = { dangerLevel: 4, validStartMs: day(23, 16), validEndMs: day(24, 16) };
  const current = { dangerLevel: 2, validStartMs: day(22, 16), validEndMs: day(23, 16), upcoming };
  assert.equal(bulletinForSpan(current, day(23, '06'), day(23, 14)).dangerLevel, 2);
  assert.equal(bulletinForSpan(current, day(24, '06'), day(24, 14)).dangerLevel, 4);
  assert.equal(bulletinForSpan(current, day(26, '06'), day(26, 14)), null);
  assert.equal(bulletinForSpan(null, day(26, '06'), day(26, 14)), null);
});

test('levels by altitude and time of day are taken over exactly as published', () => {
  const b = {
    morningDangerLevel: 3, afternoonDangerLevel: 3,
    ratings: [
      { level: 3, period: 'all_day', lower: 2000, upper: null },
      { level: 1, period: 'earlier', lower: null, upper: 2000 },
      { level: 2, period: 'later', lower: null, upper: 2000 }
    ]
  };
  assert.equal(ratingAt(b, 2500, false), 3);
  assert.equal(ratingAt(b, 1500, false), 1);
  assert.equal(ratingAt(b, 1500, true), 2);
  assert.equal(ratingAt(null, 1500, true), null);
});

test('places without licensed bulletins get the link of the responsible service', () => {
  assert.match(avalancheServiceLink(45.92, 6.87).url, /meteofrance\.com/);
  assert.match(avalancheServiceLink(46.02, 7.75).url, /slf\.ch/, 'Zermatt');
  assert.match(avalancheServiceLink(45.79, 6.97).url, /aineva/, 'Courmayeur');
  assert.match(avalancheServiceLink(69.65, 18.96).url, /varsom\.no/);
  assert.match(avalancheServiceLink(47.25, 13.56).url, /lawinen-warnung\.eu/);
});

test('Norwegian warnings: expired and unrated days never become a level', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const day = (level, from, to) => ({ DangerLevel: String(level), ValidFrom: from, ValidTo: to, AvalancheProblems: [] });
  const parsed = parseNveWarnings([
    day(4, '2026-12-22T00:00:00', '2026-12-22T23:59:59'),
    day(2, '2026-12-23T00:00:00', '2026-12-23T23:59:59'),
    day(3, '2026-12-24T00:00:00', '2026-12-24T23:59:59')
  ], now);
  assert.equal(parsed.dangerLevel, 2);
  assert.equal(parsed.upcoming.dangerLevel, 3);
  assert.equal(parsed.validStartMs, Date.parse('2026-12-22T23:00:00Z'), 'Norwegian local time');
  assert.equal(parseNveWarnings([day(0, '2026-12-23T00:00:00', '2026-12-23T23:59:59')], now), null);
  assert.equal(parseNveWarnings({}, now), null);
});

test('US map layer: only rated, current forecasts of the zone containing the point', () => {
  const now = Date.parse('2026-12-23T18:00:00Z');
  const zone = (props) => {
    const f = square('x', 39, 40, -107, -106);
    return { features: [{ ...f, id: 1, properties: { danger_level: 3, center: 'CAIC', timezone: 'America/Denver', start_date: '2026-12-23T07:00:00', end_date: '2026-12-24T07:00:00', link: 'https://avalanche.state.co.us/', ...props } }] };
  };
  assert.equal(parseUsMapLayer(zone({}), 39.6, -106.4, now).dangerLevel, 3);
  assert.equal(parseUsMapLayer(zone({ danger_level: -1 }), 39.6, -106.4, now), null);
  assert.equal(parseUsMapLayer(zone({ off_season: true }), 39.6, -106.4, now), null);
  assert.equal(parseUsMapLayer(zone({ end_date: '2026-12-23T07:00:00' }), 39.6, -106.4, now), null);
  assert.equal(parseUsMapLayer(zone({}), 42, -106.4, now), null);
});

test('Innsbruck gets the Tyrolean region, not the overlapping Bavarian bulletin', async () => {
  mockFetch([
    ['DE-BY_micro-regions', { features: [square('DE-BY-30', 47.4, 47.8, 11.0, 11.8)] }],
    ['AT-07_micro-regions', { features: [square('AT-07-04', 47.0, 47.4, 11.0, 11.8), square('AT-07-01', 47.0, 47.4, 10.1, 11.0)] }],
    ['DE-BY_de_CAAML', { bulletins: [bulletin(['DE-BY-30'], 'low')] }],
    ['EUREGIO_de', { bulletins: [bulletin(['AT-07-01'], 'low'), bulletin(['AT-07-04'], 'considerable')] }]
  ]);
  const res = await MicroEngine.fetchOfficialAvalancheBulletin(47.27, 11.39);
  assert.equal(res.dangerLevel, 3);
  assert.equal(res.microRegionId, 'AT-07-04');
  assert.match(res.agency, /Tirol/);
});

test('no official bulletin when the region is missing, unrated or outside all polygons', async () => {
  const polygons = ['AT-05_micro-regions', { features: [square('AT-05-10', 47.0, 47.4, 13.3, 13.8)] }];
  mockFetch([polygons, ['AT-05_de_CAAML', { bulletins: [bulletin(['AT-05-01'], 'high')] }]]);
  assert.equal(await MicroEngine.fetchOfficialAvalancheBulletin(47.25, 13.56), null, 'other region only');

  mockFetch([polygons, ['AT-05_de_CAAML', { bulletins: [bulletin(['AT-05-10'], 'no_rating')] }]]);
  assert.equal(await MicroEngine.fetchOfficialAvalancheBulletin(47.25, 13.56), null, 'unrated must not become level 1');

  mockFetch([polygons, ['AT-05_de_CAAML', { bulletins: [bulletin(['AT-05-10'], 'high', { validTime: { startTime: hoursFromNow(-40), endTime: hoursFromNow(-16) } })] }]]);
  assert.equal(await MicroEngine.fetchOfficialAvalancheBulletin(47.25, 13.56), null, 'expired');

  const calls = mockFetch([]);
  assert.equal(await MicroEngine.fetchOfficialAvalancheBulletin(52.5, 13.4), null, 'Berlin');
  assert.equal(calls.length, 0, 'no requests outside the Alps');
});

test('official bulletin does not invent aspects or an elevation limit', async () => {
  mockFetch([
    ['AT-05_micro-regions', { features: [square('AT-05-10', 47.0, 47.4, 13.3, 13.8)] }],
    ['AT-05_de_CAAML', { bulletins: [bulletin(['AT-05-10'], 'moderate')] }]
  ]);
  const res = await MicroEngine.fetchOfficialAvalancheBulletin(47.25, 13.56);
  assert.equal(res.dangerLevel, 2);
  assert.deepEqual(res.criticalAspects, []);
  assert.equal(res.criticalElevation, null);
});
