import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || { addEventListener() {}, dispatchEvent() {} };
const { buildNativeLocalAlerts, buildOfficialWarningAlerts } = await import('../features/notifications.js');

const NOW = Date.parse('2026-07-01T10:00:00Z');
const OFFSET = 7200;
const HOME = { name: 'Kempten', lat: 47.7267, lon: 10.3168 };
const CONFIG = {
  windAlert: true, windThreshold: 60, frostAlert: true, frostThreshold: 0, severeAlert: true,
  hailAlert: true, hailThreshold: 50, nowcastRainAlert: true, briefingAlert: true, quietStart: 22, quietEnd: 6
};

function weather({ gust = 20, code = 1, cape = 0, rain15 = [] } = {}) {
  const time = Array.from({ length: 24 }, (_, i) => `2026-07-01T${String(i).padStart(2, '0')}:00`);
  const fill = (v) => time.map(() => v);
  const mTime = Array.from({ length: 8 }, (_, i) => new Date(NOW + OFFSET * 1000 + i * 900000).toISOString().slice(0, 16));
  return {
    timezone: 'Europe/Berlin', utc_offset_seconds: OFFSET,
    current: { temperature_2m: 18, wind_gusts_10m: 15, weather_code: 1, precipitation: 0 },
    hourly: { time, temperature_2m: fill(18), wind_gusts_10m: fill(gust), weather_code: fill(code), cape: fill(cape), precipitation: fill(0), freezing_level_height: fill(3200) },
    minutely_15: { time: mTime, precipitation: mTime.map((_, i) => rain15[i] ?? 0), weather_code: mTime.map(() => code) }
  };
}
const run = (w, loaded = HOME, config = CONFIG, st = {}) => buildNativeLocalAlerts(w, loaded, HOME, config, st, NOW).map((a) => a.type);

test('calm weather raises nothing and the briefing is never sent from here', () => {
  assert.deepEqual(run(weather()), []);
});

test('weather of a searched place never alerts for the notification place', () => {
  const storm = weather({ gust: 95 });
  assert.deepEqual(run(storm), ['wind']);
  assert.deepEqual(run(storm, { lat: 46.02, lon: 7.75 }), []);
  assert.deepEqual(run(storm, null), []);
});

test('rain and thunderstorm switches work on the device', () => {
  const rain = weather({ rain15: [0, 0, 1, 1.5, 1, 1, 1, 1] });
  assert.deepEqual(run(rain), ['nowcast_rain']);
  assert.deepEqual(run(rain, HOME, { ...CONFIG, nowcastRainAlert: false }), []);
  const storm = weather({ code: 96, cape: 2200 });
  assert.deepEqual(run(storm), ['hail']);
  assert.deepEqual(run(storm, HOME, { ...CONFIG, hailAlert: false }), ['severe']);
});

test('the same warning is not repeated on every weather refresh', () => {
  const st = {};
  assert.deepEqual(run(weather({ gust: 95 }), HOME, CONFIG, st), ['wind']);
  assert.deepEqual(run(weather({ gust: 95 }), HOME, CONFIG, st), []);
});

test('official warnings are announced once, from level orange, and only when checked', () => {
  const warning = (level, event) => ({ agency: 'DWD', event, level, onsetMs: NOW, expiresMs: NOW + 7200000 });
  const result = { status: 'ok', warnings: [warning(3, 'Orkan'), warning(2, 'Glätte'), warning(1, 'Nebel')] };
  const st = {};
  assert.deepEqual(buildOfficialWarningAlerts(result, 'Kempten', st, true, NOW).map((a) => a.title), ['⚠️ Amtliche Warnung: Orkan']);
  assert.deepEqual(buildOfficialWarningAlerts(result, 'Kempten', st, false, NOW).map((a) => a.title), ['⚠️ Amtliche Warnung: Glätte']);
  assert.deepEqual(buildOfficialWarningAlerts(result, 'Kempten', st, false, NOW), []);
  assert.deepEqual(buildOfficialWarningAlerts({ ...result, status: 'unavailable' }, 'Kempten', {}, false, NOW), []);
});
