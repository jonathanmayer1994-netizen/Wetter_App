/**
 * BEST WEATHER — Tourberechnung
 *
 * Gehzeit nach DIN 33466 und Wetter zur Ankunftszeit. Die Vorhersage kommt für mehrere Punkte der Strecke direkt
 * vom Wetterdienst, dazwischen wird interpoliert. Ohne Vorhersage bleibt alles Wetter leer, die Zeiten gelten trotzdem.
 */

import { bulletinForSpan, ratingAt } from '../core/avalancheRegions.js';
import { WET_RATE, describeConditions } from '../core/conditions.js';
import { calculateHaversineDistanceKm } from '../core/domUtils.js';
import { sumPast24h } from '../core/forecast.js';
import { calculateBearing } from '../core/geo/terrain.js';
import { describeDirection, formatNumber } from '../core/metrics.js';
import { describeThunderstorm } from '../core/nowcastEngine.js';
import { glazeLevel, isPlainPrecipCode, phaseFromCode, snowAmount, snowShareOf } from '../core/physics/precipAndComfort.js';
import { wetPhase } from '../core/physics/snowAtHeight.js';
import { locationTimeMs, parseOpenMeteoTimeMs, toLocationClockHM, toLocationDateKey } from '../core/timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// --- Sportarten und Gehzeit --------------------------------------------------------------------------

/** Sportarten mit üblichem Tempo; bei Fahrrädern zusätzlich, wie stark Steigung und Gefälle es verändern. */
export const SPORTS = Object.freeze({
  road_bike: { category: 'bike', name: 'Rennrad', icon: '🚴', climb: 1.35, slowest: 6, descent: 1.6, fastest: 50, pace: { bikeKmh: 26 } },
  gravel_mtb: { category: 'bike', name: 'Gravel und MTB', icon: '🚵', climb: 1.48, slowest: 5, descent: 1.15, fastest: 35, pace: { bikeKmh: 18 } },
  e_bike: { category: 'bike', name: 'E-Bike', icon: '🔋', climb: 0.72, slowest: 11, descent: 1.4, fastest: 45, pace: { bikeKmh: 24 } },
  hiking: { category: 'mountain', name: 'Wandern', icon: '🥾', pace: { walkKmh: 4, ascentMh: 300 } },
  via_ferrata: { category: 'mountain', name: 'Klettersteig', icon: '🧗', pace: { walkKmh: 3, ascentMh: 250 } },
  trailrun: { category: 'mountain', name: 'Trailrunning', icon: '🏃', pace: { walkKmh: 7, ascentMh: 650 } },
  high_alpine: { category: 'mountain', name: 'Hochtour', icon: '🗻', pace: { walkKmh: 3, ascentMh: 300 } },
  ski_touring: { category: 'skitour', name: 'Skitour', icon: '⛷️', pace: { skiAscentMh: 350, skiDescentKmh: 20 } }
});

/** Eigenes Tempo, ergänzt um die üblichen Werte der Sportart. */
export const paceFor = (sportType, own = {}) => ({ ...SPORTS[sportType].pace, ...own });

/** Zeit am höchsten Punkt einer Skitour, um die Felle abzuziehen. */
const SKIN_BREAK_MIN = 10;
/** Auf Ski bergauf und in der Ebene (km/h). */
const SKI_WALK_KMH = 4;

/** Höhen über 200 m Strecke gemittelt: Einzelne Zacken der Aufzeichnung sollen das Tempo nicht verändern. */
function smoothHeights(points) {
  let from = 0;
  let to = 0;
  return points.map(({ distFromStartKm: km }) => {
    while (points[from].distFromStartKm < km - 0.1) from++;
    while (to < points.length - 1 && points[to + 1].distFromStartKm <= km + 0.1) to++;
    let sum = 0;
    for (let i = from; i <= to; i++) sum += points[i].ele;
    return sum / (to - from + 1);
  });
}

/** Zeit für eine Strecke zu Fuß: Die kürzere der beiden Zeiten für Weg und Höhe zählt halb (DIN 33466). */
const walkingHours = (flat, vertical) => Math.max(flat, vertical) + Math.min(flat, vertical) / 2;

/**
 * Reine Bewegungszeit bis zu jedem Punkt in Stunden.
 * @param {any} track aus engines/gpx.js
 * @param {string} sportType
 * @param {any} pace aus paceFor()
 */
export function movingHours(track, sportType, pace) {
  const sport = SPORTS[sportType] || SPORTS.hiking;
  const { points } = track;
  const heights = track.hasHeights ? smoothHeights(points) : points.map(() => 0);
  const steps = points.map((p, i) => {
    if (i === 0) return { hours: 0, isWalked: false };
    const km = p.distFromStartKm - points[i - 1].distFromStartKm;
    const climb = heights[i] - heights[i - 1];
    const grade = km > 0.0005 ? climb / (km * 10) : 0;
    if (sport.category === 'bike') {
      const speed = grade > 0
        ? Math.max(sport.slowest, pace.bikeKmh - grade * (pace.bikeKmh / 20) * sport.climb)
        : Math.min(Math.max(sport.fastest, pace.bikeKmh), pace.bikeKmh - grade * sport.descent);
      return { hours: km / speed, isWalked: false };
    }
    if (sport.category === 'skitour') {
      if (grade < -4) return { hours: km / pace.skiDescentKmh, isWalked: false };
      return { hours: walkingHours(km / SKI_WALK_KMH, Math.max(0, climb) / pace.skiAscentMh), isWalked: true, km, climb: Math.max(0, climb) };
    }
    return {
      hours: walkingHours(km / pace.walkKmh, climb > 0 ? climb / pace.ascentMh : -climb / (pace.ascentMh * (5 / 3))), isWalked: true, km, climb
    };
  });

  // Die Norm gilt für die ganze Strecke. Abschnittsweise gerechnet zählte jedes kleine Auf und Ab doppelt.
  const walked = steps.filter((s) => s.isWalked);
  if (walked.length && track.hasHeights) {
    const km = walked.reduce((sum, s) => sum + s.km, 0);
    const total = sport.category === 'skitour'
      ? walkingHours(km / SKI_WALK_KMH, track.totalAscentM / pace.skiAscentMh)
      : walkingHours(km / pace.walkKmh, track.totalAscentM / pace.ascentMh + track.totalDescentM / (pace.ascentMh * (5 / 3)));
    const sum = walked.reduce((acc, s) => acc + s.hours, 0);
    if (sum > 0) walked.forEach((s) => { s.hours *= total / sum; });
  }
  let hours = 0;
  return steps.map((s) => (hours += s.hours));
}

const highestIndex = (track) => (track.hasHeights ? track.points.reduce((best, p, i) => (p.ele > track.points[best].ele ? i : best), 0) : -1);

/** Uhrzeit an jedem Punkt; die Pause liegt am höchsten Punkt, wenn er unterwegs liegt. */
export function timePoints(track, hours, startMs, { pauseMinutes = 0, isSkitour = false } = {}) {
  const top = highestIndex(track);
  const isTopOnTheWay = top > 0 && top < track.points.length - 1;
  const breakMs = isTopOnTheWay ? (pauseMinutes + (isSkitour ? SKIN_BREAK_MIN : 0)) * MINUTE : 0;
  return track.points.map((p, i) => ({ ...p, arrivalMs: Math.round(startMs + hours[i] * HOUR + (i > top ? breakMs : 0)) }));
}

// --- Vorhersage entlang der Strecke -------------------------------------------------------------------

/**
 * Punkte, für die eine eigene Vorhersage geladen wird: Start, höchster Punkt, Ziel und bei langen Strecken
 * weitere, sodass keiner weiter als etwa 20 km vom nächsten entfernt ist.
 */
export function forecastPoints(track, { maxPoints = 6, reachKm = 20 } = {}) {
  const { points } = track;
  const distance = (a, b) => calculateHaversineDistanceKm(a.lat, a.lon, b.lat, b.lon);
  const chosen = [points[0]];
  const top = points[Math.max(0, highestIndex(track))];
  if (top !== points[0] && (top.ele - points[0].ele >= 150 || distance(top, points[0]) >= 5)) chosen.push(top);
  while (chosen.length < maxPoints) {
    let farthest = null;
    let farthestKm = 0;
    for (const p of points) {
      const km = Math.min(...chosen.map((c) => distance(c, p)));
      if (km > farthestKm) {
        farthestKm = km;
        farthest = p;
      }
    }
    if (farthestKm <= reachKm) break;
    chosen.push(farthest);
  }
  return chosen.sort((a, b) => a.index - b.index).map((p) => ({ lat: p.lat, lon: p.lon, elevation: p.ele, km: p.distFromStartKm }));
}

/** Schneller Zugriff auf eine Vorhersage: Zustände zwischen zwei Stunden gemittelt, Mengen aus der laufenden Stunde. */
function createReader(forecast) {
  const h = forecast?.hourly;
  if (!h?.time?.length) return () => null;
  const start = locationTimeMs(h.time[0], forecast.utc_offset_seconds);
  return (ms) => {
    const position = (ms - start) / HOUR;
    if (position < 0 || position > h.time.length - 1) return null;
    const i = Math.floor(position);
    const share = position - i;
    const state = (key) => {
      const [a, b] = [h[key]?.[i], h[key]?.[i + 1]];
      return finite(a) && finite(b) ? a + share * (b - a) : (finite(a) ? a : null);
    };
    const near = Math.round(position);
    // Mengen, Böen und Wettercode stehen am Ende der Stunde, die sie beschreiben
    const during = i + 1;
    if (!finite(h.temperature_2m?.[near])) return null;
    return {
      temp: state('temperature_2m'), felt: state('apparent_temperature'), wind: state('wind_speed_10m'), cloudCover: state('cloud_cover'),
      cape: state('cape'), visibility: state('visibility'), freezingLevel: state('freezing_level_height'), snowDepthM: state('snow_depth'),
      uv: state('uv_index'), gusts: h.wind_gusts_10m?.[during] ?? null, windDir: h.wind_direction_10m?.[near] ?? null,
      rate: h.precipitation?.[during] ?? null, snowCm: h.snowfall?.[during] ?? null, pop: h.precipitation_probability?.[during] ?? null,
      sunMinutes: finite(h.sunshine_duration?.[during]) ? h.sunshine_duration[during] / 60 : null,
      code: h.weather_code?.[during] ?? null, isDay: h.is_day?.[near] !== 0
    };
  };
}

const MIXED = ['temp', 'felt', 'wind', 'gusts', 'cloudCover', 'cape', 'visibility', 'freezingLevel', 'snowDepthM', 'uv', 'rate', 'snowCm', 'pop', 'sunMinutes'];
/** Temperaturänderung je Meter für den Rest zwischen Punkt und Modellhöhe; so rechnet auch der Wetterdienst. */
const LAPSE_PER_M = -0.0065;

/** Regen, Schneeregen oder Schnee zwischen zwei Vorhersagepunkten: Nennen sie Verschiedenes, entscheidet die Höhe. */
function phaseBetween(a, b, { elevation, freezingLevel, tempC }) {
  const [first, second] = [a, b].map((v) => (v.rate >= WET_RATE ? phaseFromCode(v.code, { precipMm: v.rate, snowCm: v.snowCm }) : null));
  return first && first === second ? first : wetPhase({ elevation, freezingLevel, tempC });
}

/**
 * Wetter an einem Punkt der Strecke. Unterscheiden sich die beiden nächsten Vorhersagepunkte deutlich in der
 * Höhe, entscheidet die Höhe, sonst die Entfernung auf der Strecke. Kennt das Radar die Stelle schon, gilt seine Regenrate.
 */
function createWeatherLookup(track, places, radarAt) {
  const total = track.points[track.points.length - 1].distFromStartKm;
  const known = (places || []).filter((s) => s.forecast?.hourly?.time?.length)
    .map((s) => ({ km: s.km, elevation: s.elevation, read: createReader(s.forecast), lat: s.lat, lon: s.lon }));
  if (!known.length) return () => null;
  // Rundtouren enden dort, wo sie beginnen: Das Ziel übernimmt den nächstgelegenen Vorhersagepunkt
  const finish = track.points[track.points.length - 1];
  if (known[known.length - 1].km < total) {
    const nearest = known.reduce((best, s) => (calculateHaversineDistanceKm(s.lat, s.lon, finish.lat, finish.lon)
      < calculateHaversineDistanceKm(best.lat, best.lon, finish.lat, finish.lon) ? s : best));
    known.push({ ...nearest, km: total });
  }
  return (point, ms) => {
    const next = known.findIndex((s) => s.km >= point.distFromStartKm);
    const b = known[next < 0 ? known.length - 1 : next];
    const a = known[Math.max(0, (next < 0 ? known.length : next) - 1)];
    const [va, vb] = [a.read(ms), b.read(ms)];
    if (!va || !vb) return null;
    const hasHeights = finite(point.ele) && finite(a.elevation) && finite(b.elevation);
    const climb = hasHeights ? b.elevation - a.elevation : 0;
    const share = Math.max(0, Math.min(1, Math.abs(climb) >= 300
      ? (point.ele - a.elevation) / climb
      : (b.km > a.km ? (point.distFromStartKm - a.km) / (b.km - a.km) : 0)));
    const near = share < 0.5 ? va : vb;
    const values = { ...near };
    for (const key of MIXED) values[key] = finite(va[key]) && finite(vb[key]) ? va[key] + share * (vb[key] - va[key]) : (near[key] ?? null);
    if (hasHeights) {
      const rest = (point.ele - (a.elevation + share * climb)) * LAPSE_PER_M;
      for (const key of ['temp', 'felt']) if (finite(values[key])) values[key] += rest;
    }
    const snowShare = snowShareOf(values.snowCm, values.rate);
    const measured = radarAt?.(point.lat, point.lon, ms);
    if (finite(measured)) values.rate = measured;
    values.snowCm = snowAmount(values.rate, snowShare);
    const { icon, label, phase } = describeConditions({
      ...values, code: isPlainPrecipCode(values.code) ? null : values.code,
      wetPhase: phaseBetween(va, vb, { elevation: point.ele, freezingLevel: values.freezingLevel, tempC: values.temp })
    });
    const storm = describeThunderstorm({ weatherCode: values.code, cape: values.cape, gusts: values.gusts, rainRate: values.rate });
    return { ...values, icon, label, phase, storm };
  };
}

/** Wind im Verhältnis zur Fahrtrichtung; nur auf dem Rad wichtig. */
export function relativeWind(points, index, weather) {
  if (!finite(weather?.windDir) || !finite(weather.wind)) return null;
  const at = Math.min(index, points.length - 2);
  const bearing = calculateBearing(points[at].lat, points[at].lon, points[at + 1].lat, points[at + 1].lon);
  const headwind = weather.wind * Math.cos(((weather.windDir - bearing) * Math.PI) / 180);
  const share = weather.wind > 0 ? headwind / weather.wind : 0;
  return { headwindKmh: Math.round(headwind), label: share > 0.5 ? 'Gegenwind' : (share < -0.5 ? 'Rückenwind' : 'Seitenwind') };
}

// --- Stationen ---------------------------------------------------------------------------------------

/** Anstiege ab 100 Höhenmetern mit mindestens 3 % im Schnitt. */
export function findClimbs(track) {
  if (!track.hasHeights || track.points.length < 4) return [];
  const heights = smoothHeights(track.points);
  const climbs = [];
  let low = 0;
  let high = 0;
  const close = () => {
    const [from, to] = [track.points[low], track.points[high]];
    const km = to.distFromStartKm - from.distFromStartKm;
    const gain = heights[high] - heights[low];
    if (gain >= 100 && km > 0 && gain / (km * 10) >= 3) {
      climbs.push({ fromIndex: low, topIndex: high, startKm: from.distFromStartKm, lengthKm: km, gainM: Math.round(gain), gradePct: gain / (km * 10), topEle: Math.round(to.ele) });
    }
  };
  for (let i = 1; i < heights.length; i++) {
    if (heights[i] > heights[high]) high = i;
    else if (heights[high] - heights[i] >= Math.max(35, (heights[high] - heights[low]) * 0.15)) {
      close();
      low = i;
      high = i;
    } else if (heights[i] < heights[low]) {
      low = i;
      high = i;
    }
  }
  close();
  return climbs;
}

/** Stationen für Fahrplan und Karte: Start, benannte Wegpunkte, höchster Punkt, Pässe, Ziel und Zwischenpunkte. */
function chooseStops(track, category, climbs) {
  const { points } = track;
  const last = points.length - 1;
  const total = points[last].distFromStartKm;
  const top = highestIndex(track);
  /** @type {Array<{ kind: string, label: string, index: number }>} */
  const stops = [{ kind: 'start', label: 'Start', index: 0 }, { kind: 'finish', label: 'Ziel', index: last }];
  const isFree = (index, km) => stops.every((s) => Math.abs(points[s.index].distFromStartKm - points[index].distFromStartKm) >= km);
  if (top > 0 && top < last) stops.push({ kind: 'top', label: 'Höchster Punkt', index: top });
  else if (top === last) stops[1].label = 'Ziel, höchster Punkt';
  for (const w of track.waypoints.slice(0, 12)) {
    const known = stops.find((s) => Math.abs(points[s.index].distFromStartKm - w.distFromStartKm) < 0.15);
    if (known) known.label = `${w.name}${known.kind === 'waypoint' ? '' : ` (${known.label})`}`;
    else stops.push({ kind: 'waypoint', label: w.name, index: w.pointIndex });
  }
  if (category === 'bike') {
    for (const c of climbs) if (isFree(c.topIndex, total / 40)) stops.push({ kind: 'pass', label: `Anstieg ${formatNumber(c.topEle)} m`, index: c.topIndex });
  }

  const between = Math.max(1, category === 'bike' ? total / 8 : total / 6);
  let km = 0;
  let ele = points[0].ele;
  points.forEach((p, i) => {
    const climbed = finite(p.ele) && finite(ele) ? Math.abs(p.ele - ele) : 0;
    const known = stops.find((s) => s.index === i);
    if (!known && !(category === 'bike' ? p.distFromStartKm - km >= between : climbed >= 300 || p.distFromStartKm - km >= Math.max(2.5, between))) return;
    if (!known) {
      if (stops.length >= 16 || !isFree(i, category === 'bike' ? between / 3 : Math.min(0.5, total / 12))) return;
      stops.push({ kind: 'between', label: finite(p.ele) && category !== 'bike' ? `${formatNumber(Math.round(p.ele / 10) * 10)} m` : `km ${formatNumber(p.distFromStartKm)}`, index: i });
    }
    km = p.distFromStartKm;
    ele = p.ele;
  });
  return stops.sort((a, b) => a.index - b.index);
}

// --- Gefahren ----------------------------------------------------------------------------------------

const placeOf = (point) => `km ${formatNumber(point.distFromStartKm, 1)}${finite(point.ele) ? ` (${formatNumber(Math.round(point.ele))} m)` : ''}`;

/**
 * Auffälligkeiten einer Tour mit Ort und Uhrzeit. Grenzwerte: Wind, Regen, Gewitter und Hitze nach den Warnstufen
 * des DWD; gefühlt −15 °C und −27 °C sind die Schwellen für Vorsicht und für Erfrierungen in wenigen Minuten.
 * @returns {Array<{ id: string, level: 'red' | 'yellow', title: string, detail: string }>}
 */
export function findHazards(run, { utcOffsetSeconds = 0, formatTemp = (c) => `${Math.round(c)} °C` } = {}) {
  /** @type {Array<{ id: string, level: 'red' | 'yellow', title: string, detail: string }>} */
  const found = [];
  const worst = (score) => run.checks.reduce((best, c) => {
    const value = c.weather ? score(c.weather) : null;
    return finite(value) && (!best || value > best.value) ? { ...c, value } : best;
  }, /** @type {any} */ (null));
  const when = ({ point, ms }) => `Um ${toLocationClockHM(ms, utcOffsetSeconds)} Uhr bei ${placeOf(point)}`;
  const add = (id, level, title, detail) => found.push({ id, level, title, detail });

  const storm = worst((w) => w.storm.level);
  if (storm?.value > 0) {
    const extra = storm.weather.storm.details.length ? `, ${storm.weather.storm.details.join(', ')}` : '';
    const first = run.checks.find((c) => c.weather?.storm.level > 0);
    const back = first.ms - HOUR > run.startMs ? ` Bis ${toLocationClockHM(first.ms - HOUR, utcOffsetSeconds)} Uhr einen sicheren Ort erreichen.` : '';
    add('storm', storm.value >= 2 ? 'red' : 'yellow', storm.weather.storm.label, `${when(storm)}${extra}.${back}`);
  }
  const glazeAt = (level) => run.checks.find((c) => c.weather && glazeLevel(c.weather.code, c.weather.rate, c.weather.snowCm) === level);
  const ice = glazeAt(2) ?? glazeAt(1);
  if (ice) {
    const isSure = ice === glazeAt(2);
    add('ice', isSure ? 'red' : 'yellow', isSure ? 'Gefrierender Regen' : 'Gefrierender Sprühregen möglich', `${when(ice)}. Straßen, Steige und Fels können vereisen.`);
  }
  const gust = worst((w) => w.gusts);
  if (gust?.value >= 50) {
    add('wind', gust.value >= 65 ? 'red' : 'yellow', `${gust.value >= 65 ? 'Sturmböen' : 'Starke Böen'} bis ${Math.round(gust.value)} km/h`, `${when(gust)}, Wind aus ${describeDirection(gust.weather.windDir)?.name || 'wechselnder Richtung'}.`);
  }
  const rain = worst((w) => w.rate);
  if (rain?.value >= 2.5) {
    const title = { snow: 'Kräftiger Schneefall', sleet: 'Kräftiger Schneeregen' }[rain.weather.phase] || (rain.value >= 15 ? 'Starkregen' : 'Kräftiger Regen');
    add('rain', rain.value >= 15 ? 'red' : 'yellow', title, `${when(rain)}, ${formatNumber(rain.value, 1)} mm pro Stunde.`);
  }
  const cold = worst((w) => (finite(w.felt) ? -w.felt : null));
  if (cold?.value >= 15) {
    add('cold', cold.value >= 27 ? 'red' : 'yellow', cold.value >= 27 ? 'Gefahr von Erfrierungen' : 'Strenge Kälte', `${when(cold)} gefühlt ${formatTemp(-cold.value)}.`);
  }
  const heat = worst((w) => w.felt);
  if (heat?.value >= 32) add('heat', heat.value >= 38 ? 'red' : 'yellow', heat.value >= 38 ? 'Extreme Hitze' : 'Starke Wärmebelastung', `${when(heat)} gefühlt ${formatTemp(heat.value)}.`);
  const fog = worst((w) => (finite(w.visibility) ? -w.visibility : null));
  if (fog && -fog.value < 1000) add('fog', 'yellow', 'Nebel, schlechte Sicht', `${when(fog)}, Sicht laut Modell unter 1 km.`);

  const { sunriseMs, sunsetMs } = run.daylight || {};
  if (finite(sunsetMs) && run.endMs > sunsetMs) add('dark', 'yellow', 'Ankunft nach Sonnenuntergang', `Sonnenuntergang ${toLocationClockHM(sunsetMs, utcOffsetSeconds)} Uhr, Ziel ${toLocationClockHM(run.endMs, utcOffsetSeconds)} Uhr. Stirnlampe oder Licht einpacken.`);
  if (finite(sunriseMs) && run.startMs < sunriseMs - 30 * MINUTE) add('dawn', 'yellow', 'Start in der Dunkelheit', `Sonnenaufgang ${toLocationClockHM(sunriseMs, utcOffsetSeconds)} Uhr.`);
  return found.sort((a, b) => Number(b.level === 'red') - Number(a.level === 'red'));
}

const RANK = { none: 0, yellow: 1, red: 2 };
export const worstLevel = (hazards) => (hazards.some((h) => h.level === 'red') ? 'red' : (hazards.length ? 'yellow' : 'none'));

// --- Ganze Tour --------------------------------------------------------------------------------------

function daylightOf(forecast, dateKey) {
  const day = (forecast?.daily?.time || []).findIndex((t) => String(t).slice(0, 10) === dateKey);
  const at = (key) => {
    const raw = forecast?.daily?.[key]?.[day];
    return raw ? locationTimeMs(raw, forecast.utc_offset_seconds) : null;
  };
  return { sunriseMs: at('sunrise'), sunsetMs: at('sunset') };
}

const range = (values) => {
  const list = values.filter(finite);
  return list.length ? { min: Math.min(...list), max: Math.max(...list) } : null;
};

/** Hangneigung am Weg nach Länge verteilt. */
export function describeSlopes(track, terrain) {
  if (!terrain?.length || !terrain.every((t) => finite(t?.slopeDeg))) return null;
  const share = { under30: 0, from30: 0, from35: 0, from40: 0 };
  let steepest = 0;
  let total = 0;
  track.points.forEach((p, i) => {
    if (i === 0) return;
    const km = p.distFromStartKm - track.points[i - 1].distFromStartKm;
    const deg = terrain[i].slopeDeg;
    share[deg >= 40 ? 'from40' : (deg >= 35 ? 'from35' : (deg >= 30 ? 'from30' : 'under30'))] += km;
    total += km;
    if (deg > terrain[steepest].slopeDeg) steepest = i;
  });
  if (!total) return null;
  for (const key of Object.keys(share)) share[key] = Math.round((share[key] / total) * 1000) / 10;
  return { share, maxDeg: Math.round(terrain[steepest].slopeDeg), steepestPoint: track.points[steepest], steepestAspectDeg: terrain[steepest].aspectDeg };
}

/**
 * Berechnet die ganze Tour.
 * @param {object} input
 * @param {any} input.track aus engines/gpx.js
 * @param {string} input.sportType
 * @param {any} input.pace aus paceFor()
 * @param {number} [input.pauseMinutes]
 * @param {string} input.startDate "JJJJ-MM-TT" am Ort der Tour
 * @param {string} input.startClock "HH:MM" am Ort der Tour
 * @param {Array<{ km: number, elevation: number, lat: number, lon: number, forecast: any }>} [input.places] Vorhersagen zu forecastPoints()
 * @param {any} [input.bulletin] amtlicher Lawinenbericht
 * @param {any[] | null} [input.terrain] Ergebnis von terrainAlong() für track.points
 * @param {(lat: number, lon: number, ms: number) => number | null} [input.radarAt] Regenrate in mm/h, soweit bekannt
 * @param {number} [input.nowMs]
 * @param {(celsius: number) => string} [input.formatTemp]
 */
export function computeTour(input) {
  const { track, sportType, pace, pauseMinutes = 0, startDate, startClock, places = [], bulletin = null, terrain = null, nowMs = Date.now(), formatTemp, radarAt } = input;
  const sport = { id: sportType, ...(SPORTS[sportType] || SPORTS.hiking) };
  const isSkitour = sport.category === 'skitour';
  const forecasts = places.map((s) => s.forecast).filter((f) => f?.hourly);
  const main = forecasts[0] || null;
  const offset = main ? main.utc_offset_seconds : -new Date(nowMs).getTimezoneOffset() * 60;
  const lookup = createWeatherLookup(track, places, radarAt);
  const hours = movingHours(track, sportType, pace);
  const topIndex = highestIndex(track);

  /** Ein Durchlauf mit eigener Startzeit; Planer und Startvorschlag nutzen denselben Weg wie die Hauptansicht. */
  const runAt = (startMs) => {
    const points = timePoints(track, hours, startMs, { pauseMinutes, isSkitour });
    const endMs = points[points.length - 1].arrivalMs;
    const checks = [];
    let nextMs = startMs;
    points.forEach((point, i) => {
      if (point.arrivalMs < nextMs && i !== points.length - 1 && i !== topIndex) return;
      checks.push({ point, ms: point.arrivalMs, weather: lookup(point, point.arrivalMs) });
      nextMs = point.arrivalMs + Math.max(10 * MINUTE, (endMs - startMs) / 40);
    });
    const run = { startMs, endMs, points, checks, daylight: daylightOf(main, toLocationDateKey(startMs, offset)), isCovered: checks.every((c) => c.weather) };
    return { ...run, hazards: findHazards(run, { utcOffsetSeconds: offset, formatTemp }) };
  };

  const startMs = parseOpenMeteoTimeMs(`${startDate}T${startClock}`, offset);
  const run = runAt(startMs);
  // Nur ein Bericht, der zur Zeit der Tour gilt, sagt etwas über sie aus
  const report = bulletinForSpan(bulletin, startMs, run.endMs);
  const climbs = findClimbs(track);
  const stops = chooseStops(track, sport.category, climbs).map((stop) => {
    const point = run.points[stop.index];
    const weather = lookup(point, point.arrivalMs);
    const isAfternoon = Number(toLocationClockHM(point.arrivalMs, offset).slice(0, 2)) >= 12;
    return {
      ...stop,
      point,
      ms: point.arrivalMs,
      weather,
      wind: sport.category === 'bike' ? relativeWind(track.points, stop.index, weather) : null,
      avalancheLevel: isSkitour && finite(point.ele) ? ratingAt(report, point.ele, isAfternoon) : null
    };
  });

  const overview = (r) => {
    const w = r.checks.map((c) => c.weather).filter(Boolean);
    if (!r.isCovered) return { startMs: r.startMs, endMs: r.endMs, isCovered: false, level: null };
    const level = worstLevel(r.hazards);
    const hoursPerCheck = (r.endMs - r.startMs) / HOUR / Math.max(1, w.length - 1);
    const stormy = w.find((c) => c.storm.level >= 2);
    const wettest = w.reduce((best, c) => ((c.rate ?? 0) > (best.rate ?? 0) ? c : best));
    const rainMm = Math.round(w.reduce((sum, c, i) => sum + (c.rate ?? 0) * hoursPerCheck * (i === 0 || i === w.length - 1 ? 0.5 : 1), 0) * 10) / 10;
    const middle = stormy || (rainMm >= 0.2 ? wettest : w[Math.floor(w.length / 2)]);
    return {
      startMs: r.startMs, endMs: r.endMs, isCovered: true, level, icon: middle.icon, label: middle.label,
      temp: range(w.map((c) => c.temp)), gusts: range(w.map((c) => c.gusts))?.max ?? null,
      rainMm,
      hazards: r.hazards
    };
  };

  const dates = (main?.daily?.time || []).map((t) => String(t).slice(0, 10));
  const days = dates.map((dateKey) => ({ dateKey, ...overview(runAt(parseOpenMeteoTimeMs(`${dateKey}T${startClock}`, offset))) }));

  return {
    sport,
    track,
    points: run.points,
    checks: run.checks,
    stops,
    climbs,
    startMs,
    endMs: run.endMs,
    utcOffsetSeconds: offset,
    movingHours: hours[hours.length - 1],
    breakMinutes: Math.max(0, Math.round((run.endMs - startMs) / MINUTE - hours[hours.length - 1] * 60)),
    topIndex,
    hasWeather: Boolean(main),
    isCovered: Boolean(main) && run.isCovered,
    hazards: run.hazards,
    daylight: run.daylight,
    days,
    suggestion: main && run.isCovered ? suggestStart({ run, runAt, overview, startDate, offset, nowMs }) : null,
    summary: overview(run),
    uvPeak: range(run.checks.map((c) => c.weather?.uv))?.max ?? null,
    slopes: describeSlopes(track, terrain),
    snowDepthCm: snowDepthOf(places, run),
    fetchedAt: forecasts.length ? Math.min(...forecasts.map((f) => f._fetchedAt).filter(finite)) : null,
    isStale: forecasts.some((f) => f._stale),
    providers: [...new Set(forecasts.map((f) => f._provider?.name || 'Open-Meteo'))],
    weatherAt: (point) => lookup(point, point.arrivalMs)
  };
}

/** Schneehöhe laut Modell am höchsten Vorhersagepunkt zur Startzeit, in Zentimetern. */
function snowDepthOf(places, run) {
  const top = places.filter((s) => s.forecast?.hourly).sort((a, b) => (b.elevation ?? 0) - (a.elevation ?? 0))[0];
  const depth = top ? createReader(top.forecast)(run.startMs)?.snowDepthM : null;
  return finite(depth) ? Math.round(depth * 100) : null;
}

/** Hinweise zu Boden und Ausrüstung aus den Werten der Vorhersage, ohne den Zustand des Weges zu behaupten. */
export function describeGround(tour, places, nowMs = Date.now()) {
  if (!tour.isCovered) return [];
  const notes = [];
  const start = places.find((p) => p.forecast)?.forecast;
  const past = tour.startMs - nowMs < 24 * HOUR ? sumPast24h(start, 'precipitation', nowMs) : null;
  const { temp, rainMm } = tour.summary;
  if (tour.snowDepthCm >= 1) notes.push(`Am höchsten Punkt liegen laut Modell etwa ${formatNumber(tour.snowDepthCm)} cm Schnee.`);
  if (past >= 1) notes.push(`In den letzten 24 Stunden fielen am Start laut Modell ${formatNumber(past, past < 10 ? 1 : 0)} mm Niederschlag. Der Boden kann nass und rutschig sein.`);
  if (temp.min <= 0 && (past >= 0.5 || rainMm >= 0.5)) notes.push('Frost und Nässe treffen zusammen: Glätte ist möglich.');
  if (tour.sport.id === 'e_bike' && temp.min < 5) notes.push('Kälte verringert die Reichweite des Akkus.');
  return notes;
}

const AVOIDED = {
  storm: 'Gewitter', ice: 'gefrierenden Regen', wind: 'starke Böen', rain: 'kräftigen Niederschlag', cold: 'strenge Kälte',
  heat: 'starke Hitze', fog: 'Nebel', dark: 'die Ankunft im Dunkeln', dawn: 'den Start im Dunkeln'
};

/** Bessere Startzeit am selben Tag, wenn sie eine Gefahr oder deutlich Niederschlag vermeidet; sonst null. */
function suggestStart({ run, runAt, overview, startDate, offset, nowMs }) {
  const current = overview(run);
  let best = null;
  for (let hour = 5; hour <= 14; hour++) {
    const startMs = parseOpenMeteoTimeMs(`${startDate}T${String(hour).padStart(2, '0')}:00`, offset);
    if (startMs < nowMs - 10 * MINUTE || startMs < (run.daylight.sunriseMs ?? 0) - HOUR) continue;
    const option = overview(runAt(startMs));
    if (!option.isCovered) continue;
    const score = RANK[option.level] * 100 + option.rainMm * 2 + Math.max(0, (option.gusts ?? 0) - 40) * 0.1 + Math.abs(hour - 8) * 0.05;
    if (!best || score < best.score) best = { ...option, score };
  }
  if (!best) return null;
  const isSafer = RANK[best.level] < RANK[current.level];
  const isDrier = best.level === current.level && current.rainMm - best.rainMm >= 1;
  if (!isSafer && !isDrier) return null;
  const avoided = current.hazards.filter((h) => !best.hazards.some((b) => b.id === h.id && b.level === h.level));
  const reason = isSafer && avoided.length
    ? `vermeidet ${AVOIDED[avoided[0].id]}`
    : `${formatNumber(best.rainMm, 1)} statt ${formatNumber(current.rainMm, 1)} mm Niederschlag`;
  return { startMs: best.startMs, clock: toLocationClockHM(best.startMs, offset), reason };
}
