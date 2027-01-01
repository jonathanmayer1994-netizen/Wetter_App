import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LIVE_ACTIVITY_MODES,
  MAX_LIVE_ACTIVITY_BYTES,
  buildApnsLiveActivityBody,
  buildRainActivity,
  buildTourActivity,
  buildWarningActivity,
  buildWindowActivity,
  rainBarsFromSteps,
  shouldSendActivityUpdate,
  shouldSuppressAtNight
} from '../core/liveActivity.js';
import { sendApnsLiveActivity } from '../services/push-relay/src/apns.mjs';

const PLACE = { name: 'Durach', lat: 47.701, lon: 10.319, elevation: 714 };

function makeWeather({ nowIso = '2027-01-01T14:00', rates = [], offset = 3600 } = {}) {
  const baseMs = Date.parse(`${nowIso}Z`) - offset * 1000;
  const hourlyTime = [];
  const temp = [];
  const precip = [];
  const wcode = [];
  const pop = [];
  const wind = [];
  const gusts = [];
  const isDay = [];
  const sun = [];
  for (let i = -2; i < 16; i++) {
    const ms = baseMs + i * 3600000;
    const d = new Date(ms + offset * 1000);
    hourlyTime.push(d.toISOString().slice(0, 16));
    temp.push(6);
    precip.push(0);
    wcode.push(3);
    pop.push(10);
    wind.push(12);
    gusts.push(20);
    isDay.push(1);
    sun.push(1200);
  }
  const m15Time = [];
  const m15Precip = [];
  const m15Code = [];
  for (let i = 0; i < 16; i++) {
    const ms = baseMs + i * 15 * 60000;
    const d = new Date(ms + offset * 1000);
    m15Time.push(d.toISOString().slice(0, 16));
    const r = rates[i] ?? 0;
    m15Precip.push(r / 4);
    m15Code.push(r >= 0.2 ? 61 : 3);
  }
  return {
    utc_offset_seconds: offset,
    current: { time: nowIso, temperature_2m: 6, weather_code: 3, precipitation: 0 },
    hourly: {
      time: hourlyTime,
      temperature_2m: temp,
      precipitation: precip,
      rain: precip,
      snowfall: precip.map(() => 0),
      weather_code: wcode,
      precipitation_probability: pop,
      wind_speed_10m: wind,
      wind_gusts_10m: gusts,
      is_day: isDay,
      sunshine_duration: sun
    },
    minutely_15: {
      time: m15Time,
      precipitation: m15Precip,
      rain: m15Precip,
      snowfall: m15Precip.map(() => 0),
      weather_code: m15Code,
      temperature_2m: m15Precip.map(() => 6)
    }
  };
}

function makeRadar(nowMs, rates5m) {
  return {
    runMs: nowMs - 2 * 60000,
    steps: rates5m.map((rate, i) => ({ ms: nowMs + i * 5 * 60000, rate, type: rate >= 0.1 ? 'rain' : 'none' }))
  };
}

test('Nachtruhe: leichter Regen und Orange bleiben still, Rot/Hagel/Glatteis starten', () => {
  assert.equal(shouldSuppressAtNight({ mode: 'rain', level: 0, localHour: 2 }), true);
  assert.equal(shouldSuppressAtNight({ mode: 'rain', level: 0, localHour: 14 }), false);
  assert.equal(shouldSuppressAtNight({ mode: 'warning', level: 2, localHour: 23 }), true);
  assert.equal(shouldSuppressAtNight({ mode: 'warning', level: 3, localHour: 23 }), false);
  assert.equal(shouldSuppressAtNight({ mode: 'warning', level: 2, isSevere: true, localHour: 1 }), false);
  assert.equal(shouldSuppressAtNight({ mode: 'rain', level: 2, isGlaze: true, localHour: 3 }), false);
  assert.equal(shouldSuppressAtNight({ mode: 'window', level: 0, localHour: 5 }), true);
});

test('Regen-Countdown: Hysterese verhindert Flackern bei 0,1 mm/h, Radar-Label bleibt ehrlich', () => {
  const nowMs = Date.parse('2027-01-01T13:00:00Z');
  const weather = makeWeather({ nowIso: '2027-01-01T14:00' });

  const drizzleOnly = makeRadar(nowMs, [0, 0.1, 0, 0.1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(buildRainActivity({ place: PLACE, weather, radar: drizzleOnly, nowMs }), null);

  const incoming = makeRadar(nowMs, [0, 0, 0, 0.6, 1.4, 2.2, 1.8, 0.8, 0, 0, 0, 0]);
  const act = buildRainActivity({ place: PLACE, weather, radar: incoming, nowMs, loadedMs: nowMs - 2 * 60000 });
  assert.ok(act);
  assert.equal(act.attributes.mode, LIVE_ACTIVITY_MODES.rain);
  assert.equal(act.attributes.sourceLabel, 'DWD-Radar');
  assert.equal(act.contentState.phase, 'approaching');
  assert.equal(act.contentState.bars.length, 12);
  assert.equal(act.contentState.deepLink, 'bestweather://karte/precip');
  assert.equal(act.contentState.isStaleData, false);

  const stale = buildRainActivity({ place: PLACE, weather, radar: incoming, nowMs, loadedMs: nowMs - 30 * 60000 });
  assert.equal(stale.contentState.isStaleData, true);

  const modelFallback = buildRainActivity({ place: PLACE, weather: makeWeather({ nowIso: '2027-01-01T14:00', rates: [0, 1.2, 2.0, 1.0] }), radar: null, nowMs });
  assert.ok(modelFallback);
  assert.equal(modelFallback.attributes.sourceLabel, 'Modell (15 Min.)');

  const ended = buildRainActivity({ place: PLACE, weather, radar: makeRadar(nowMs, new Array(12).fill(0)), nowMs, allowEnded: true });
  assert.equal(ended.contentState.phase, 'ended');
});

test('rainBarsFromSteps liefert immer genau 12 Werte zwischen 0 und 100', () => {
  const nowMs = Date.parse('2027-01-01T13:00:00Z');
  const bars = rainBarsFromSteps(makeRadar(nowMs, [0, 0.5, 5.0, 1.0]).steps, nowMs, 5.0);
  assert.equal(bars.length, 12);
  assert.ok(bars.every((b) => b >= 0 && b <= 100));
  assert.equal(bars[0], 0);
  assert.equal(bars[2], 100);
});

test('Unwetter-Wächter: Gelb startet keine Live Activity, Orange und Rot schon', () => {
  const nowMs = Date.parse('2027-01-01T13:00:00Z');
  const yellow = { status: 'ok', source: 'Deutscher Wetterdienst', checkedMs: nowMs, warnings: [{ event: 'Frost', level: 1, onsetMs: nowMs, expiresMs: nowMs + 3600000 }] };
  assert.equal(buildWarningActivity({ place: PLACE, result: yellow, nowMs, offsetSec: 3600 }), null);

  const orange = {
    status: 'ok',
    source: 'Deutscher Wetterdienst',
    checkedMs: nowMs,
    warnings: [
      { event: 'Sturmböen', level: 2, headline: 'Sturmböen bis 95 km/h', onsetMs: nowMs - 1800000, expiresMs: nowMs + 4 * 3600000 },
      { event: 'Frost', level: 1, onsetMs: nowMs, expiresMs: nowMs + 5 * 3600000 }
    ]
  };
  const act = buildWarningActivity({ place: PLACE, result: orange, nowMs, offsetSec: 3600 });
  assert.ok(act);
  assert.equal(act.contentState.level, 2);
  assert.equal(act.relevanceScore, 90);
  assert.equal(act.contentState.deepLink, 'bestweather://warnungen');
  assert.ok(act.contentState.chips.includes('+1 weitere'));

  const nightMs = Date.parse('2027-01-01T01:00:00Z');
  const redNight = buildWarningActivity({
    place: PLACE,
    result: { ...orange, warnings: [{ event: 'Orkanböen', level: 3, onsetMs: nightMs, expiresMs: nightMs + 3 * 3600000 }] },
    nowMs: nightMs,
    offsetSec: 3600
  });
  assert.equal(redNight.suppressAtNight, false);
  assert.equal(redNight.relevanceScore, 100);
});

test('Tour-Begleitung: Zeitplan-Modus mit Höhenprofil, Rad-Gegenwind und Lawinen-Chip', () => {
  const startMs = Date.parse('2027-01-01T08:00:00Z');
  const endMs = startMs + 4 * 3600000;
  const nowMs = startMs + 2 * 3600000;
  const points = Array.from({ length: 20 }, (_, i) => ({ lat: 47.5 + i * 0.01, lon: 10.3, ele: 900 + (i <= 10 ? i * 110 : (20 - i) * 110) }));
  const bikeAct = buildTourActivity({
    track: { name: 'Allgäu-Runde', points, maxElevationM: 2000 },
    tour: {
      startMs, endMs, sport: { id: 'road_bike', category: 'bike' }, daylight: { sunsetMs: endMs + 3600000 },
      hazards: [], fetchedAt: nowMs, isStale: false,
      stops: [{ ms: nowMs, point: { ele: 1500 }, weather: { temp: 12, wind: 20 }, wind: { headwindKmh: 18, label: 'Gegenwind' } }]
    },
    nowMs,
    offsetSec: 3600,
    trafficColor: 'green'
  });
  assert.ok(bikeAct);
  assert.equal(bikeAct.contentState.progressPct, 50);
  assert.equal(bikeAct.contentState.bars.length, 16);
  assert.equal(bikeAct.contentState.compactLeft, '↓18');
  assert.match(bikeAct.contentState.title, /Gegenwind 18 km\/h/);

  const skiAct = buildTourActivity({
    track: { name: 'Skitour Ponten', points, maxElevationM: 2044 },
    tour: {
      startMs, endMs, sport: { id: 'ski_touring', category: 'skitour' }, daylight: { sunsetMs: endMs - 600000 },
      hazards: [{ title: 'Gewitter', ms: nowMs + 30 * 60000 }], fetchedAt: nowMs, isStale: false,
      stops: [{ ms: nowMs, point: { ele: 1640 }, weather: { temp: -2, wind: 32 }, avalancheLevel: 3 }]
    },
    avalanche: { isOfficialBulletin: true, dangerLevel: 3 },
    nowMs,
    offsetSec: 3600,
    trafficColor: 'yellow'
  });
  assert.ok(skiAct.contentState.chips.includes('Lawine 3/5'));
  assert.equal(skiAct.contentState.level, 1);
  assert.match(skiAct.contentState.compactRight, /^⚡/);
});

test('Bestes Zeitfenster, Push-Drosselung und APNs-4-KB-Limit', () => {
  const nowMs = Date.parse('2027-01-01T13:00:00Z');
  const win = buildWindowActivity({
    place: PLACE, startMs: nowMs + 30 * 60000, endMs: nowMs + 150 * 60000, tempC: 9, windKmh: 11, pollenText: 'Gräser: gering', nowMs, offsetSec: 3600
  });
  assert.ok(win);
  assert.equal(win.contentState.phase, 'approaching');
  assert.equal(win.contentState.compactLeft, '9°');

  assert.equal(shouldSendActivityUpdate(win.contentState, { ...win.contentState }), false);
  assert.equal(shouldSendActivityUpdate(win.contentState, { ...win.contentState, targetDateMs: win.contentState.targetDateMs + 5 * 60000 }), false);
  assert.equal(shouldSendActivityUpdate(win.contentState, { ...win.contentState, targetDateMs: win.contentState.targetDateMs + 12 * 60000 }), true);
  assert.equal(shouldSendActivityUpdate(win.contentState, { ...win.contentState, phase: 'active' }), true);

  const apns = buildApnsLiveActivityBody(win, { event: 'start', timestampSec: 1798808400, alert: { title: 'Test', body: 'Hallo' } });
  assert.ok(apns.withinLimit);
  assert.ok(apns.byteLength < MAX_LIVE_ACTIVITY_BYTES);
  const parsed = JSON.parse(apns.body);
  assert.equal(parsed.aps.event, 'start');
  assert.equal(parsed.aps['attributes-type'], 'BestWeatherActivityAttributes');
});

test('sendApnsLiveActivity setzt liveactivity-Header und lehnt > 4096 Bytes ab', async () => {
  const env = {
    APNS_KEY_P8: 'invalid',
    APNS_KEY_ID: 'KEY123',
    APNS_TEAM_ID: 'TEAM123',
    APNS_BUNDLE_ID: 'de.bestweather.app'
  };
  const tooBig = await sendApnsLiveActivity({ token: 'abc', apnsEnv: 'sandbox', apnsBodyJson: 'x'.repeat(4100), env });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.statusCode, 413);
});
