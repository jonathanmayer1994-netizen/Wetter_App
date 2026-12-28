import test from 'node:test';
import assert from 'node:assert/strict';
import { installStorage } from './helpers/browser.js';
import { at, during, forecast, hoursOf, series } from './helpers/weather.js';

const entries = installStorage();
globalThis.window = /** @type {any} */ (globalThis.window || { addEventListener() {}, dispatchEvent() {} });
const { buildNativeLocalAlerts, buildOfficialWarningAlerts } = await import('../features/notifications/localAlerts.js');
const { loadPushState, push, pushLocation, savePushState } = await import('../features/notifications/pushState.js');
const { formatNotifRelativeTime, splitNotifications } = await import('../features/notification-store.js');
const { state } = await import('../core/state.js');

const HOUR = 3600000;
const DAY = '2026-07-01';
const NOW = at(`${DAY}T12:00`);
const HOME = { name: 'Kempten', lat: 47.7267, lon: 10.3168 };
const CONFIG = { windAlert: true, windThreshold: 60, severeAlert: true, hailAlert: true, hailThreshold: 75, nowcastRainAlert: true, briefingAlert: true, briefingTime: '07:00', quietStart: 22, quietEnd: 6 };
const time = hoursOf(DAY, 1, 1);
const stormy = forecast({ timezone: 'Europe/Berlin', hourly: { wind_gusts_10m: series(time, 15, during([13], 95)) } });
const alertsFor = (loaded, st = {}, config = CONFIG) => buildNativeLocalAlerts(stormy, loaded, HOME, config, st, NOW).map((a) => a.type);

test('das Wetter eines gesuchten Orts meldet nie unter dem Namen des eigenen', () => {
  assert.deepEqual(alertsFor(HOME), ['wind']);
  assert.deepEqual(alertsFor({ lat: 46.02, lon: 7.75 }), []);
  assert.deepEqual(alertsFor(null), []);
});

test('dieselbe Warnung kommt nicht bei jeder Aktualisierung, der Bericht nie von hier', () => {
  const st = {};
  assert.deepEqual(alertsFor(HOME, st), ['wind']);
  assert.deepEqual(alertsFor(HOME, st), []);
  assert.deepEqual(buildNativeLocalAlerts(forecast({ timezone: 'Europe/Berlin' }), HOME, HOME, CONFIG, {}, at(`${DAY}T07:05`)), []);
});

test('amtliche Warnungen einmal, ab Orange, nachts nur ab Rot und nur wenn geprüft', () => {
  const warning = (level, event) => ({ agency: 'DWD', event, level, onsetMs: NOW, expiresMs: NOW + 2 * HOUR });
  const result = { status: 'ok', warnings: [warning(3, 'Orkan'), warning(2, 'Glätte'), warning(1, 'Nebel')] };
  const st = {};
  const titles = (r, s, quiet) => buildOfficialWarningAlerts(r, 'Kempten', s, quiet, NOW).map((a) => a.title);
  assert.deepEqual(titles(result, st, true), ['⚠️ Amtliche Warnung: Orkan']);
  assert.deepEqual(titles(result, st, false), ['⚠️ Amtliche Warnung: Glätte']);
  assert.deepEqual(titles(result, st, false), []);
  assert.deepEqual(titles({ ...result, status: 'unavailable' }, {}, false), []);
});

test('Ort der Mitteilungen: eigener Standort, fester Ort oder der geöffnete', () => {
  entries.clear();
  loadPushState();
  const open = { name: 'Zermatt', lat: 46.02, lon: 7.75, elevation: 1608 };
  state.currentLocation = open;
  assert.deepEqual([pushLocation().name, pushLocation().source], ['Zermatt', 'fallback']);
  entries.set('best_weather_last_gps', JSON.stringify({ ...HOME, updatedAt: 5 }));
  assert.deepEqual([pushLocation().name, pushLocation().source, pushLocation().elevation], ['Kempten', 'gps', null], 'unbekannte Höhe bleibt unbekannt');
  Object.assign(push.config, { locationMode: 'fixed', fixedLocation: { name: 'Oberstdorf', lat: 47.41, lon: 10.28 } });
  assert.equal(pushLocation().name, 'Oberstdorf');
  savePushState();
  push.config = { ...push.config, locationMode: 'gps', fixedLocation: null };
  loadPushState();
  assert.deepEqual([push.config.locationMode, push.config.fixedLocation.name], ['fixed', 'Oberstdorf'], 'überlebt den Neustart');
});

test('im Web bleibt der Pollen-Alarm ohne Einwilligung aus', () => {
  entries.clear();
  entries.set('bw_push_config', JSON.stringify({ enabled: true, pollenAlert: true }));
  loadPushState();
  assert.equal(push.config.pollenAlert, false);
  entries.set('bw_push_config', JSON.stringify({ enabled: true, pollenAlert: true, pollenConsentAt: 1 }));
  loadPushState();
  assert.equal(push.config.pollenAlert, true);
});

test('Liste: 24 Stunden, ein Bericht je Tag, Wiederholungen nur einmal', () => {
  const item = (id, ago, extra = {}) => ({ id, title: id, body: '', tag: '', type: 'wind', data: {}, timestamp: NOW - ago * HOUR, read: false, ...extra });
  const { shown, outdated } = splitNotifications([
    item('alt', 25), item('bericht-1', 5, { type: 'briefing', data: { dateString: DAY } }), item('bericht-2', 4, { type: 'briefing', data: { dateString: DAY } }),
    item('a', 3, { title: 'Böen', tag: 'x' }), item('b', 1, { title: 'Böen', tag: 'x' }), item('c', 2, { title: 'Böen', tag: 'y' }), item('d', 9, { title: 'Böen', tag: 'z' })
  ], NOW);
  assert.deepEqual(shown.map((n) => n.id), ['b', 'bericht-2', 'd']);
  assert.deepEqual(outdated.map((n) => n.id).sort(), ['a', 'alt', 'bericht-1', 'c']);
});

test('Zeitangaben in der Liste', () => {
  assert.equal(formatNotifRelativeTime(NOW - 20000, NOW), 'Gerade eben');
  assert.equal(formatNotifRelativeTime(NOW - 5 * 60000, NOW), 'vor 5 Min.');
  assert.match(formatNotifRelativeTime(NOW - 2 * HOUR, NOW), /^Heute, \d\d:\d\d Uhr$/);
  assert.match(formatNotifRelativeTime(NOW - 23 * HOUR, NOW), /^Gestern, /);
});
