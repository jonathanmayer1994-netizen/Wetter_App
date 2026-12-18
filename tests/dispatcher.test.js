import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAlertRules,
  processAllDevices,
  isInMorningBriefingWindow
} from '../scripts/weather-push-dispatcher.mjs';

function makeWeather(overrides = {}) {
  const times = Array.from({ length: 48 }, (_, i) => {
    const day = i < 24 ? '2026-12-17' : '2026-12-18';
    return `${day}T${String(i % 24).padStart(2, '0')}:00`;
  });
  return {
    timezone: 'Europe/Berlin',
    utc_offset_seconds: 3600,
    current: {
      temperature_2m: 5,
      wind_gusts_10m: 10,
      precipitation: 0,
      weather_code: 1,
      ...(overrides.current || {})
    },
    hourly: {
      time: times,
      temperature_2m: Array(48).fill(5),
      freezing_level_height: Array(48).fill(0),
      cape: Array(48).fill(0),
      wind_gusts_10m: Array(48).fill(10),
      precipitation: Array(48).fill(0),
      weather_code: Array(48).fill(1),
      ...(overrides.hourly || {})
    },
    daily: {
      time: ['2026-12-18'],
      temperature_2m_max: [6],
      temperature_2m_min: [-2],
      precipitation_sum: [0],
      precipitation_probability_max: [10],
      weather_code: [1],
      sunshine_duration: [3600],
      ...(overrides.daily || {})
    }
  };
}

test('isInMorningBriefingWindow handles early buffer and noon catch-up', () => {
  assert.equal(isInMorningBriefingWindow('07:00', 6, 40), false);
  assert.equal(isInMorningBriefingWindow('07:00', 6, 50), true);
  assert.equal(isInMorningBriefingWindow('07:00', 11, 30), true);
  assert.equal(isInMorningBriefingWindow('07:00', 13, 0), false);
});

test('evaluateAlertRules uses timeInfo.hour for briefing even when matched hourly index >= 24', () => {
  const dev = {
    enabled: true,
    deviceId: 'd1',
    location: { name: 'Durach', lat: 47.69, lon: 10.34, timezone: 'Europe/Berlin' },
    rules: { briefingAlert: true, briefingTime: '07:00' }
  };
  const state = {};
  const alerts = evaluateAlertRules(
    dev,
    makeWeather(),
    state,
    { dateString: '2026-12-18', hour: 7, minute: 10, isQuietHours: false, formattedTime: '07:10' },
    1000,
    { deferStateCommit: true }
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'briefing');
  assert.equal(state.lastBriefingDate, undefined, 'deferStateCommit must wait for send confirmation');
  alerts[0]._onSent();
  assert.equal(state.lastBriefingDate, '2026-12-18');
});

test('evaluateAlertRules ignores null hourly temperatures for frost alerts', () => {
  const dev = {
    enabled: true,
    deviceId: 'd2',
    location: { name: 'Durach', lat: 47.69, lon: 10.34, timezone: 'Europe/Berlin' },
    rules: { frostAlert: true, frostThreshold: 0 }
  };
  const alerts = evaluateAlertRules(
    dev,
    makeWeather({ hourly: { temperature_2m: Array(48).fill(null) } }),
    {},
    { dateString: '2026-12-18', hour: 7, minute: 0, isQuietHours: false, formattedTime: '07:00' },
    1000
  );
  assert.equal(alerts.length, 0);
});

test('processAllDevices commits briefing state only after successful send', async () => {
  const dev = {
    enabled: true,
    deviceId: 'dev-a',
    location: { name: 'Durach', lat: 47.69, lon: 10.34, timezone: 'Europe/Berlin' },
    rules: { briefingAlert: true, briefingTime: '07:00' },
    subscription: { endpoint: 'https://example.invalid/push' }
  };
  const globalState = { devices: {} };
  const optsBase = {
    now: new Date('2026-12-18T06:10:00Z'),
    fetchWeatherData: async () => makeWeather()
  };

  const fail = await processAllDevices([dev], globalState, {
    ...optsBase,
    dispatchPushNotification: async () => { throw new Error('APNs 503'); }
  });
  assert.equal(fail.pushesFailed, 1);
  assert.equal(globalState.devices['dev-a'].lastBriefingDate, null);

  const ok = await processAllDevices([dev], globalState, {
    ...optsBase,
    dispatchPushNotification: async () => ({ statusCode: 201 })
  });
  assert.equal(ok.pushesSent, 1);
  assert.equal(globalState.devices['dev-a'].lastBriefingDate, '2026-12-18');
});
