import test from 'node:test';
import assert from 'node:assert/strict';
import { drive, drivingHazards, drivingState, townOf } from '../core/driveWeather.js';
import { latLonToRadarGrid } from '../core/dwdRadar.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-01-15T13:02:00Z'); // 14:02 Uhr in Berlin
const START = { lat: 47.98, lon: 10.18 };
const iso = (ms) => new Date(ms).toISOString();

/** Fahrt nach Norden: alle zwei Minuten ein Standort */
const northbound = (kmh, minutes = 14) => Array.from({ length: minutes / 2 + 1 }, (_, i) => {
  const ago = minutes - i * 2;
  return { ms: NOW - ago * MINUTE, lat: START.lat - (kmh * ago) / 60 / 111.2, lon: START.lon, speedKmh: kmh, course: 0, elevation: 600 };
});

const STATIONS = [
  { id: 1, station_name: 'MEMMINGEN', wmo_station_id: '10947', lat: 47.98, lon: 10.2, height: 600 },
  { id: 2, station_name: 'ULM', wmo_station_id: '10838', lat: 48.45, lon: 10, height: 570 },
  { id: 3, station_name: 'AALEN', wmo_station_id: '10837', lat: 49, lon: 10.15, height: 430 },
  { id: 4, station_name: 'GIPFEL', wmo_station_id: '10999', lat: 49.05, lon: 10.18, height: 2000 },
  { id: 5, station_name: 'SWIS-PUNKT', wmo_station_id: 'P1', lat: 48.42, lon: 10.18, height: 500 }
].map((s) => ({ ...s, observation_type: 'forecast', last_record: iso(NOW + 9 * 24 * HOUR) }));

/**
 * Nachgebaute Dienste.
 * @param {{ weather?: (id: number, ms: number) => object, rain?: (row: number, col: number, ms: number) => number, alerts?: (lat: number) => any[], down?: RegExp, runMs?: number }} [world]
 */
function services({ weather = () => ({}), rain = () => 0, alerts = () => [], down = /^$/, runMs = NOW - 7 * MINUTE } = {}) {
  return (url) => {
    if (down.test(url)) return { status: 0, body: '' };
    const { pathname, searchParams: q } = new URL(url);
    let body;
    if (pathname === '/sources') body = { sources: STATIONS };
    if (pathname === '/weather') {
      const id = Number(q.get('source_id'));
      const from = Date.parse(`${q.get('date')}T00:00:00Z`);
      body = {
        weather: Array.from({ length: (Date.parse(`${q.get('last_date')}T00:00:00Z`) - from) / HOUR + 1 }, (_, i) => from + i * HOUR).map((ms) => ({
          timestamp: iso(ms), source_id: id, temperature: 5, dew_point: 1, precipitation: 0, wind_speed: 12, wind_direction: 225, wind_gust_speed: 30,
          cloud_cover: 100, visibility: 20000, condition: 'dry', icon: 'cloudy', ...weather(id, ms)
        }))
      };
    }
    if (pathname === '/radar') {
      const [top, left, bottom, right] = q.get('bbox').split(',').map(Number);
      const frames = [];
      for (let ms = Date.parse(q.get('date')); ms <= Date.parse(q.get('last_date')); ms += 5 * MINUTE) {
        frames.push({
          timestamp: iso(ms), source: `RADARCOMP::RV::${iso(runMs)}`,
          precipitation_5: Array.from({ length: bottom - top + 1 }, (_, y) => Array.from({ length: right - left + 1 }, (_x, x) => rain(top + y, left + x, ms)))
        });
      }
      body = { radar: frames };
    }
    if (pathname === '/alerts') body = { location: { name: 'Ort' }, alerts: alerts(Number(q.get('lat'))) };
    return { status: 200, body: JSON.stringify(body) };
  };
}

/** Wie in Swift: laden, was fehlt, und erneut fragen. */
async function show(input, world) {
  const answer = services(world);
  const answers = {};
  for (let round = 0; round < 5; round++) {
    const { needs, view } = await drive({ nowMs: NOW, answers, ...input });
    if (!needs.length) return { view, urls: Object.keys(answers) };
    for (const { url } of needs) answers[url] = answer(url);
  }
  throw new Error('fragt ohne Ende nach');
}
const headers = (view) => view.sections.map((s) => s.header.split(' · ')[0]);
const rows = (view, header) => view.sections.find((s) => s.header.split(' · ')[0] === header)?.rows;

test('CarPlay: Richtung und Tempo aus der gefahrenen Strecke', () => {
  const state = drivingState(northbound(120), NOW);
  assert.ok(Math.abs(state.speedKmh - 120) < 3);
  assert.ok(state.bearing < 1 || state.bearing > 359);
  // Gerade losgefahren: Kompass und Tacho, abzüglich der Kurven
  assert.equal(Math.round(drivingState(northbound(100).slice(-1), NOW).speedKmh), 80);
  assert.equal(drivingState(northbound(100).slice(-1).map((p) => ({ ...p, course: -1 })), NOW), null, 'ohne Richtung kein Blick voraus');
  assert.equal(drivingState(northbound(15), NOW), null, 'im Stau');
  assert.equal(drivingState([], NOW), null);
});

test('CarPlay: ein kurzer Halt ändert die Richtung nicht, nach einer Pause gilt sie nicht mehr', () => {
  const stopped = northbound(120);
  assert.ok(drivingState(stopped, NOW + 4 * MINUTE).speedKmh > 25);
  assert.equal(drivingState(stopped, NOW + 16 * MINUTE), null);
});

test('CarPlay: Fahrt mit Wetter hier und voraus, jeder Punkt mit eigener Station', async () => {
  const { view, urls } = await show({ track: northbound(120) }, { weather: (id) => ({ temperature: { 1: 5, 2: 3, 3: 1.4 }[id] }) });
  assert.equal(view.stamp, 'Stand 14:02 Uhr');
  assert.deepEqual(headers(view), ['Jetzt', 'Voraus in Fahrtrichtung', 'Amtliche Warnungen']);
  assert.equal(rows(view, 'Jetzt')[0].title, '5°, Bedeckt');
  assert.equal(rows(view, 'Jetzt')[0].detail, 'Kein Niederschlag bis 15:00 Uhr auf der Strecke');
  // Memmingen und Ulm liegen auf dem Weg. Der Gipfel bei Aalen zählt nicht für die Straße, die Messstelle „SWIS-PUNKT“ sagt niemandem etwas
  const ahead = rows(view, 'Voraus in Fahrtrichtung').map((r) => [r.title, r.detail]);
  assert.deepEqual(ahead.map(([title]) => title.replace(/^.* bei /, '')).at(-1), 'Aalen');
  assert.ok(ahead.some(([title, detail]) => title === '14:30 Uhr bei Ulm' && detail === '3°, Bedeckt'), JSON.stringify(ahead));
  assert.deepEqual(rows(view, 'Amtliche Warnungen').map((r) => r.title), ['Keine Wetterwarnung']);
  assert.ok(urls.every((u) => u.startsWith('https://api.brightsky.dev/')), 'Open-Meteo wird nie gefragt');
  assert.ok(urls.filter((u) => u.includes('lat=')).every((u) => !/\.\d\d[1-9]/.test(u)), 'Standort höchstens auf 1 km genau');
});

test('CarPlay: Starkregen auf der Strecke steht mit Entfernung und Uhrzeit ganz oben', async () => {
  // Regenband 50 bis 70 km nördlich, für die ganze Stunde
  const from = latLonToRadarGrid(START.lat + 70 / 111.2, START.lon).row;
  const to = latLonToRadarGrid(START.lat + 50 / 111.2, START.lon).row;
  const { view } = await show({ track: northbound(120) }, { rain: (row) => (row >= from && row <= to ? 125 : 0) });
  const [hazard] = rows(view, 'Achtung');
  assert.equal(view.sections[0].header, 'Achtung');
  assert.equal(hazard.title, 'Starkregen in etwa 50 km');
  assert.equal(hazard.detail, 'etwa 14:25 bis 14:40 Uhr');
  assert.equal(hazard.tint, 'level2');
  assert.match(rows(view, 'Jetzt')[0].detail, /^Regen beginnt gegen 14:25 Uhr und dauert etwa 1\d Minuten auf der Strecke$/);
  assert.equal(rows(view, 'Voraus in Fahrtrichtung').find((r) => r.title === '14:30 Uhr bei Ulm').detail, '5°, Starker Regen');
});

test('CarPlay: ein einzelner Schauer neben der Strecke ist kein Regen auf der Strecke', async () => {
  const { row, col } = latLonToRadarGrid(START.lat + 60 / 111.2, START.lon);
  const { view } = await show({ track: northbound(120) }, { rain: (y, x) => (Math.hypot(y - row - 5, x - col - 5) < 2 ? 125 : 0) });
  assert.equal(rows(view, 'Achtung'), undefined);
});

test('CarPlay: ohne Fahrt das Wetter der nächsten Stunden, ohne Standort der zuletzt geöffnete Ort', async () => {
  const world = { weather: (id, ms) => (ms === Date.parse('2026-01-15T15:00:00Z') ? { precipitation: 3, condition: 'rain' } : {}) };
  const { view, urls } = await show({ track: northbound(0) }, world);
  assert.deepEqual(headers(view), ['Jetzt', 'Nächste Stunden', 'Amtliche Warnungen']);
  // Der Regen bis 16 Uhr gehört zur Stunde ab 15 Uhr
  assert.deepEqual(rows(view, 'Nächste Stunden').map((r) => `${r.title}: ${r.detail}`), ['15 Uhr: 5°, Regen', '16 Uhr: 5°, Bedeckt', '17 Uhr: 5°, Bedeckt']);
  assert.equal(urls.length, 4, urls.join('\n'));
  const saved = await show({ place: { name: 'Memmingen', lat: 47.98, lon: 10.18, elevation: 600 }, unit: 'fahrenheit' }, world);
  assert.equal(saved.view.sections[0].header, 'Jetzt in Memmingen · Stand 14:02 Uhr');
  assert.equal(rows(saved.view, 'Jetzt in Memmingen')[0].title, '41°, Bedeckt');
  assert.deepEqual(await drive({ nowMs: NOW }), { needs: [], view: null }, 'weder Standort noch Ort');
});

test('CarPlay: amtliche Warnungen hier und voraus, Lawinen gelten nicht für die Straße', async () => {
  const alert = (event_de, severity, from, to) => ({ event_de, severity, status: 'actual', onset: iso(NOW + from * HOUR), expires: iso(NOW + to * HOUR) });
  const { view } = await show({ track: northbound(120) }, {
    alerts: (lat) => (lat > 48.6 ? [alert('GLATTEIS', 'severe', 0, 3), alert('STURMBÖEN', 'moderate', 5, 9)] : [alert('WINDBÖEN', 'minor', -1, 2)])
  });
  assert.deepEqual(rows(view, 'Amtliche Warnungen').map((r) => [r.title, r.detail, r.tint]),
    [['Glatteis', 'Voraus bei Aalen', 'level3'], ['Windböen', 'heute 13:02 bis 16:02 Uhr', 'level1']], 'Sturmböen erst Stunden nach der Ankunft');
});

test('CarPlay: „Keine Wetterwarnung“ nur, wenn überall geprüft wurde', async () => {
  const { view } = await show({ track: northbound(120) }, { down: /alerts\?lat=49/ });
  assert.deepEqual(rows(view, 'Amtliche Warnungen').map((r) => r.title), ['Nicht überall geprüft']);
});

test('CarPlay: ohne oder mit altem Radar gilt die Vorhersage, ohne Vorhersage keine Ansicht', async () => {
  for (const world of [{ down: /radar/ }, { runMs: NOW - 40 * MINUTE, rain: () => 125 }]) {
    const { view } = await show({ track: northbound(120) }, { ...world, weather: () => ({ precipitation: 2.8, condition: 'rain', precipitation_probability: 80 }) });
    const [now] = rows(view, 'Jetzt');
    assert.equal(now.title, '5°, Regen');
    assert.equal(now.detail, 'Böen bis 30 km/h', 'ohne Radar kein Regenverlauf');
    assert.equal(now.info.items.find((i) => i.title === 'Niederschlag').detail, '2,8 mm/h, Risiko 80 %');
    assert.doesNotMatch(now.info.items.find((i) => i.title === 'Quelle').detail, /Radar/);
  }
  assert.equal((await show({ track: northbound(120) }, { down: /weather/ })).view, null);
  assert.equal((await show({ track: northbound(120) }, { down: /./ })).view, null);
});

test('CarPlay: als Stand gilt der letzte wirkliche Abruf', async () => {
  const answer = services({ down: /radar|alerts/ });
  const answers = {};
  for (;;) {
    const { needs, view } = await drive({ nowMs: NOW, track: northbound(0), answers });
    if (view) {
      assert.equal(view.stamp, 'Stand 13:40 Uhr');
      break;
    }
    for (const { url } of needs) answers[url] = { ...answer(url), loadedMs: /radar|alerts/.test(url) ? NOW : NOW - 22 * MINUTE };
  }
});

test('CarPlay: fehlende Werte stehen als „–“ da', async () => {
  const { view } = await show({ track: northbound(0) }, { down: /radar/, weather: () => ({ precipitation: null, wind_speed: null, wind_gust_speed: null, visibility: null }) });
  const items = Object.fromEntries(rows(view, 'Jetzt')[0].info.items.map((i) => [i.title, i.detail]));
  assert.deepEqual([items.Niederschlag, items.Wind, items.Sicht], ['–', '–', '–']);
  assert.doesNotMatch(JSON.stringify(view), /NaN|undefined/);
});

test('CarPlay: Gefahren auf beiden Seiten ihrer Schwelle', () => {
  const dry = { code: 3, rate: 0, snowCm: 0, temp: 5, gusts: 20, visibility: 20000, cloudCover: 100, isDay: true };
  const kinds = (values) => drivingHazards({ ...dry, ...values }).map((h) => `${h.label} ${h.level}`);
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds({ code: 95, rate: 3 }), ['Gewitter 2']);
  assert.deepEqual(kinds({ code: 95, rate: 3, gusts: 70 }), ['Starkes Gewitter 3']);
  assert.deepEqual(kinds({ code: 66, rate: 0.4, temp: -1 }), ['Glatteis 3']);
  assert.deepEqual(kinds({ code: 73, rate: 1, snowCm: 0.7, temp: -1 }), ['Schneefall 2']);
  assert.deepEqual(kinds({ code: 61, rate: 0.5, temp: 1 }), ['Glätte möglich 1']);
  assert.deepEqual(kinds({ code: 61, rate: 0.5, temp: 1.1 }), []);
  assert.deepEqual(kinds({ temp: -5 }), [], 'trockene Kälte allein ist keine Glätte');
  assert.deepEqual(kinds({ code: 65, rate: 10 }), ['Starkregen 2']);
  assert.deepEqual(kinds({ code: 65, rate: 9.9 }), []);
  assert.deepEqual(kinds({ gusts: 65 }), ['Sturmböen 2']);
  assert.deepEqual(kinds({ gusts: 64 }), []);
  assert.deepEqual(kinds({ gusts: 90 }), ['Schwere Sturmböen 3']);
  assert.deepEqual(kinds({ visibility: 999 }), ['Nebel 2']);
  assert.deepEqual(kinds({ visibility: 1000 }), []);
  assert.deepEqual(kinds({ code: null, rate: null, snowCm: null, temp: null, gusts: null, visibility: null }), []);
});

test('CarPlay: Stationsnamen werden zu Ortsnamen', () => {
  assert.deepEqual(['MEMMINGEN', 'INNSBRUCK FL.', 'MUENCHEN-FL.', 'ZUERICH (TOWN/VILLE)', 'WANGEN/ALLGAEU', 'ALTUSRIED-MUTHMANNSH', 'GARMISCH-PARTENKIRCH'].map(townOf),
    ['Memmingen', 'Innsbruck', 'München', 'Zürich', 'Wangen', 'Altusried', 'Garmisch-Partenkirchen']);
  assert.deepEqual(['SWIS-PUNKT', 'NW-HR02', 'OF-POST D2', 'NECKARWESTHEIM KKW', 'FREUDENST.', '', null].map(townOf), Array(7).fill(null));
});
