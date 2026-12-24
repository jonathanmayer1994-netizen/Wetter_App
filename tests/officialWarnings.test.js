import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAboveWarningArea,
  loadOfficialWarnings, parseBrightSkyAlerts, parseCanadaAlerts, parseGeoSphereWarnings,
  parseMeteoAlarmFeed, parseMetNorwayAlerts, parseNwsAlerts, warningsForSpan
} from '../core/officialWarnings.js';
import { locateWarningArea } from '../core/geo/areaLookup.js';
import { assessOutdoorSafety } from '../core/outdoorSafety.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const H = 3600000;
const iso = (h) => new Date(NOW + h * H).toISOString();
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

/** routes: [part of url, json or error]; everything else fails like a missing connection */
function io(routes, extra = {}) {
  const calls = [];
  return {
    calls,
    nowMs: NOW,
    fetchJson: async (url) => {
      calls.push(url);
      const hit = routes.find(([part]) => url.includes(part));
      if (!hit) throw new Error('offline');
      if (hit[1] instanceof Error) throw hit[1];
      return hit[1];
    },
    ...extra
  };
}

const dwd = (alerts) => ({ location: { name: 'Gemeinde' }, alerts });
const dwdAlert = (severity, from, to, event = 'STURMBÖEN') => ({ severity, onset: iso(from), expires: iso(to), effective: iso(-1), event_de: event, headline_de: `Amtliche WARNUNG vor ${event}`, description_de: 'Text', instruction_de: 'Hinweis' });

const entry = ({ area, event = 'Yellow Wind Warning', severity = 'Moderate', polygon = '', type = 'Alert' }) => `<entry>
  ${polygon ? `<cap:polygon>${polygon}</cap:polygon>` : '<cap:geocode><valueName>EMMA_ID</valueName><value>X</value></cap:geocode>'}
  <cap:areaDesc>${area}</cap:areaDesc><cap:event>${event}</cap:event><cap:sent>${iso(-1)}</cap:sent>
  <cap:expires>${iso(9)}</cap:expires><cap:onset>${iso(1)}</cap:onset><cap:severity>${severity}</cap:severity>
  <cap:message_type>${type}</cap:message_type><cap:status>Actual</cap:status><title>${event} issued for ${area}</title></entry>`;
const feed = (...entries) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.join('')}</feed>`;

test('DWD: levels, order and expired warnings', async () => {
  const res = await loadOfficialWarnings(47.42, 10.34, io([['brightsky', dwd([dwdAlert('minor', -3, 2, 'FROST'), dwdAlert('extreme', 1, 5, 'ORKAN'), dwdAlert('severe', -9, -1)])]]));
  assert.equal(res.status, 'ok');
  assert.deepEqual(res.warnings.map((w) => [w.event, w.level]), [['ORKAN', 4], ['FROST', 1]]);
});

test('"no warning" and "could not be checked" are different answers', async () => {
  assert.equal((await loadOfficialWarnings(50.1, 8.7, io([['brightsky', dwd([])]]))).status, 'ok');
  assert.equal((await loadOfficialWarnings(50.1, 8.7, io([]))).status, 'unavailable');
  assert.equal((await loadOfficialWarnings(50.1, 8.7, io([['brightsky', { alerts: 'kaputt' }]]))).status, 'unavailable');
});

test('Innsbruck: DWD does not cover the point, GeoSphere answers', async () => {
  const at = { properties: { warnings: [{ properties: { text: 'Gelbe Regenwarnung', meteotext: 'Regen', create: '2026-12-23 13:14:00+00', rawinfo: { wtype: 2, wlevel: 2, start: String((NOW + H) / 1000), end: String((NOW + 9 * H) / 1000) } } }] } };
  const res = await loadOfficialWarnings(47.27, 11.39, io([['brightsky', httpError(404)], ['zamg', at]]));
  assert.equal(res.source, 'GeoSphere Austria');
  assert.deepEqual([res.warnings[0].event, res.warnings[0].level, res.warnings[0].onsetMs], ['Regen', 2, NOW + H]);
  assert.equal(res.warnings[0].sentMs, Date.parse('2026-12-23T13:14:00Z'));
});

test('a failed first service is reported even if the second does not cover the point', async () => {
  const res = await loadOfficialWarnings(47.7, 10.3, io([['zamg', httpError(404)]]));
  assert.deepEqual([res.status, res.source], ['unavailable', 'Deutscher Wetterdienst']);
});

test('places are assigned to the right country and area', () => {
  const at = locateWarningArea;
  assert.equal((at(46.02, 7.75)).country, 'CH');
  assert.equal((at(47.14, 9.52)).country, 'CH', 'Vaduz');
  assert.deepEqual((at(45.92, 6.87)).nearNames.includes('hautesavoie'), true, 'Chamonix');
  assert.deepEqual((at(46.5, 11.35)).nearNames, ['trentinoaltoadige'], 'Bozen');
  assert.equal((at(46.37, 14.11)).country, 'SI', 'Bled');
  assert.equal((at(69.65, 18.96)).country, 'NO', 'Tromsø');
  assert.equal((at(63.4, 13.08)).country, null, 'Åre in Sweden');
  assert.equal((at(41.39, 2.17)).country, null, 'Barcelona');
});

test('MeteoAlarm needs the app; the browser gets a link instead of "no warning"', async () => {
  const web = await loadOfficialWarnings(46.02, 7.75, io([]));
  assert.deepEqual([web.status, web.sourceUrl], ['unsupported', 'https://www.meteoalarm.org/']);
  const box = '45.9,7.6 45.9,7.9 46.1,7.9 46.1,7.6 45.9,7.6';
  const far = '46.9,9.6 46.9,9.9 47.1,9.9 47.1,9.6 46.9,9.6';
  const app = await loadOfficialWarnings(46.02, 7.75, io([], { fetchFeed: async (c) => (c === 'switzerland' ? feed(entry({ area: 'Oberes Mattertal', severity: 'Severe', polygon: box }), entry({ area: 'Davos', polygon: far })) : '') }));
  assert.equal(app.status, 'ok');
  assert.deepEqual(app.warnings.map((w) => [w.event, w.level]), [['Wind', 2]]);
  assert.match(app.notice, /www\.meteoalarm\.org/);
  const broken = await loadOfficialWarnings(46.02, 7.75, io([], { fetchFeed: async () => '<html>Fehler</html>' }));
  assert.equal(broken.status, 'unavailable');
});

test('MeteoAlarm by region name; unknown names make the answer incomplete', () => {
  const place = { lat: 45.9, lon: 6.8, nearNames: ['hautesavoie'], knownNames: new Set(['hautesavoie', 'hautesalpes']), agency: 'Météo-France' };
  const known = parseMeteoAlarmFeed(feed(entry({ area: 'Haute-Savoie', event: 'Moderate avalanches warning' }), entry({ area: 'Hautes Alpes' })), place);
  assert.deepEqual([known.complete, known.warnings.map((w) => w.event)], [true, ['Lawinen']]);
  assert.equal(parseMeteoAlarmFeed(feed(entry({ area: 'Neue Region' })), place).complete, false);
  assert.deepEqual(parseMeteoAlarmFeed(feed(entry({ area: 'Haute-Savoie', type: 'Cancel' })), place).warnings, []);
  assert.equal(parseMeteoAlarmFeed('<feed><entry>', place), null, 'cut off download');
});

test('USA, Canada and Norway', async () => {
  const nws = parseNwsAlerts({ features: [{ properties: { status: 'Actual', messageType: 'Alert', severity: 'Severe', event: 'Winter Storm Warning', onset: iso(1), expires: iso(2), ends: iso(20) } }, { properties: { status: 'Test', event: 'Test' } }] });
  assert.deepEqual([nws.length, nws[0].level, nws[0].expiresMs], [1, 3, NOW + 20 * H]);
  const ring = [[-116, 51], [-115, 51], [-115, 52], [-116, 52], [-116, 51]];
  const ca = (status) => ({ features: [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { alert_type: 'warning', alert_name_en: 'snowfall warning', status_en: status, risk_colour_en: 'orange' } }] });
  assert.equal(parseCanadaAlerts(ca('active'), 51.2, -115.5)[0].level, 2);
  assert.equal(parseCanadaAlerts(ca('ended'), 51.2, -115.5).length, 0);
  assert.equal(parseCanadaAlerts(ca('active'), 53, -115.5).length, 0);
  const no = parseMetNorwayAlerts({ features: [{ when: { interval: [iso(0), iso(5)] }, properties: { geographicDomain: 'land', awareness_level: '3; orange; Severe', eventAwarenessName: 'Snow' } }, { properties: { geographicDomain: 'marine' } }] });
  assert.deepEqual(no.map((w) => w.level), [2]);
  const banff = await loadOfficialWarnings(51.2, -115.5, io([['weather.gov', httpError(400)], ['weather.gc.ca', ca('active')]]));
  assert.deepEqual([banff.status, banff.warnings.length], ['ok', 1]);
  assert.equal((await loadOfficialWarnings(-33.9, 151.2, io([]))).status, 'unsupported');
  assert.equal(parseBrightSkyAlerts({ alerts: [], location: null }), null);
  assert.equal(parseGeoSphereWarnings({}), null);
});

test('warnings are matched to the tour time', () => {
  const list = [{ onsetMs: NOW, expiresMs: NOW + H }, { onsetMs: NOW + 5 * H, expiresMs: null }];
  assert.equal(warningsForSpan(list, NOW + 2 * H, NOW + 4 * H).length, 0);
  assert.equal(warningsForSpan(list, NOW + 2 * H, NOW + 6 * H).length, 1);
});

const official = (warnings = [], status = 'ok') => ({ status, warnings, source: 'DWD', sourceUrl: 'https://www.dwd.de/warnungen' });
const bulletin = (dangerLevel) => ({ isOfficialBulletin: true, dangerLevel, dangerTitle: `${dangerLevel}`, officialLink: 'https://lawinen.report/' });
const tour = (over = {}) => assessOutdoorSafety({ category: 'skitour', startMs: NOW + H, endMs: NOW + 6 * H, nowMs: NOW, official: official(), avalanche: bulletin(2), hazards: { level: 'green', alerts: [] }, ...over });
const warning = (level, event) => ({ level, event, headline: '', agency: 'DWD', url: '', onsetMs: NOW, expiresMs: NOW + 9 * H });

test('traffic light: green needs every source', () => {
  assert.equal(tour().color, 'green');
  assert.equal(tour({ official: null }).color, 'grey');
  assert.equal(tour({ official: official([], 'unavailable') }).color, 'grey');
  assert.equal(tour({ official: official([], 'unsupported') }).color, 'grey');
  assert.equal(tour({ avalanche: { isOfficialBulletin: false, dangerLevel: null } }).color, 'grey');
  assert.equal(tour({ modelIncomplete: true }).color, 'grey');
  assert.equal(tour({ hazards: null }).color, 'grey');
  assert.equal(tour({ startMs: NOW + 90 * H, endMs: NOW + 96 * H }).color, 'grey', 'too far ahead for warnings');
});

test('traffic light: the worst source decides, missing data never hides a danger', () => {
  assert.equal(tour({ official: official([warning(3, 'Glatteis')]) }).color, 'red');
  assert.equal(tour({ official: official([warning(2, 'Gewitter')]) }).color, 'red');
  assert.equal(tour({ official: official([warning(1, 'Nebel')]) }).color, 'yellow');
  assert.equal(tour({ avalanche: bulletin(3) }).color, 'yellow');
  assert.equal(tour({ avalanche: bulletin(3), steepOverLimit: true }).color, 'red');
  assert.equal(tour({ avalanche: bulletin(4) }).color, 'red');
  const mixed = tour({ official: official([], 'unavailable'), hazards: { level: 'red', alerts: [{ type: 'Sturm', severity: 'red', title: 'Böen 90 km/h' }] } });
  assert.deepEqual([mixed.color, mixed.missing.length], ['red', 1]);
});

test('traffic light: avalanche report only counts where it matters', () => {
  assert.equal(tour({ category: 'bike', avalanche: null }).color, 'green');
  assert.equal(tour({ category: 'mountain', avalanche: null }).color, 'green');
  assert.equal(tour({ category: 'mountain', avalanche: null, snowOnRoute: true }).color, 'grey');
  assert.equal(tour({ category: 'mountain', avalanche: bulletin(4) }).color, 'red');
});

test('GeoSphere warns for settled areas only: no green light in the high mountains', () => {
  const geosphere = { status: 'ok', source: 'GeoSphere Austria', warnings: [] };
  assert.equal(isAboveWarningArea(geosphere, 600), false);
  assert.equal(isAboveWarningArea(geosphere, 3798), true);
  assert.equal(isAboveWarningArea(geosphere, undefined), true, 'unknown altitude');
  assert.equal(isAboveWarningArea({ ...geosphere, source: 'DWD' }, 2962), false);

  const high = { ...official(), aboveWarningArea: true };
  const light = tour({ official: high });
  assert.equal(light.color, 'grey');
  assert.match(light.decisive, /Hochgebirge/);
  const warned = tour({ official: { ...official([{ level: 3, event: 'Sturm', headline: '', agency: 'GeoSphere Austria', onsetMs: NOW, expiresMs: NOW + 9 * H }]), aboveWarningArea: true } });
  assert.equal(warned.color, 'red', 'a warning still counts');
});
