/**
 * BEST WEATHER — Avalanche services outside the Alps
 *
 * Norway: NVE / Varsom (free to use, credit required). USA: avalanche.org map layer of the
 * National Avalanche Center. Both are converted into the bulletin format of microEngine.js.
 * No forecast or an expired one always means null, never a level.
 */

import { pointInGeoJsonGeom } from './geo/terrain.js';

const NVE_BASE = 'https://api01.nve.no/hydrology/forecast/avalanche/v6.3.0/api/AvalancheWarningByCoordinates/Detail';
const US_MAP_LAYER = 'https://api.avalanche.org/v2/public/products/map-layer';

const ASPECTS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
const NVE_PROBLEMS = [
  { ids: [3, 5, 7], id: 'new_snow', name: 'Neuschnee', icon: '🌨️' },
  { ids: [10], id: 'wind_slab', name: 'Triebschnee', icon: '💨' },
  { ids: [30, 37], id: 'persistent_weak_layers', name: 'Altschnee', icon: '❄️' },
  { ids: [40, 45], id: 'wet_snow', name: 'Nassschnee', icon: '💧' },
  { ids: [50], id: 'gliding_snow', name: 'Gleitschnee', icon: '💧' }
];

/** Milliseconds of a local clock time in a time zone, independent of the device zone. */
export function zonedTimeToMs(localIso, timeZone) {
  const naive = Date.parse(`${String(localIso).slice(0, 19)}Z`);
  if (!Number.isFinite(naive)) return NaN;
  const offsetAt = (ms) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
    }).formatToParts(new Date(ms));
    const get = (type) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - ms;
  };
  const guess = naive - offsetAt(naive);
  return naive - offsetAt(guess);
}

export const isInNorwayBox = (lat, lon) => lat >= 57.9 && lat <= 81 && lon >= 4 && lon <= 31.5;
export const isInUsAvalancheBox = (lat, lon) => lat >= 32 && lat <= 72 && lon >= -170 && lon <= -66;

export function nveUrl(lat, lon, nowMs = Date.now()) {
  const day = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo' }).format(new Date(ms));
  return `${NVE_BASE}/${lat.toFixed(4)}/${lon.toFixed(4)}/2/${day(nowMs)}/${day(nowMs + 2 * 86400000)}`;
}

function nveBulletin(w) {
  const level = Number(w?.DangerLevel);
  if (!(level >= 1 && level <= 5)) return null;
  const problems = (Array.isArray(w.AvalancheProblems) ? w.AvalancheProblems : []).map((p) => {
    const known = NVE_PROBLEMS.find((k) => k.ids.includes(p.AvalancheProblemTypeId));
    const aspects = ASPECTS.filter((_, i) => String(p.ValidExpositions || '')[i] === '1');
    const from = [1, 3].includes(p.ExposedHeightFill) ? Number(p.ExposedHeight1) || null : null;
    return {
      id: known?.id || 'problem',
      name: known?.name || String(p.AvalancheProblemTypeName || 'Lawinenproblem'),
      icon: known?.icon || '⚠️',
      aspects,
      elevationLower: from,
      elevationUpper: p.ExposedHeightFill === 2 ? Number(p.ExposedHeight1) || null : null,
      avalancheSize: Number(p.DestructiveSizeExtId) || null,
      frequencyLabel: '',
      stabilityLabel: '',
      desc: String(p.TriggerSenitivityPropagationDestuctiveSizeText || p.AvalancheProblemTypeName || '').trim(),
      trigger: String(p.AvalTriggerSensitivityName || '').trim(),
      size: String(p.DestructiveSizeExtName || '').trim()
    };
  });
  const lows = problems.map((p) => p.elevationLower).filter(Boolean);
  return {
    agency: 'Snøskredvarslingen i Norge, www.varsom.no',
    link: 'https://www.varsom.no/en/avalanches/avalanche-warnings/',
    bulletinID: String(w.RegId || ''),
    validStartMs: zonedTimeToMs(w.ValidFrom, 'Europe/Oslo'),
    validEndMs: zonedTimeToMs(w.ValidTo, 'Europe/Oslo'),
    dangerLevel: level,
    morningDangerLevel: level,
    afternoonDangerLevel: level,
    ratings: [{ level, period: 'all_day', lower: null, upper: null }],
    tendency: null,
    criticalElevation: lows.length ? Math.min(...lows) : null,
    criticalAspects: ASPECTS.filter((a) => problems.some((p) => p.aspects.includes(a))),
    problems,
    snowpackText: String(w.MainText || '').trim(),
    weatherText: '',
    highlights: ''
  };
}

export function parseNveWarnings(data, nowMs = Date.now()) {
  const list = (Array.isArray(data) ? data : []).map(nveBulletin)
    .filter((b) => b && b.validEndMs >= nowMs)
    .sort((a, b) => a.validStartMs - b.validStartMs);
  return list.length ? { ...list[0], upcoming: list[1] || null } : null;
}

export const US_AVALANCHE_URL = US_MAP_LAYER;

export function parseUsMapLayer(geojson, lat, lon, nowMs = Date.now()) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const hit = features.find((f) => pointInGeoJsonGeom(lon, lat, f.geometry));
  const p = hit?.properties;
  const level = Number(p?.danger_level);
  if (!(level >= 1 && level <= 5) || p.off_season) return null;
  const start = zonedTimeToMs(p.start_date, p.timezone);
  const end = zonedTimeToMs(p.end_date, p.timezone);
  if (!Number.isFinite(start) || !(end >= nowMs)) return null;
  return {
    agency: `${p.center} (avalanche.org)`,
    link: /^https:\/\//.test(String(p.link)) ? p.link : 'https://avalanche.org/',
    bulletinID: String(hit.id || ''),
    validStartMs: start,
    validEndMs: end,
    dangerLevel: level,
    morningDangerLevel: level,
    afternoonDangerLevel: level,
    ratings: [{ level, period: 'all_day', lower: null, upper: null }],
    tendency: null,
    criticalElevation: null,
    criticalAspects: [],
    problems: [],
    snowpackText: String(p.travel_advice || '').trim(),
    weatherText: '',
    highlights: '',
    upcoming: null
  };
}
