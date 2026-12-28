import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAboveWarningArea, loadOfficialWarnings, parseBrightSkyAlerts, parseCanadaAlerts, parseGeoSphereWarnings, parseMeteoAlarmFeed, parseNwsAlerts, warningsForSpan
} from '../core/officialWarnings.js';
import { locateWarningArea } from '../core/geo/areaLookup.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const H = 3600000;
const iso = (h) => new Date(NOW + h * H).toISOString();
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

/** routes: [Teil der Adresse, Antwort oder Fehler]; alles andere schlägt fehl wie ohne Verbindung */
function io(routes, extra = {}) {
  const calls = [];
  return {
    calls, nowMs: NOW,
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

test('DWD: Stufen, Reihenfolge, lesbare Namen, abgelaufene und Testwarnungen', async () => {
  const alerts = [dwdAlert('minor', -3, 2, 'FROST'), dwdAlert('extreme', 1, 5, 'SCHWERES GEWITTER mit ORKANBÖEN'.toUpperCase()), dwdAlert('severe', -9, -1), { ...dwdAlert('severe', 0, 5), status: 'test' }];
  const res = await loadOfficialWarnings(47.42, 10.34, io([['brightsky', dwd(alerts)]]));
  assert.equal(res.status, 'ok');
  assert.deepEqual(res.warnings.map((w) => [w.event, w.level]), [['Schweres Gewitter mit Orkanböen', 4], ['Frost', 1]]);
});

test('„keine Warnung“ und „nicht prüfbar“ sind verschiedene Antworten', async () => {
  const status = async (routes) => (await loadOfficialWarnings(50.1, 8.7, io(routes))).status;
  assert.equal(await status([['brightsky', dwd([])]]), 'ok');
  assert.equal(await status([]), 'unavailable');
  assert.equal(await status([['brightsky', { alerts: 'kaputt' }]]), 'unavailable');
});

test('Innsbruck: Der DWD ist nicht zuständig, GeoSphere antwortet', async () => {
  const at = { properties: { warnings: [{ properties: { text: 'Gelbe Regenwarnung', meteotext: 'Regen', create: '2026-12-23 13:14:00+00', rawinfo: { wtype: 2, wlevel: 2, start: String((NOW + H) / 1000), end: String((NOW + 9 * H) / 1000) } } }] } };
  const res = await loadOfficialWarnings(47.27, 11.39, io([['brightsky', httpError(404)], ['zamg', at]]));
  assert.equal(res.source, 'GeoSphere Austria');
  assert.deepEqual([res.warnings[0].event, res.warnings[0].level, res.warnings[0].onsetMs], ['Regen', 2, NOW + H]);
  assert.equal(res.warnings[0].sentMs, Date.parse('2026-12-23T13:14:00Z'));
});

test('fällt der erste Dienst aus, bleibt das sichtbar, auch wenn der zweite nicht zuständig ist', async () => {
  const res = await loadOfficialWarnings(47.7, 10.3, io([['zamg', httpError(404)]]));
  assert.deepEqual([res.status, res.source], ['unavailable', 'Deutscher Wetterdienst']);
});

test('Orte gehören zum richtigen Land und Warngebiet', () => {
  assert.equal(locateWarningArea(46.02, 7.75).country, 'CH');
  assert.equal(locateWarningArea(47.14, 9.52).country, 'CH', 'Vaduz');
  assert.ok(locateWarningArea(45.92, 6.87).nearNames.includes('hautesavoie'), 'Chamonix');
  assert.deepEqual(locateWarningArea(46.5, 11.35).nearNames, ['trentinoaltoadige'], 'Bozen');
  assert.equal(locateWarningArea(46.37, 14.11).country, 'SI', 'Bled');
  assert.equal(locateWarningArea(69.65, 18.96).country, 'NO', 'Tromsø');
  assert.equal(locateWarningArea(63.4, 13.08).country, null, 'Åre in Schweden');
});

test('MeteoAlarm braucht die iPhone-App; der Browser bekommt einen Link statt „keine Warnung“', async () => {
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

test('MeteoAlarm nach Gebietsnamen; unbekannte Namen machen die Antwort unvollständig', () => {
  const place = { lat: 45.9, lon: 6.8, nearNames: ['hautesavoie'], knownNames: new Set(['hautesavoie', 'hautesalpes']), agency: 'Météo-France' };
  const known = parseMeteoAlarmFeed(feed(entry({ area: 'Haute-Savoie', event: 'Moderate avalanches warning' }), entry({ area: 'Hautes Alpes' })), place);
  assert.deepEqual([known.complete, known.warnings.map((w) => w.event)], [true, ['Lawinen']]);
  assert.equal(parseMeteoAlarmFeed(feed(entry({ area: 'Neue Region' })), place).complete, false);
  assert.deepEqual(parseMeteoAlarmFeed(feed(entry({ area: 'Haute-Savoie', type: 'Cancel' })), place).warnings, []);
  assert.equal(parseMeteoAlarmFeed('<feed><entry>', place), null, 'abgebrochene Übertragung');
});

test('USA, Kanada, Norwegen und der Rest der Welt', async () => {
  const nws = parseNwsAlerts({ features: [{ properties: { status: 'Actual', messageType: 'Alert', severity: 'Severe', event: 'Winter Storm Warning', onset: iso(1), expires: iso(2), ends: iso(20) } }, { properties: { status: 'Test', event: 'Test' } }] });
  assert.deepEqual([nws.length, nws[0].level, nws[0].expiresMs], [1, 3, NOW + 20 * H]);
  const ring = [[-116, 51], [-115, 51], [-115, 52], [-116, 52], [-116, 51]];
  const ca = (status) => ({ features: [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { alert_type: 'warning', alert_name_en: 'snowfall warning', status_en: status, risk_colour_en: 'orange' } }] });
  assert.equal(parseCanadaAlerts(ca('active'), 51.2, -115.5)[0].level, 2);
  assert.equal(parseCanadaAlerts(ca('ended'), 51.2, -115.5).length, 0);
  assert.equal(parseCanadaAlerts(ca('active'), 53, -115.5).length, 0);
  const banff = await loadOfficialWarnings(51.2, -115.5, io([['weather.gov', httpError(400)], ['weather.gc.ca', ca('active')]]));
  assert.deepEqual([banff.status, banff.warnings.length], ['ok', 1]);
  const oslo = io([]);
  const norway = await loadOfficialWarnings(59.91, 10.75, oslo);
  assert.deepEqual([norway.status, norway.sourceUrl, oslo.calls.length], ['unsupported', 'https://www.yr.no/en/map/warnings', 0], 'nur verlinkt');
  assert.equal((await loadOfficialWarnings(-33.9, 151.2, io([]))).status, 'unsupported', 'Sydney');
  assert.equal(parseBrightSkyAlerts({ alerts: [], location: null }), null);
  assert.equal(parseGeoSphereWarnings({}), null);
});

test('Warnungen im Zeitraum einer Tour', () => {
  const list = [{ onsetMs: NOW, expiresMs: NOW + H }, { onsetMs: NOW + 5 * H, expiresMs: null }];
  assert.equal(warningsForSpan(list, NOW + 2 * H, NOW + 4 * H).length, 0);
  assert.equal(warningsForSpan(list, NOW + 2 * H, NOW + 6 * H).length, 1);
});

test('GeoSphere warnt nur für besiedelte Gebiete', () => {
  const geosphere = { status: 'ok', source: 'GeoSphere Austria', warnings: [] };
  assert.equal(isAboveWarningArea(geosphere, 600), false);
  assert.equal(isAboveWarningArea(geosphere, 3798), true);
  assert.equal(isAboveWarningArea(geosphere, undefined), true, 'unbekannte Höhe');
  assert.equal(isAboveWarningArea({ ...geosphere, source: 'Deutscher Wetterdienst' }, 2962), false);
});
