/**
 * BEST WEATHER — Wetter während der Fahrt für CarPlay
 *
 * In der iOS-App noch abgeschaltet, bis Apple die Berechtigung erteilt (README von BestWeather-iOS, „CarPlay einschalten“).
 * `npm run build:ios` bündelt dieses Modul als `native/carplay.js`. Swift gibt die letzten Standorte hinein, lädt, was `needs`
 * nennt, und zeichnet das Ergebnis nur. Ein Ziel kennt die App nicht: „Voraus“ folgt der Richtung der letzten Kilometer.
 *
 * Quellen sind DWD-Stationsvorhersage (MOSMIX) und Radar über Bright Sky sowie die amtlichen Warndienste. Open-Meteo wird nicht
 * gefragt, denn dort zählt jeder Abruf für alle Nutzer zusammen. Kein DOM, kein Netzwerk.
 */

import { symbolOf } from './appleSymbols.js';
import { describeConditions, formatRate, HEAVY_RATE, hourAt, weatherAt, WET_RATE } from './conditions.js';
import { calculateHaversineDistanceKm, formatTemp } from './domUtils.js';
import { isInRadarCoverage, latLonToRadarGrid, RADAR_COLS, RADAR_ROWS, RADAR_STEP_MS } from './dwdRadar.js';
import { buildForecastFromMosmix, guessTimeZone, pickForecastStation, utcOffsetOf } from './fallbackForecast.js';
import { calculateBearing } from './geo/terrain.js';
import { prettyStationName } from './measurements.js';
import { finite, formatNumber } from './metrics.js';
import { describeRainCourse, describeThunderstorm, roundTo5 } from './nowcastEngine.js';
import { isAboveWarningArea, loadOfficialWarnings, WARNING_LEVELS, warningsForSpan } from './officialWarnings.js';
import { glazeLevel } from './physics/precipAndComfort.js';
import { RADAR_MAX_AGE_MS } from './rainRadar.js';
import { addCalendarDays, describeSpan, runningTimeIndex, toLocationClockHM, toLocationDateKey } from './timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const BRIGHT_SKY = 'https://api.brightsky.dev';

// --- Fahrt ---------------------------------------------------------------------------------------

/** Ältere Standorte sagen nichts mehr über die Richtung. Ein kurzer Halt ändert sie damit nicht. */
const TRACK_MS = 15 * MINUTE;
/** So lang muss die Strecke sein, aus der die Richtung kommt, möglichst und mindestens. */
const BASE_KM = 10;
const MIN_BASE_KM = 3;
/** Langsamer kommt man in einer Stunde nicht weit genug, dass „Voraus“ anderes Wetter hätte. */
const MIN_SPEED_KMH = 25;
const MAX_SPEED_KMH = 160;
/** Straßen sind länger als die Luftlinie. */
const DETOUR = 0.8;
/** Blick voraus in Minuten */
const AHEAD_MIN = [15, 30, 60];
const HOURS_AHEAD = 3;

/**
 * Ein Punkt der Fahrt mit seiner Vorhersage. `elevation` ist die gemessene Höhe, `height` die, für die die Werte gelten.
 * @typedef {{ ms: number, slotMs: number, km: number, lat: number, lon: number, isHere: boolean, elevation: number | null, height: number | null,
 *   town: string | null, stationKm: number, source: string, forecast: any }} DrivePlace
 */

const isPosition = (p) => finite(p?.lat) && finite(p?.lon) && finite(p?.ms);

/**
 * Richtung und Tempo in Luftlinie oder null, wenn das Auto steht oder nur kurz unterwegs ist.
 * @param {Array<{ ms: number, lat: number, lon: number, speedKmh?: number | null, course?: number | null }>} track aufsteigend
 */
export function drivingState(track, nowMs) {
  const last = track[track.length - 1];
  if (!last) return null;
  const from = track.filter((p) => nowMs - p.ms <= TRACK_MS).map((p) => ({ p, km: calculateHaversineDistanceKm(p.lat, p.lon, last.lat, last.lon) }));
  const base = from.filter((f) => f.km >= BASE_KM).pop() || from.filter((f) => f.km >= MIN_BASE_KM).sort((a, b) => b.km - a.km)[0];
  let state = null;
  if (base) {
    state = { bearing: calculateBearing(base.p.lat, base.p.lon, last.lat, last.lon), speedKmh: base.km / ((nowMs - base.p.ms) / HOUR) };
  } else if (nowMs - last.ms <= 2 * MINUTE && finite(last.speedKmh) && finite(last.course) && last.course >= 0) {
    state = { bearing: last.course, speedKmh: last.speedKmh * DETOUR };
  }
  return state && state.speedKmh >= MIN_SPEED_KMH ? { ...state, speedKmh: Math.min(MAX_SPEED_KMH, state.speedKmh) } : null;
}

/** Punkt in einer Richtung und Entfernung. */
function moveBy({ lat, lon }, bearing, km) {
  const rad = Math.PI / 180;
  const d = km / 6371;
  const a = lat * rad;
  const b = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(bearing * rad));
  const dLon = Math.atan2(Math.sin(bearing * rad) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * Math.sin(b));
  return { lat: b / rad, lon: lon + dLon / rad };
}

// --- Radar entlang der Fahrt ---------------------------------------------------------------------

/** Je weiter voraus, desto unsicherer der Ort: So viele Kilometer rundum zählen mit. */
const spreadKm = (km) => Math.min(10, km * 0.15);
/** Zeitabschnitte eines Ausschnitts. Mehrere kleine Ausschnitte übertragen viel weniger als ein großer. */
const SLICE_STEPS = 3;

/** Ausschnitte des Radarbilds, je Abschnitt der Fahrt einer: nur dieser Streifen und nur diese Uhrzeiten. */
function radarSlices(steps, isDriving) {
  const size = isDriving ? SLICE_STEPS : steps.length;
  const slices = [];
  for (let i = 0; i < steps.length; i += size) {
    const part = steps.slice(i, i + size);
    if (!part.every((s) => isInRadarCoverage(s.lat, s.lon))) continue;
    const cells = part.map((s) => ({ ...latLonToRadarGrid(s.lat, s.lon), r: spreadKm(s.km) + 1 }));
    const top = Math.max(0, Math.floor(Math.min(...cells.map((c) => c.row - c.r))));
    const left = Math.max(0, Math.floor(Math.min(...cells.map((c) => c.col - c.r))));
    const bottom = Math.min(RADAR_ROWS - 1, Math.ceil(Math.max(...cells.map((c) => c.row + c.r))));
    const right = Math.min(RADAR_COLS - 1, Math.ceil(Math.max(...cells.map((c) => c.col + c.r))));
    const iso = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
    slices.push({
      top, left, steps: part,
      url: `${BRIGHT_SKY}/radar?bbox=${top},${left},${bottom},${right}&format=plain&date=${iso(part[0].slotMs)}&last_date=${iso(part[part.length - 1].slotMs)}`
    });
  }
  return slices;
}

/** Rate, die mindestens ein Viertel der Umgebung erreicht (mm/h), oder null ohne Bild. */
function rateAround(frame, { top, left }, step) {
  const { row, col } = latLonToRadarGrid(step.lat, step.lon);
  const r = spreadKm(step.km);
  const rates = [];
  for (let y = Math.round(row - r); y <= Math.round(row + r); y++) {
    for (let x = Math.round(col - r); x <= Math.round(col + r); x++) {
      const isCentre = y === Math.round(row) && x === Math.round(col);
      if (!isCentre && Math.hypot(y - row, x - col) > r) continue;
      const raw = frame.precipitation_5?.[y - top]?.[x - left];
      if (finite(raw)) rates.push(raw);
    }
  }
  if (!rates.length) return null;
  rates.sort((a, b) => a - b);
  // 0,01 mm je 5 Minuten → mm je Stunde
  return Math.round(rates[Math.floor(rates.length * 0.75)] * 1.2) / 10;
}

function readRadar(slices, answerOf, nowMs) {
  const rates = new Map();
  let runMs = 0;
  for (const slice of slices) {
    const frames = answerOf(slice.url)?.radar;
    if (!Array.isArray(frames)) continue;
    for (const step of slice.steps) {
      const frame = frames.find((f) => Date.parse(f?.timestamp) === step.slotMs);
      const run = Date.parse(String(frame?.source || '').split('::').pop());
      if (!frame || !Number.isFinite(run) || nowMs - run > RADAR_MAX_AGE_MS) continue;
      const rate = rateAround(frame, slice, step);
      if (rate === null) continue;
      runMs = Math.max(runMs, run);
      rates.set(step.ms, rate);
    }
  }
  return { rates, runMs };
}

// --- Vorhersagestationen ---------------------------------------------------------------------------

const STATION_KM = 40;
/** In diesem Umkreis zählt die niedrigste Station als Höhe der Straße, damit kein Gipfel für die Straße im Tal steht. */
const VALLEY_KM = 20;

/** Stationsliste eines groben Gitterfelds. So reicht ein Abruf lange, und der Standort bleibt ungenau. */
function stationsUrl({ lat, lon }) {
  const grid = (v) => (Math.round(v * 2) / 2).toFixed(1);
  return `${BRIGHT_SKY}/sources?lat=${grid(lat)}&lon=${grid(lon)}&max_dist=80000`;
}

/** Ortsname einer Station oder null, wenn er niemandem etwas sagt („SWIS-PUNKT“, „NW-HR02“). */
export function townOf(raw) {
  let name = String(raw || '').trim().replace(/\s*[(/].*$/, '').replace(/[\s-]FL\.$/i, '');
  // Nach 20 Zeichen ist der Name abgeschnitten, meist im Ortsteil
  if (String(raw).trim().length >= 20 && !/^garmisch/i.test(name)) name = name.replace(/-.*$/, '');
  if (name.length < 3 || /[\d.,]/.test(name) || /swis|kkw|umspwk|klaeranl|of-post/i.test(name)) return null;
  return prettyStationName(name);
}

/** Beste Vorhersagestation für einen Punkt; ohne bekannte Höhe gilt die des Tals. */
function stationFor(sources, point, nowMs) {
  const near = (Array.isArray(sources) ? sources : [])
    .filter((s) => s?.observation_type === 'forecast' && finite(s.height) && finite(s.lat) && finite(s.lon))
    .map((s) => ({ ...s, km: calculateHaversineDistanceKm(point.lat, point.lon, s.lat, s.lon) }))
    .filter((s) => s.km <= STATION_KM);
  // „Hier“ braucht keinen Namen, voraus sagt er, welcher Weg gemeint ist. Hauptstationen heißen nach Orten, die man kennt
  const named = point.isHere ? near : near.filter((s) => townOf(s.station_name));
  const known = named.filter((s) => s.km <= VALLEY_KM && /^\d{5}$/.test(s.wmo_station_id || ''));
  const usable = [point.isHere ? [] : known, named, near].find((list) => list.length);
  if (!usable) return null;
  const closest = Math.min(...usable.map((s) => s.km));
  const valley = Math.min(...usable.filter((s) => s.km <= Math.max(VALLEY_KM, closest)).map((s) => s.height));
  return pickForecastStation(usable, { lat: point.lat, lon: point.lon, elevation: point.elevation ?? valley }, nowMs);
}

function weatherUrl(station, nowMs, offset) {
  const today = toLocationDateKey(nowMs, offset);
  return `${BRIGHT_SKY}/weather?source_id=${station.id}&date=${addCalendarDays(today, -1)}&last_date=${addCalendarDays(today, 2)}`;
}

// --- Gefahren ------------------------------------------------------------------------------------

/** Böen (km/h), ab denen der DWD vor Sturmböen und schweren Sturmböen warnt */
const STORM_GUST = 65;
const SEVERE_GUST = 90;
/** Darunter heißt es Nebel. */
const FOG_M = 1000;
/** Bis zu dieser Lufttemperatur kann eine nasse Straße glatt sein. Die Temperatur der Straße kennt niemand. */
const SLICK_TEMP = 1;

const visibilityText = (m) => (m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : (m >= 10000 ? 'über 10 km' : `${formatNumber(m / 1000, m < 5000 ? 1 : 0)} km`));

/** Was beim Fahren gefährlich ist, die Stufen wie bei den Warnungen: 1 gelb, 2 orange, 3 rot. */
export function drivingHazards(point) {
  const { code, rate, snowCm, temp, gusts, visibility } = point;
  const state = describeConditions(point);
  const hazards = [];
  const add = (kind, level, label, symbol) => hazards.push({ kind, level, label, symbol });
  const glaze = glazeLevel(code, rate, snowCm);
  if (glaze === 2) add('ice', 3, 'Glatteis', 'thermometer.snowflake');
  const storm = describeThunderstorm({ weatherCode: code, gusts, rainRate: rate });
  if (storm.level >= 2) add('storm', storm.level, storm.label, 'cloud.bolt.rain.fill');
  if (state.phase === 'snow') add('snow', 2, 'Schneefall', 'cloud.snow.fill');
  else if (glaze === 1 || (glaze === 0 && state.isWet && finite(temp) && temp <= SLICK_TEMP)) add('slick', 1, 'Glätte möglich', 'thermometer.snowflake');
  if (rate >= HEAVY_RATE && storm.level < 2) add('rain', 2, 'Starkregen', 'cloud.heavyrain.fill');
  if (gusts >= STORM_GUST && storm.level < 2) add('gusts', gusts >= SEVERE_GUST ? 3 : 2, gusts >= SEVERE_GUST ? 'Schwere Sturmböen' : 'Sturmböen', 'wind');
  if (state.icon === '🌫️' || (finite(visibility) && visibility < FOG_M && !state.isWet)) add('fog', 2, 'Nebel', 'cloud.fog.fill');
  return hazards;
}

const roundKm = (km) => (km < 50 ? Math.max(5, Math.round(km / 5) * 5) : Math.round(km / 10) * 10);

/** Je Gefahr eine Zeile mit der ersten Stelle, die schwerste zuerst. */
function hazardRows(steps, isDriving, clock) {
  const found = new Map();
  steps.forEach((step, i) => {
    for (const hazard of step.point ? drivingHazards(step.point) : []) {
      const known = found.get(hazard.kind);
      // Ein Halt von einem Schritt trennt nicht, danach beginnt etwas Neues, das hier nicht mehr steht
      if (!known) found.set(hazard.kind, { ...hazard, first: step, last: step, lastIndex: i });
      else if (i - known.lastIndex <= 2) {
        Object.assign(known, { last: step, lastIndex: i });
        if (hazard.level > known.level) Object.assign(known, { level: hazard.level, label: hazard.label });
      }
    }
  });
  return [...found.values()].sort((a, b) => b.level - a.level || a.first.ms - b.first.ms).map((h) => {
    const isHere = h.first === steps[0];
    const isOpen = h.lastIndex === steps.length - 1;
    const from = clock(roundTo5(h.first.ms));
    const until = clock(roundTo5(h.last.ms + RADAR_STEP_MS));
    const where = isDriving && !isHere ? ` in etwa ${roundKm(h.first.km)} km` : '';
    const when = isOpen ? (isHere ? `jetzt und bis nach ${clock(roundTo5(h.last.ms))} Uhr` : `ab etwa ${from} Uhr`)
      : (isHere ? `jetzt, bis etwa ${until} Uhr` : `etwa ${from} bis ${until} Uhr`);
    return {
      title: `${h.label}${where}`, detail: when, symbol: h.symbol, tint: `level${h.level}`,
      info: {
        title: h.label,
        items: [
          { title: 'Wann', detail: when },
          ...(isDriving ? [{ title: 'Wo', detail: isHere ? 'Hier' : `In etwa ${roundKm(h.first.km)} km Luftlinie in Fahrtrichtung` }] : []),
          ...pointItems(h.first.point, h.first.source)
        ]
      }
    };
  });
}

// --- Texte ---------------------------------------------------------------------------------------

const COMPASS = ['Nord', 'Nordost', 'Ost', 'Südost', 'Süd', 'Südwest', 'West', 'Nordwest'];
const compassName = (deg) => COMPASS[Math.round(deg / 45) % 8];
const degrees = (point) => formatTemp(point.temp, { withUnit: false, unit: point.unit });

function pointItems(point, source) {
  const wind = [
    finite(point.wind) ? `${Math.round(point.wind)} km/h${finite(point.windDeg) ? ` aus ${compassName(point.windDeg)}` : ''}` : '',
    finite(point.gusts) ? `Böen bis ${Math.round(point.gusts)} km/h` : ''
  ].filter(Boolean).join(', ');
  const rain = [
    finite(point.rate) ? (point.rate >= WET_RATE ? formatRate(point.rate) : 'trocken') : '',
    finite(point.pop) && !point.fromRadar ? `Risiko ${Math.round(point.pop)} %` : ''
  ].filter(Boolean).join(', ');
  return [
    { title: 'Wetter', detail: `${degrees(point)}, ${describeConditions(point).label}` },
    { title: 'Niederschlag', detail: rain || '–' },
    { title: 'Wind', detail: wind || '–' },
    { title: 'Sicht', detail: finite(point.visibility) ? visibilityText(point.visibility) : '–' },
    { title: 'Quelle', detail: source }
  ];
}

/** Kurzfassung für eine Zeile; Böen nur, wenn man sie am Lenkrad merkt. */
const summaryOf = (point) => [
  degrees(point), describeConditions(point).label, point.gusts >= 50 ? `Böen ${Math.round(point.gusts)} km/h` : ''
].filter(Boolean).join(', ');

/** Wetter eines Punkts zu einem Zeitpunkt. */
function pointAt(forecast, ms, rate, nowMs, unit) {
  const point = weatherAt(forecast, ms, rate, nowMs);
  if (!point || !finite(point.temp)) return null;
  const { hourly, utc_offset_seconds: offset } = forecast;
  const hour = runningTimeIndex(hourly.time, offset, ms);
  return { ...point, unit, visibility: hourly.visibility?.[hour] ?? null };
}

/** Gilt im Gelände. Eine Straße sperrt bei Lawinengefahr die Behörde. */
const OFF_ROAD = 'Lawinen';

function warningRows(checks, offset, nowMs, clock) {
  const rows = new Map();
  for (const { place, result } of checks) {
    for (const w of warningsForSpan(result.warnings.filter((entry) => entry.event !== OFF_ROAD), place.ms - 30 * MINUTE, place.ms + (place.isHere ? 60 : 30) * MINUTE)) {
      const key = `${w.level}|${w.event}`;
      if (rows.has(key)) continue;
      const level = WARNING_LEVELS[w.level] || WARNING_LEVELS[1];
      const where = place.isHere ? 'Hier' : `Voraus${place.town ? ` bei ${place.town}` : ''}, Ankunft gegen ${clock(roundTo5(place.ms))} Uhr`;
      const span = finite(w.onsetMs) && finite(w.expiresMs) ? describeSpan(w.onsetMs, w.expiresMs, offset, nowMs)
        : (finite(w.expiresMs) ? `bis ${clock(w.expiresMs)} Uhr` : '');
      rows.set(key, {
        level: w.level, title: w.event, detail: place.isHere ? (span || 'Hier') : `Voraus${place.town ? ` bei ${place.town}` : ''}`,
        symbol: 'exclamationmark.triangle.fill', tint: `level${Math.min(3, w.level)}`,
        info: {
          title: w.event,
          items: [
            { title: 'Warnstufe', detail: level.name },
            { title: 'Wo', detail: where },
            { title: 'Gültig', detail: span || '–' },
            { title: 'Quelle', detail: w.agency },
            ...(result.notice ? [{ title: 'Hinweis', detail: result.notice }] : [])
          ]
        }
      });
    }
  }
  return [...rows.values()].sort((a, b) => b.level - a.level).slice(0, 3).map(({ level, ...row }) => row);
}

const plainRow = (title, detail, symbol = 'info.circle.fill') => ({ title, detail, symbol, tint: 'plain', info: null });

// --- Ergebnis --------------------------------------------------------------------------------------

/**
 * Ansicht für CarPlay. Fehlen noch Antworten, stehen ihre Adressen in `needs`; Swift lädt sie und ruft erneut auf.
 * @param {{ nowMs: number, unit?: string, track?: any[], place?: { name: string, lat: number, lon: number, elevation?: number | null } | null,
 *   answers?: Record<string, { status: number, body: string, loadedMs?: number }> }} input track: Standorte der letzten Minuten; place: zuletzt geöffneter
 *   Ort, falls es keinen Standort gibt; answers: Status 0 heißt ohne Verbindung, loadedMs ist der wirkliche Abruf
 * @returns {Promise<{ needs: Array<{ url: string, maxAgeS: number }>, view: { stamp: string, sections: any[] } | null }>} `view` ist null, solange
 *   etwas fehlt oder keine Vorhersage da ist
 */
export async function drive({ nowMs, unit = 'celsius', track = [], place = null, answers = {} }) {
  const positions = track.filter(isPosition).sort((a, b) => a.ms - b.ms);
  const last = positions[positions.length - 1];
  const start = last || (finite(place?.lat) && finite(place?.lon) ? place : null);
  if (!start) return { needs: [], view: null };

  /** @type {Map<string, number>} */
  const needs = new Map();
  const raw = (url, maxAgeS) => {
    if (!answers[url]) needs.set(url, maxAgeS);
    return answers[url] || null;
  };
  const json = (url, maxAgeS) => {
    const answer = raw(url, maxAgeS);
    if (answer?.status !== 200) return null;
    try {
      return JSON.parse(answer.body);
    } catch (_) {
      return null;
    }
  };

  const offset = utcOffsetOf(guessTimeZone(start.lat, start.lon), nowMs);
  const clock = (ms) => toLocationClockHM(ms, offset);
  const motion = last ? drivingState(positions, nowMs) : null;

  // Alle fünf Minuten ein Schritt: eine Stunde Fahrt oder zwei Stunden an diesem Ort
  const slot = Math.floor(nowMs / RADAR_STEP_MS) * RADAR_STEP_MS;
  const steps = Array.from({ length: motion ? 13 : 24 }, (_, i) => {
    const km = motion ? (motion.speedKmh * i * RADAR_STEP_MS) / HOUR : 0;
    return { ms: nowMs + i * RADAR_STEP_MS, slotMs: slot + i * RADAR_STEP_MS, km, ...(motion ? moveBy(start, motion.bearing, km) : { lat: start.lat, lon: start.lon }) };
  });
  const elevation = finite(start.elevation) ? start.elevation : null;
  /** @type {DrivePlace[]} */
  const places = [steps[0], ...(motion ? AHEAD_MIN.map((min) => steps[min / 5]) : [])].map((step, i) => ({
    ...step, isHere: i === 0, elevation: i === 0 ? elevation : null, height: null, town: null, stationKm: Infinity, source: '', forecast: null
  }));

  const slices = radarSlices(steps, Boolean(motion));
  const radar = readRadar(slices, (url) => json(url, 4 * 60), nowMs);

  for (const point of places) {
    const station = stationFor(json(stationsUrl(point), 12 * 3600)?.sources, point, nowMs);
    if (!station) continue;
    const rows = json(weatherUrl(station, nowMs, offset), 3600)?.weather;
    const target = { lat: point.lat, lon: point.lon, elevation: point.elevation ?? station.height };
    point.forecast = Array.isArray(rows) ? buildForecastFromMosmix(rows, station, target, { nowMs }) : null;
    point.town = townOf(station.station_name);
    point.height = target.elevation;
    point.stationKm = station.km;
    point.source = `Deutscher Wetterdienst, Station ${prettyStationName(station.station_name)}`;
  }

  const checks = [];
  for (const point of places) {
    const lat = Math.round(point.lat * 100) / 100;
    const lon = Math.round(point.lon * 100) / 100;
    // Den nächsten Dienst erst fragen, wenn der vorige geantwortet hat. Sonst erführe GeoSphere jeden Ort in Süddeutschland
    let isWaiting = false;
    const body = (url, maxAgeS) => {
      const answer = isWaiting ? null : raw(url, maxAgeS);
      isWaiting ||= !answer;
      if (answer?.status !== 200) throw Object.assign(new Error('Keine Antwort'), { status: answer?.status });
      return answer.body;
    };
    const result = await loadOfficialWarnings(lat, lon, {
      nowMs,
      fetchJson: async (url) => JSON.parse(body(url, 4 * 60)),
      fetchFeed: async (country) => body(`meteoalarm:${country}`, 30 * 60)
    });
    checks.push({ place: point, result });
  }

  if (needs.size) return { needs: [...needs].map(([url, maxAgeS]) => ({ url, maxAgeS })), view: null };

  const [here] = places;
  if (!here.forecast) return { needs: [], view: null };

  // Jeder Schritt nimmt die Vorhersage des nächstgelegenen Punkts und den Regen aus dem Radar
  const withRadar = radar.runMs ? `, DWD-Radar ${clock(radar.runMs)} Uhr` : '';
  const course = steps.map((step) => {
    const nearest = places.filter((p) => p.forecast).reduce((a, b) => (Math.abs(b.ms - step.ms) < Math.abs(a.ms - step.ms) ? b : a));
    const rate = radar.rates.get(step.ms) ?? null;
    return { ...step, rate, forecast: nearest.forecast, source: `${nearest.source}${rate === null ? '' : withRadar}`, point: pointAt(nearest.forecast, step.ms, rate, nowMs, unit) };
  });
  const now = course[0].point;
  if (!now) return { needs: [], view: null };

  // Ohne Empfang gilt die behaltene Vorhersage weiter, aber mit ihrem eigenen Stand
  const loadedMs = Math.max(...Object.values(answers).filter((a) => a.status === 200).map((a) => a.loadedMs ?? nowMs));
  const stamp = `Stand ${clock(loadedMs)} Uhr`;
  const sections = [];
  const hazards = hazardRows(course, Boolean(motion), clock).slice(0, 3);
  if (hazards.length) sections.push({ header: 'Achtung', rows: hazards });

  // Nach dem letzten Radarbild weiß niemand mehr etwas; Lücken dazwischen gelten nicht als trocken
  const known = course.findIndex((s) => s.rate === null);
  const measured = known < 0 ? course : course.slice(0, known);
  const wet = measured.find((s) => s.rate >= WET_RATE);
  const rain = describeRainCourse(measured, nowMs, { weather: wet?.forecast ?? here.forecast, clock, withMinutes: false });
  const nowState = describeConditions(now);
  const [weatherItem, ...otherItems] = pointItems(now, course[0].source);
  const rainText = rain ? `${rain.text}${motion && rain.status !== 'stops' ? ' auf der Strecke' : ''}` : null;
  sections.push({
    header: `${last ? 'Jetzt' : `Jetzt in ${place.name}`} · ${stamp}`,
    rows: [{
      title: `${degrees(now)}, ${nowState.label}`,
      detail: rainText || (finite(now.gusts) ? `Böen bis ${Math.round(now.gusts)} km/h` : ''),
      symbol: symbolOf(nowState), tint: 'weather',
      info: { title: last ? 'Jetzt hier' : place.name, items: [weatherItem, ...(rainText ? [{ title: 'Regenverlauf', detail: rainText }] : []), ...otherItems] }
    }]
  });

  if (motion) {
    const rows = [];
    for (const target of places.slice(1)) {
      // Gilt eine Station für zwei Zeiten, steht nur die, zu der man ihr am nächsten ist
      if (target.town && places.some((p) => p !== target && !p.isHere && p.town === target.town && p.stationKm < target.stationKm)) continue;
      const step = course.find((s) => s.ms === target.ms);
      const point = target.forecast && step?.point;
      if (!point) continue;
      const at = `${clock(roundTo5(target.ms))} Uhr`;
      const title = target.town ? `${at} bei ${target.town}` : `${at} in etwa ${roundKm(target.km)} km`;
      rows.push({
        title, detail: summaryOf(point), symbol: symbolOf(describeConditions(point)), tint: 'weather',
        info: { title, items: [...pointItems(point, step.source), { title: 'Entfernung', detail: `etwa ${roundKm(target.km)} km Luftlinie, wenn die Richtung bleibt` }] }
      });
    }
    if (rows.length) sections.push({ header: 'Voraus in Fahrtrichtung', rows });
  } else {
    const { hourly } = here.forecast;
    const first = runningTimeIndex(hourly.time, offset, nowMs) + 1;
    const rows = [];
    for (let i = first; first > 0 && i < Math.min(hourly.time.length - 1, first + HOURS_AHEAD); i++) {
      const point = { ...hourAt(hourly, i), unit, visibility: hourly.visibility?.[i] ?? null };
      if (!finite(point.temp)) continue;
      const title = `${Number(String(hourly.time[i]).slice(11, 13))} Uhr`;
      rows.push({
        title, detail: summaryOf(point), symbol: symbolOf(describeConditions(point)), tint: 'weather',
        info: { title, items: pointItems(point, here.source) }
      });
    }
    if (rows.length) sections.push({ header: 'Nächste Stunden', rows });
  }

  const warnings = warningRows(checks, offset, nowMs, clock);
  // „Keine Warnung“ nur, wenn wirklich überall geprüft wurde
  const isUnchecked = checks.some(({ place: p, result }) => result.status !== 'ok' || (!result.warnings.length && isAboveWarningArea(result, p.height)));
  if (isUnchecked) warnings.push(plainRow('Nicht überall geprüft', 'Für einen Teil fehlen amtliche Warnungen', 'questionmark.circle.fill'));
  else if (!warnings.length) warnings.push(plainRow('Keine Wetterwarnung', motion ? 'Hier und in Fahrtrichtung' : 'Für diesen Ort', 'checkmark.circle.fill'));
  sections.push({ header: 'Amtliche Warnungen', rows: warnings });

  return { needs: [], view: { stamp, sections } };
}
