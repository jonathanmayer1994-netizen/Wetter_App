/**
 * BEST WEATHER — Dauertest gegen echte Wetterstationen
 *
 * 1. Kommt jeder Wert des Wetterdienstes unverändert in der App an? Ausnahme ist hier nur Schnee oder Schneeregen statt Regen ab der
 *    Schneefallgrenze. Die Temperatur passt localTemperature.js erst danach an, siehe 5.
 * 2. Liegt die App an Stationen in Tal und Gebirge im Mittel mindestens so nah an der Messung wie ihre Quelle?
 * 3. Trifft die selbst berechnete Schneefallgrenze Regen oder Schnee mindestens so gut wie die des Wetterdienstes?
 * 4. Sagt die App mindestens so oft richtig wie der Wetterdienst, ob Schnee dabei ist?
 * 5. Trifft die an Messungen angepasste Temperatur den nächsten Tag besser als der Wetterdienst? Gelernt wird nur aus den Tagen davor.
 *
 * Benutzt dieselben Module wie die App, braucht Internet und verändert nichts. Ende mit 1, wenn eine Prüfung
 * scheitert, und mit 2, wenn zu wenige Stationen antworten, um etwas zu beurteilen.
 */

import { completeLayers, LAYER_FIELDS } from '../core/alpinePhysics.js';
import { fetchAirportReports, loadAirports } from '../core/airportReports.js';
import { buildForecastUrl, prepareForecast } from '../core/forecast.js';
import { modelsFor, pastRunsUrl } from '../core/localTemperature.js';
import { fetchNearbyMeasurement } from '../core/measurements.js';
import { rateSkill } from '../core/modelBlend.js';
import { phaseFromCode } from '../core/physics/precipAndComfort.js';
import { phaseDuring, precipAs, snowInsteadOfRain } from '../core/physics/snowAtHeight.js';
import { fetchStationHistory, toFullHours } from '../core/stationHistory.js';
import { compareWithMeasurement } from '../core/verification.js';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
// Dieses Skript fragt viele Stationen auf einmal; die Grenzen für ein einzelnes Gerät gelten hier nicht
globalThis.localStorage ??= /** @type {any} */ ({ getItem: () => '{}', setItem() {}, removeItem() {} });

const MOUNTAIN_FROM_M = 1000;
const MIN_STATIONS = 30;
/** So viel darf die App wegen der Rundung im Mittel schlechter sein als ihre Quelle. */
const TOLERANCE = { temperature: 0.1, wind: 0.5 };
const MIN_WET_HOURS = 50;
/** Bright Sky nimmt höchstens zehn Verbindungen zugleich an, GeoSphere fünf Abrufe je Sekunde. */
const PARALLEL = 4;
const PAUSE_MS = 1000;

/** Name, Breite, Länge, Höhe */
const STATIONS = [
  ['Schleswig', 54.53, 9.55, 47], ['Hamburg', 53.63, 10, 16], ['Berlin-Brandenburg', 52.38, 13.52, 47], ['Leipzig', 51.42, 12.23, 141],
  ['Köln/Bonn', 50.87, 7.17, 91], ['Dresden', 51.13, 13.75, 230], ['Nürnberg', 49.5, 11.05, 318], ['Trier', 49.75, 6.67, 265],
  ['München-Flughafen', 48.37, 11.8, 453], ['Stötten', 48.67, 9.87, 734], ['Kempten', 47.72, 10.33, 705], ['Garmisch', 47.48, 11.07, 719],
  ['Oberstdorf', 47.4, 10.28, 810], ['Kahler Asten', 51.18, 8.48, 839], ['Hohenpeißenberg', 47.8, 11.02, 977], ['Brocken', 51.8, 10.62, 1142],
  ['Fichtelberg', 50.43, 12.95, 1213], ['Großer Arber', 49.12, 13.13, 1446], ['Feldberg', 47.88, 8, 1486], ['Zugspitze', 47.42, 10.98, 2960],
  ['Bad Deutsch-Altenburg', 48.1364, 16.9067, 169], ['Gumpoldskirchen', 48.0358, 16.2808, 212], ['Köflach', 47.0703, 15.0872, 465],
  ['Bischofshofen', 47.4067, 13.2211, 550], ['Innsbruck', 47.27, 11.4464, 635], ['Abtenau', 47.5667, 13.3433, 709], ['Galtür', 46.9681, 10.1856, 1587],
  ['Feuerkogel', 47.8167, 13.7178, 1618], ['Obergurgl', 46.8669, 11.0244, 1941], ['Villacher Alpe', 46.6036, 13.6728, 2117],
  ['Idalpe', 46.9825, 10.3172, 2327], ['Brunnenkogel', 46.9128, 10.8617, 3437],
  ['Stabio', 45.8434, 8.9324, 353], ['Nyon', 46.4011, 6.2277, 460], ['Glarus', 47.0346, 9.0669, 519], ['Tänikon', 47.4799, 8.9049, 540],
  ['Freiburg im Üechtland', 46.7714, 7.1137, 653], ['Davos', 46.813, 9.8435, 1596], ['Zermatt', 46.0293, 7.7524, 1641], ['Arosa', 46.7926, 9.679, 1880],
  ['Säntis', 47.2494, 9.3434, 2504], ['Jungfraujoch', 46.5475, 7.9851, 3582]
];

/** Stationen des Deutschen Wetterdienstes, die auch die Art des Niederschlags melden: Name, Breite, Länge, Höhe, Nummer */
const TYPE_STATIONS = [
  ['Feldberg', 47.875, 8.004, 1486, '01346'], ['Großer Arber', 49.113, 13.134, 1436, '01832'], ['Fichtelberg', 50.428, 12.954, 1213, '01358'],
  ['Hohenpeißenberg', 47.801, 11.011, 977, '02290'], ['Klippeneck', 48.105, 8.755, 974, '02638'],
  ['Wasserkuppe', 50.497, 9.943, 920, '05371'], ['Meßstetten', 48.169, 8.943, 900, '03268'], ['Carlsfeld', 50.431, 12.611, 895, '00840'],
  ['Zinnwald', 50.731, 13.752, 877, '05779'], ['Neuhaus am Rennweg', 50.5, 11.135, 845, '03513'], ['Kahler Asten', 51.18, 8.489, 839, '02483'],
  ['Kleiner Feldberg', 50.222, 8.447, 822, '02601'], ['Oberstdorf', 47.398, 10.276, 806, '03730'], ['Freudenstadt', 48.454, 8.409, 797, '01468'],
  ['Hoherodskopf', 50.508, 9.225, 740, '07396'], ['Stötten', 48.666, 9.865, 734, '04887'], ['Garmisch', 47.483, 11.062, 719, '01550'],
  ['Kempten', 47.723, 10.335, 705, '02559'], ['Marienberg', 50.651, 13.147, 639, '03166'],
  ['Zwiesel', 49.028, 13.239, 615, '05800'], ['Braunlage', 51.723, 10.602, 607, '00656'], ['Hof', 50.312, 11.876, 565, '02261'],
  ['Chieming', 47.884, 12.54, 551, '00856'], ['München', 48.163, 11.543, 515, '03379'], ['Schleiz', 50.568, 11.804, 501, '04464']
];

const UNCHANGED = ['temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'precipitation', 'precipitation_probability', 'snowfall',
  'weather_code', 'cloud_cover', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'uv_index', 'sunshine_duration'];
/** Der Dienst zählt für einen Tag die Einträge 0 bis 23 Uhr, also Mengen und Böen ab 23 Uhr des Vortags. Die App nimmt 1 bis 24 Uhr. */
const DAILY = { precipitation_sum: ['precipitation', (list) => list.reduce((sum, v) => sum + v, 0)], wind_gusts_10m_max: ['wind_gusts_10m', (list) => Math.max(...list)] };

/** Flughäfen auf allen Kontinenten für die Prüfung der angepassten Temperatur */
const AIRPORTS = ['ENGM', 'ESSA', 'EFRO', 'EGLL', 'LFPG', 'LEMD', 'LIRF', 'EPWA', 'JFK', 'ORD', 'DEN', 'SEA', 'MIA', 'RJTT', 'VIDP', 'YSSY', 'SBGR', 'FACT'];
const MIN_SKILL_STATIONS = 30;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
const show = (v, digits = 1) => (finite(v) ? v.toFixed(digits) : '–');

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function getJson(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    if (attempt >= 3 || (res.status !== 429 && res.status < 500)) throw new Error(`HTTP ${res.status} von ${new URL(url).hostname}`);
    await pause(5000 * (attempt + 1));
  }
}

/** Führt `work` für jeden Eintrag aus, höchstens PARALLEL zugleich. */
async function forEachStation(list, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < list.length) {
      const i = next++;
      try {
        results[i] = await work(list[i]);
      } catch (err) {
        console.warn(`${list[i][0]}: ${err.message}`);
      }
      await pause(PAUSE_MS);
    }
  }));
  return results.filter(Boolean);
}

/** Wert des Dienstes zu einem Zeitpunkt, linear zwischen den Stunden (Antwort mit Unix-Zeit). */
function sourceAt(hourly, key, ms) {
  const i = hourly.time.findIndex((t) => t * 1000 > ms) - 1;
  const [a, b] = [hourly[key]?.[i], hourly[key]?.[i + 1]];
  return finite(a) && finite(b) ? a + ((ms / 1000 - hourly.time[i]) / 3600) * (b - a) : null;
}

/** Stunden, in denen die App Schnee oder Schneeregen statt Regen nennt */
const snowInstead = { count: 0 };

/** Werte, die in der App anders lauten als in der direkten Antwort des Dienstes. */
function findChanges(weather, source) {
  const changes = [];
  const offset = weather.utc_offset_seconds;
  const index = new Map(source.hourly.time.map((t, i) => [t, i]));
  weather.hourly.time.forEach((t, i) => {
    const j = index.get(Date.parse(`${t}:00Z`) / 1000 - offset);
    if (j === undefined) return;
    const direct = Object.fromEntries(UNCHANGED.map((key) => [key, source.hourly[key]?.[j] ?? null]));
    if (i > 0) {
      const { code, snowCm } = precipAs(phaseDuring(weather, i), direct.weather_code, direct.precipitation, direct.snowfall);
      if (code !== direct.weather_code) snowInstead.count++;
      Object.assign(direct, { weather_code: code, snowfall: snowCm });
    }
    // Zum ersten Eintrag fehlt die Stunde davor, mit der die App gerechnet hat
    const keys = i > 0 ? UNCHANGED : UNCHANGED.filter((key) => key !== 'weather_code' && key !== 'snowfall');
    for (const key of keys) {
      const app = weather.hourly[key]?.[i] ?? null;
      if (app !== direct[key]) changes.push(`${key} ${t}: App ${app}, Dienst ${direct[key]}`);
    }
  });
  for (const [key, [hourlyKey, reduce]] of Object.entries(DAILY)) {
    weather.daily.time.forEach((day, i) => {
      const first = index.get(Date.parse(`${day}T01:00:00Z`) / 1000 - offset);
      const direct = reduce(source.hourly[hourlyKey].slice(first, first + 24));
      if (!(Math.abs(weather.daily[key][i] - direct) < 0.01)) changes.push(`${key} ${day}: App ${weather.daily[key][i]}, Dienst ${direct}`);
    });
  }
  return changes;
}

async function checkStation([name, lat, lon, elevation]) {
  const place = { name, lat, lon, elevation };
  const params = new URLSearchParams({
    latitude: lat.toFixed(3), longitude: lon.toFixed(3), elevation: String(elevation), hourly: UNCHANGED.join(','),
    // Mit Viertelstundenwerten rundet der Dienst die Stundenmengen etwas anders; die App fragt sie immer mit ab
    minutely_15: 'precipitation', forecast_days: '11', past_days: '1', timezone: 'auto', timeformat: 'unixtime'
  });
  const load = async () => {
    const [raw, source] = await Promise.all([getJson(buildForecastUrl(place, { isMountain: elevation >= MOUNTAIN_FROM_M })), getJson(`${FORECAST_URL}?${params}`)]);
    const weather = prepareForecast(raw);
    if (!weather) throw new Error('Vorhersage unvollständig');
    return { weather, source, changes: findChanges(weather, source) };
  };
  let result = await load();
  // Zwischen beiden Abfragen kann der Dienst auf einen neuen Modelllauf umgestellt haben
  if (result.changes.length) result = await load();

  const measurement = await fetchNearbyMeasurement(place);
  const rows = compareWithMeasurement(result.weather, measurement);
  const errors = Object.fromEntries(rows.map(({ id, measured, diff }) => {
    const direct = sourceAt(result.source.hourly, id === 'wind' ? 'wind_speed_10m' : 'temperature_2m', measurement.timeMs);
    return [id, { app: Math.abs(diff), source: Math.abs(measured - direct), measured }];
  }));
  return { name, elevation, changes: result.changes, station: measurement?.stationName, learnFrom: measurement?.station, errors };
}

/**
 * Stunden mit gemessenem Niederschlag der letzten zwei Wochen: Passt die Schneefallgrenze, und sagt der Wettercode richtig, ob
 * Schnee dabei ist? Fällt laut Station beides, urteilt nur die zweite Frage.
 */
async function checkPrecipType([, lat, lon, elevation, id]) {
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const now = Date.now();
  const reports = await getJson(`https://api.brightsky.dev/weather?dwd_station_id=${id}&date=${day(now - 13 * 864e5)}&last_date=${day(now)}&tz=UTC`);
  const wet = (reports.weather || []).filter((w) => w.precipitation >= 0.2 && ['rain', 'snow', 'sleet'].includes(w.condition));
  if (!wet.length) return null;
  const params = new URLSearchParams({
    latitude: String(lat), longitude: String(lon), elevation: String(elevation), hourly: ['temperature_2m', 'snowfall_height', 'precipitation', 'snowfall', 'weather_code', ...LAYER_FIELDS].join(','),
    past_days: '13', forecast_days: '1', timeformat: 'unixtime', timezone: 'GMT'
  });
  const { hourly } = await getJson(`${FORECAST_URL}?${params}`);
  const service = structuredClone(hourly);
  completeLayers(hourly);
  snowInsteadOfRain({ elevation, hourly });
  const index = new Map(hourly.time.map((t, i) => [t, i]));
  return wet.map(({ timestamp, condition }) => {
    const i = index.get(Date.parse(timestamp) / 1000);
    const line = (from) => (condition !== 'sleet' && finite(from.snowfall_height[i]) ? (elevation >= from.snowfall_height[i]) === (condition === 'snow') : null);
    const type = (from) => {
      const phase = from.precipitation[i] >= 0.1 ? phaseFromCode(from.weather_code[i], { precipMm: from.precipitation[i], snowCm: from.snowfall[i] }) : null;
      return phase ? (phase === 'snow' || phase === 'sleet') === (condition !== 'rain') : null;
    };
    return { snow: condition !== 'rain', line: [line(hourly), line(service)], type: [type(hourly), type(service)] };
  });
}

/** Fehler für den nächsten Tag an einer Station, Dienst gegen App, mit denselben Bausteinen wie in der App */
async function checkLearning(name, station, observed) {
  const models = modelsFor(station.lat, station.lon);
  const { hourly } = await getJson(pastRunsUrl(station, models));
  const dayAhead = Object.fromEntries(models.map((m) => [m, hourly[`temperature_2m_previous_day1_${m}`] || []]));
  const skill = rateSkill(hourly.time, dayAhead, observed, Math.floor(Date.now() / 3600000) * 3600);
  return skill && { name, ...skill, silent: models.filter((m) => !dayAhead[m].some(finite)) };
}

const failures = [];
const incomplete = [];

const stations = await forEachStation(STATIONS, checkStation);
console.log('Station                     Höhe   gemessen     App  Dienst   Wind gem.  App  Dienst   (Abweichung von der Messung)');
for (const { name, elevation, errors: { temperature: t, wind: w } } of stations) {
  console.log(name.padEnd(24), `${elevation} m`.padStart(7), `${show(t?.measured)} °C`.padStart(10), show(t?.app).padStart(7), show(t?.source).padStart(7),
    `${show(w?.measured, 0)} km/h`.padStart(11), show(w?.app, 0).padStart(5), show(w?.source, 0).padStart(6));
}

const changes = stations.flatMap(({ name, changes: list }) => list.map((text) => `${name}: ${text}`));
console.log(`\n1. Unveränderte Werte: ${stations.length} Orte, ${changes.length} Abweichungen vom Wetterdienst, ${snowInstead.count} Stunden mit Schnee oder Schneeregen statt Regen`);
changes.slice(0, 10).forEach((text) => console.log(`   ${text}`));
if (changes.length) failures.push('Die App zeigt andere Werte als der Wetterdienst.');

console.log('2. Mittlere Abweichung von der Messung');
for (const [id, label, unit] of [['temperature', 'Temperatur', '°C'], ['wind', 'Wind', 'km/h']]) {
  const known = stations.map(({ errors }) => errors[id]).filter((e) => e && finite(e.source));
  if (known.length < MIN_STATIONS) incomplete.push(`${label}: nur ${known.length} Stationen haben geantwortet.`);
  if (!known.length) continue;
  const [app, source] = [mean(known.map((e) => e.app)), mean(known.map((e) => e.source))];
  console.log(`   ${label}: App ${show(app, 2)} ${unit}, Wetterdienst ${show(source, 2)} ${unit} (${known.length} Stationen)`);
  if (app > source + TOLERANCE[id]) failures.push(`${label}: Die App liegt weiter daneben als der Wetterdienst.`);
}

const hours = (await forEachStation(TYPE_STATIONS, checkPrecipType)).flat();
for (const [key, title, failure] of [
  ['line', '3. Schneefallgrenze', 'Die eigene Schneefallgrenze ist schlechter als die des Wetterdienstes.'],
  ['type', '4. Schnee dabei oder nicht', 'Die App verwechselt Regen und Schnee öfter als der Wetterdienst.']
]) {
  const known = hours.filter((row) => row[key].every((v) => v !== null));
  console.log(`${title}: ${known.length} Stunden mit Niederschlag, davon ${known.filter((row) => row.snow).length} mit Schnee`);
  if (known.length < MIN_WET_HOURS) {
    console.log('   Zu wenig Niederschlag für ein Urteil.');
    continue;
  }
  const [app, source] = [0, 1].map((k) => (100 * known.filter((row) => row[key][k]).length) / known.length);
  console.log(`   Richtig: App ${show(app)} %, Wetterdienst ${show(source)} %`);
  if (app < source - 0.5) failures.push(failure);
}

const learnable = stations.filter(({ learnFrom }) => learnFrom);
const airports = (await loadAirports()).filter(({ id }) => AIRPORTS.includes(id));
const reports = await fetchAirportReports(airports.map(({ id }) => id));
const skills = await forEachStation([
  ...learnable.map(({ name, learnFrom }) => [name, learnFrom, () => fetchStationHistory(learnFrom.historyId)]),
  ...airports.map((airport) => [airport.name, airport, async () => toFullHours(reports[airport.id] || [])])
], async ([name, station, observe]) => checkLearning(name, station, await observe()));
console.log(`5. An Messungen angepasste Temperatur, Vorhersage für den nächsten Tag: ${skills.length} Stationen`);
if (skills.length < MIN_SKILL_STATIONS) incomplete.push(`Angepasste Temperatur: nur ${skills.length} Stationen haben geantwortet.`);
else {
  const [app, source] = [mean(skills.map((s) => s.app)), mean(skills.map((s) => s.service))];
  const worse = skills.filter((s) => s.app > s.service + 0.05);
  console.log(`   Mittlere Abweichung: App ${show(app, 2)} °C, Wetterdienst ${show(source, 2)} °C. Schlechter an ${worse.length}: ${worse.map((s) => `${s.name} ${show(s.service, 2)} → ${show(s.app, 2)}`).join(', ') || '–'}`);
  // Ein umbenanntes Modell fiele sonst nicht auf: Die übrigen rechnen still weiter
  const silent = [...new Set(skills.flatMap((s) => s.silent))].filter((m) => skills.every((s) => s.silent.includes(m)));
  if (silent.length) failures.push(`Diese Modelle liefern nirgends Werte: ${silent.join(', ')}`);
  if (app > source) failures.push('Die angepasste Temperatur ist ungenauer als die des Wetterdienstes.');
}

[...incomplete, ...failures].forEach((text) => console.error(`\n${text}`));
if (!incomplete.length && !failures.length) console.log('\nAlles in Ordnung.');
process.exit(failures.length ? 1 : incomplete.length ? 2 : 0);
