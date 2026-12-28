/**
 * BEST WEATHER — Lawinen und Schnee
 *
 * Gefahrenstufen, Gefahrenstellen und Texte kommen unverändert aus dem amtlichen Bericht. Ohne Bericht gibt es
 * keine Stufe. Schneehöhen sind Messungen mit Namen und Höhe der Station, Neuschnee ist als Vorhersage benannt.
 * Schneequalität, Schneedichte und Firnzeiten lassen sich aus der Lufttemperatur nicht ableiten und fehlen deshalb.
 */

import { resilientFetch } from '../httpClient.js';
import {
  alpineDateParts, avalancheServiceLink, bulletinForSpan, bulletinUrlsForRegion, candidateRegionsForPoint,
  findBulletinsForRegion, isRegionActive, microRegionUrl
} from '../core/avalancheRegions.js';
import { avalancheSizeText, isInNorwayBox, nveUrl, parseNveWarnings } from '../core/avalancheServices.js';
import { calculateHaversineDistanceKm } from '../core/domUtils.js';
import { sumPast24h } from '../core/forecast.js';
import { pointInGeoJsonGeom } from '../core/geo/terrain.js';
import { isInSwitzerland, loadAlbinaStations, loadMeteoSwissLayer, loadTawesStations } from '../core/measurements.js';
import { sumNextHours } from '../core/metrics.js';
import { currentHourIndex } from '../core/nowcastEngine.js';
import { parseOpenMeteoTimeMs, shortDate, toLocationClockHM, toLocationDateKey } from '../core/timeUtils.js';
import { getEawsScaleMeta } from './avalancheMeta.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const LEVELS = { low: 1, moderate: 2, considerable: 3, high: 4, very_high: 5 };
const ASPECTS_DE = { N: 'N', NE: 'NO', E: 'O', SE: 'SO', S: 'S', SW: 'SW', W: 'W', NW: 'NW' };
const COMPASS = Object.values(ASPECTS_DE);
const PROBLEMS = {
  new_snow: ['Neuschnee', '🌨️'],
  wind_slab: ['Triebschnee', '💨'],
  persistent_weak_layers: ['Altschnee', '❄️'],
  wet_snow: ['Nassschnee', '💧'],
  gliding_snow: ['Gleitschnee', '💧'],
  favourable_situation: ['Günstige Situation', '✅']
};
const FREQUENCIES = { few: 'wenige Gefahrenstellen', some: 'einige Gefahrenstellen', many: 'viele Gefahrenstellen' };
const STABILITIES = { very_poor: 'Stabilität sehr schlecht', poor: 'Stabilität schlecht', fair: 'Stabilität mittel', good: 'Stabilität gut' };
const TENDENCIES = { decreasing: 'abnehmend', steady: 'gleichbleibend', increasing: 'zunehmend' };

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const metres = (m) => `${m.toLocaleString('de-DE')} m`;
const sortAspects = (list) => COMPASS.filter((a) => list.includes(a));
const maxOrNull = (list) => (list.length ? Math.max(...list) : null);

const plainText = (value) => String(value || '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Höhengrenze eines Berichts. Die Waldgrenze ist eine Angabe ohne Meterzahl und bekommt auch keine. */
function readBand(elevation) {
  const read = (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (String(value).startsWith('treeline')) return 'treeline';
    const m = parseInt(value, 10);
    return Number.isFinite(m) ? m : null;
  };
  const lower = read(elevation?.lowerBound);
  const upper = read(elevation?.upperBound);
  const name = (bound) => (bound === 'treeline' ? 'der Waldgrenze' : metres(bound));
  let text = '';
  if (lower !== null && upper !== null) text = `zwischen ${name(lower)} und ${name(upper)}`;
  else if (lower !== null) text = `über ${name(lower)}`;
  else if (upper !== null) text = `unter ${name(upper)}`;
  return { lower: finite(lower) ? lower : null, upper: finite(upper) ? upper : null, text };
}

/**
 * Ein Bericht im europäischen Format CAAMLv6. Gibt null zurück, wenn er abgelaufen ist oder keine Gefahrenstufe
 * nennt ("no_rating", "no_snow").
 */
export function parseCaamlBulletin(raw, { agency, link, nowMs = Date.now() }) {
  const validStartMs = Date.parse(raw?.validTime?.startTime);
  const validEndMs = Date.parse(raw?.validTime?.endTime);
  if (!Number.isFinite(validStartMs) || !Number.isFinite(validEndMs) || validEndMs < nowMs) return null;

  const ratings = (Array.isArray(raw.dangerRatings) ? raw.dangerRatings : []).filter((r) => LEVELS[r?.mainValue]).map((r) => ({
    level: LEVELS[r.mainValue],
    period: ['earlier', 'later'].includes(r.validTimePeriod) ? r.validTimePeriod : 'all_day',
    ...readBand(r.elevation)
  }));
  if (!ratings.length) return null;
  const levelIn = (period) => maxOrNull(ratings.filter((r) => r.period === 'all_day' || r.period === period).map((r) => r.level));
  const dangerLevel = Math.max(...ratings.map((r) => r.level));
  const highest = ratings.find((r) => r.level === dangerLevel && r.text) || null;

  const problems = (Array.isArray(raw.avalancheProblems) ? raw.avalancheProblems : []).map((p) => {
    const [name, icon] = PROBLEMS[p.problemType] || ['Lawinenproblem', '⚠️'];
    const band = readBand(p.elevation);
    return {
      id: p.problemType || 'problem',
      name,
      icon,
      level: LEVELS[p.dangerRatingValue] || null,
      aspects: sortAspects((Array.isArray(p.aspects) ? p.aspects : []).map((a) => ASPECTS_DE[a])),
      elevationLower: band.lower,
      elevationUpper: band.upper,
      elevationText: band.text,
      size: avalancheSizeText(p.avalancheSize),
      frequency: FREQUENCIES[p.frequency] || '',
      stability: STABILITIES[p.snowpackStability] || STABILITIES[p.stability] || '',
      text: plainText(p.comment)
    };
  });

  const tendency = Array.isArray(raw.tendency) ? raw.tendency[0] : null;
  return {
    agency,
    link,
    lang: raw.lang || 'de',
    bulletinID: raw.bulletinID || '',
    publishedMs: Date.parse(raw.publicationTime) || null,
    validStartMs,
    validEndMs,
    dangerLevel,
    morningDangerLevel: levelIn('earlier'),
    afternoonDangerLevel: levelIn('later'),
    ratings,
    criticalElevation: highest?.lower ?? null,
    criticalText: highest?.text || '',
    criticalAspects: sortAspects(problems.filter((p) => p.id !== 'favourable_situation').flatMap((p) => p.aspects)),
    problems,
    tendency: TENDENCIES[tendency?.tendencyType] || null,
    tendencyText: plainText(tendency?.highlights),
    headline: plainText(raw.avalancheActivity?.highlights),
    activityText: plainText(raw.avalancheActivity?.comment),
    snowpackText: plainText(raw.snowpackStructure?.comment)
  };
}

/** Der gerade gültige Bericht; der schon veröffentlichte nächste hängt als `upcoming` daran. */
function currentAndNext(reports, nowMs) {
  const sorted = reports.filter(Boolean).sort((a, b) => a.validStartMs - b.validStartMs);
  const current = sorted.find((b) => b.validStartMs <= nowMs) || sorted[0];
  if (!current) return null;
  const upcoming = sorted.find((b) => b.validStartMs > current.validStartMs && b.validEndMs > current.validEndMs) || null;
  return { ...current, upcoming };
}

/**
 * Lädt den amtlichen Lawinenbericht für genau die Warnregion, in der der Punkt liegt, nie den einer Nachbarregion.
 * Ohne gültigen Bericht kommt nur der zuständige Dienst zurück (`{ service }`), außerhalb aller Regionen null.
 */
export async function fetchAvalancheBulletin(lat, lon, /** @type {LoadOptions} */ { signal, forceRefresh = false, nowMs = Date.now() } = {}) {
  const spot = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  let oldest = nowMs;
  const load = (url, options = {}) => resilientFetch(url, {
    ttlMs: HOUR,
    staleTtlMs: 2 * DAY,
    timeoutMs: 8000,
    ...(signal ? { signal } : {}),
    onMeta: ({ fetchedAt }) => { if (options.isReport !== false) oldest = Math.min(oldest, fetchedAt); },
    ...options
  }).catch((err) => {
    if (err?.name === 'AbortError') throw err;
    return null;
  });
  const done = (bulletin) => (bulletin ? { ...bulletin, fetchedAtMs: oldest } : null);

  // Schweiz und Liechtenstein: Das SLF liefert die Regionen gleich mit. Gespeichert wird nur die passende.
  if (lat >= 45.75 && lat <= 47.85 && lon >= 5.9 && lon <= 10.55) {
    const own = await load('https://aws.slf.ch/api/bulletin/caaml/de/geojson', {
      cacheKey: `slf-bulletin|${spot}`,
      forceRefresh,
      transformResponse: (geo) => {
        const hit = (geo?.features || []).find((f) => pointInGeoJsonGeom(lon, lat, f.geometry));
        return { report: hit ? { ...hit.properties, regions: undefined } : null };
      }
    });
    const parsed = own?.report ? parseCaamlBulletin(own.report, {
      agency: 'WSL-Institut für Schnee- und Lawinenforschung SLF', link: 'https://www.slf.ch/de/lawinenbulletin-und-schneesituation/', nowMs
    }) : null;
    if (parsed) return done({ ...parsed, upcoming: null, service: { name: 'SLF', url: parsed.link } });
  }

  const { dateKey } = alpineDateParts(nowMs);
  const located = await Promise.all(candidateRegionsForPoint(lat, lon).map(async (region) => {
    const polygons = await load(microRegionUrl(region.id), {
      cacheKey: `eaws-region|${region.id}|${spot}`,
      ttlMs: 30 * DAY,
      staleTtlMs: 365 * DAY,
      isReport: false,
      transformResponse: (geo) => ({
        matches: (geo?.features || []).filter((f) => f?.properties?.id && pointInGeoJsonGeom(lon, lat, f.geometry))
          .map(({ properties: { id, start_date, end_date } }) => ({ id: String(id), start_date, end_date }))
      })
    });
    return { region, id: polygons?.matches.find((m) => isRegionActive(m, dateKey))?.id };
  }));

  let service = null;
  for (const { region, id } of located) {
    if (!id) continue;
    service ||= { name: region.agency.split(' / ').pop(), url: region.link };
    const files = await Promise.all(bulletinUrlsForRegion(region, nowMs).map((url) => load(url, { forceRefresh, timeoutMs: 5000 })));
    const reports = files.flatMap((data) => findBulletinsForRegion(data, id))
      .map((raw) => parseCaamlBulletin(raw, { agency: region.agency, link: region.link, nowMs }));
    const bulletin = currentAndNext(reports, nowMs);
    if (bulletin) return done({ ...bulletin, microRegionId: id, service });
  }

  if (isInNorwayBox(lat, lon)) return done(parseNveWarnings(await load(nveUrl(lat, lon, nowMs), { forceRefresh }), nowMs));
  return service && { service };
}

/** Amtliche Angaben für einen Zeitraum; ohne passenden Bericht nur der Verweis auf den zuständigen Dienst. */
export function buildAvalancheReport({ lat, lon, bulletin, startMs = Date.now(), endMs = startMs + 1 }) {
  const report = bulletinForSpan(bulletin, startMs, endMs);
  const meta = getEawsScaleMeta(report?.dangerLevel);
  return {
    isOfficialBulletin: Boolean(report),
    dangerLevel: meta.level,
    dangerLabel: meta.label,
    dangerTitle: meta.level ? `${meta.level} – ${meta.label}` : 'Kein amtlicher Bericht',
    dangerColor: meta.color,
    dangerTextColor: meta.textColor,
    morningDangerLevel: report?.morningDangerLevel ?? null,
    afternoonDangerLevel: report?.afternoonDangerLevel ?? null,
    ratings: report?.ratings || [],
    criticalElevation: report?.criticalElevation ?? null,
    criticalText: report?.criticalText || '',
    criticalAspects: report?.criticalAspects || [],
    problems: report?.problems || [],
    tendency: report?.tendency || null,
    tendencyText: report?.tendencyText || '',
    headline: report?.headline || '',
    activityText: report?.activityText || '',
    snowpackText: report?.snowpackText || '',
    lang: report?.lang || 'de',
    agency: report?.agency || '',
    officialLink: report?.link || '',
    publishedMs: report?.publishedMs ?? null,
    validStartMs: report?.validStartMs ?? null,
    validEndMs: report?.validEndMs ?? null,
    fetchedAtMs: report ? bulletin.fetchedAtMs ?? null : null,
    serviceLink: bulletin?.service || avalancheServiceLink(lat, lon)
  };
}

/** Herkunft und Gültigkeit in einem Satz, dazu der Haftungshinweis. */
export function describeValidity(report, utcOffsetSeconds = 0) {
  if (!report?.isOfficialBulletin) return 'Für diesen Tag und Ort liegt kein amtlicher Bericht vor. Die App schätzt keine Gefahrenstufe.';
  const stamp = (ms) => `${shortDate(toLocationDateKey(ms, utcOffsetSeconds))}, ${toLocationClockHM(ms, utcOffsetSeconds)} Uhr`;
  const parts = [`Amtlicher Bericht von ${report.agency}`, `gültig bis ${stamp(report.validEndMs)}`];
  if (finite(report.fetchedAtMs)) parts.push(`abgerufen ${stamp(report.fetchedAtMs)}`);
  return `${parts.join(', ')}. Ersetzt keine Beurteilung vor Ort.`;
}

/** Amtliche Stufen je Kalendertag, nur für Tage mit Bericht. */
export function officialDays(bulletin, dateKeys, utcOffsetSeconds = 0) {
  return dateKeys.map((dateKey) => {
    const startMs = parseOpenMeteoTimeMs(dateKey, utcOffsetSeconds);
    const report = bulletinForSpan(bulletin, startMs, startMs + DAY);
    return report && {
      dateKey, level: report.dangerLevel, morningLevel: report.morningDangerLevel, afternoonLevel: report.afternoonDangerLevel
    };
  }).filter(Boolean);
}

const STATION_RADIUS_KM = 40;
/** So weit darf eine Station höchstens von der Zielhöhe entfernt liegen, um für sie zu stehen. */
const STATION_HEIGHT_DIFF_M = 700;

/** Gestörte Stationen melden Ersatzwerte wie 99999. */
const depthOf = (v) => (finite(v) && v >= 0 && v <= 800 ? Math.round(v) : null);
const changeOf = (v) => (finite(v) && Math.abs(v) <= 300 ? Math.round(v) : null);

/** Die Lawinenwarndienste melden, um wie viel sich die Schneehöhe geändert hat. Das ist nicht der Neuschnee. */
async function loadAlbinaSnow(near) {
  return (await loadAlbinaStations()).map((s) => near(s, {
    name: s.name, network: s.operator || 'Lawinenwarndienst', url: 'https://avalanche.report/',
    depthCm: depthOf(s.HS), change24Cm: changeOf(s.HSD24), change72Cm: changeOf(s.HSD72)
  }));
}

async function loadTawesSnow(near) {
  const stations = (await loadTawesStations()).map((s) => near(s, { id: s.id, name: s.name, network: 'GeoSphere Austria', url: 'https://www.geosphere.at/' }))
    .filter((s) => s.distanceKm <= STATION_RADIUS_KM).sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 20);
  if (!stations.length) return [];
  const data = await resilientFetch(`https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min?parameters=SCHNEE&station_ids=${stations.map((s) => s.id).join(',')}`, {
    ttlMs: HOUR, timeoutMs: 6000
  });
  return (data?.features || []).map((f) => {
    const station = stations.find((s) => s.id === String(f.properties?.station));
    const depth = f.properties?.parameters?.SCHNEE?.data?.[0];
    return station ? { ...station, depthCm: depthOf(depth) } : null;
  }).filter(Boolean);
}

async function loadSwissSnow(near) {
  const [depth, fresh1, fresh3] = await Promise.all([
    loadMeteoSwissLayer('gesamtschnee-1d', 3 * HOUR),
    loadMeteoSwissLayer('neuschnee-1d', 3 * HOUR).catch(() => []),
    loadMeteoSwissLayer('neuschnee-3d', 3 * HOUR).catch(() => [])
  ]);
  const valueOf = (list, id) => {
    const cm = changeOf(list.find((s) => s.id === id)?.value);
    return cm === null || cm < 0 ? null : cm;
  };
  return depth.map((s) => near(s, {
    name: s.name, network: 'MeteoSchweiz und SLF', url: 'https://www.meteoschweiz.admin.ch/',
    depthCm: depthOf(s.value), fresh24Cm: valueOf(fresh1, s.id), fresh72Cm: valueOf(fresh3, s.id)
  }));
}

/**
 * Gemessene Schneehöhen im Umkreis, die passendsten zuerst: 100 m Höhenunterschied zählen wie 3 km Entfernung.
 * `top` steht für die Zielhöhe und bleibt ohne Station in ähnlicher Höhe leer. `valley` ist die nächste Station,
 * die deutlich tiefer liegt.
 */
export async function fetchSnowStations(lat, lon, { topElevation, limit = 3 }) {
  if (lat < 45.3 || lat > 48.2 || lon < 5.8 || lon > 16.6) return null;
  const near = (station, facts) => ({
    fresh24Cm: null,
    fresh72Cm: null,
    change24Cm: null,
    change72Cm: null,
    ...facts,
    elevation: Math.round(station.elevation),
    distanceKm: Math.round(calculateHaversineDistanceKm(lat, lon, station.lat, station.lon) * 10) / 10
  });
  const tasks = [];
  if (lat >= 45.4 && lat <= 47.9 && lon >= 9.5 && lon <= 13.5) tasks.push(loadAlbinaSnow(near));
  if (lat >= 46.2 && lon >= 9.3) tasks.push(loadTawesSnow(near));
  if (isInSwitzerland(lat, lon)) tasks.push(loadSwissSnow(near));
  const measured = (await Promise.all(tasks.map((task) => task.catch((err) => {
    console.warn('Schneestationen nicht erreichbar:', err?.message || err);
    return [];
  })))).flat().filter((s) => s.distanceKm <= STATION_RADIUS_KM && finite(s.elevation) && s.depthCm !== null);
  if (!measured.length) return null;

  const cost = (s) => s.distanceKm + Math.abs(s.elevation - topElevation) * 0.03;
  const best = [...measured].sort((a, b) => cost(a) - cost(b));
  const top = best.find((s) => Math.abs(s.elevation - topElevation) <= STATION_HEIGHT_DIFF_M) || null;
  const valley = measured.filter((s) => s !== top && s.elevation <= Math.min(topElevation, top?.elevation ?? Infinity) - 500 && s.distanceKm <= 25)
    .sort((a, b) => a.distanceKm - b.distanceKm)[0] || null;
  return { top, valley, stations: best.slice(0, limit) };
}

/**
 * Schnee laut Vorhersage und Messung. `past24hCm` und `next24hCm` sind Modellwerte und bleiben getrennt,
 * damit Schnee vom Abend nicht schon morgens als gefallen gilt.
 */
export function buildSnowReport({ forecast, stations = null, bulletin = null, nowMs = Date.now() }) {
  const daily = forecast?.daily;
  const offset = forecast?.utc_offset_seconds || 0;
  const dateKeys = (daily?.time || []).map((t) => String(t).slice(0, 10));
  const official = officialDays(bulletin, dateKeys, offset);
  const hour = currentHourIndex(forecast, nowMs);
  return {
    stations: stations?.stations || [],
    top: stations?.top || null,
    valley: stations?.valley || null,
    past24hCm: sumPast24h(forecast, 'snowfall', nowMs),
    next24hCm: hour < 0 ? null : sumNextHours(forecast.hourly.snowfall, hour, 24),
    days: dateKeys.map((dateKey, i) => ({
      dateKey,
      snowCm: finite(daily.snowfall_sum?.[i]) ? daily.snowfall_sum[i] : null,
      official: official.find((d) => d.dateKey === dateKey) || null
    }))
  };
}
