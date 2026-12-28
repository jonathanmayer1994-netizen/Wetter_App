/**
 * BEST WEATHER — Lawinendienste außerhalb der Alpen
 *
 * Norwegen: NVE / Varsom (frei nutzbar, mit Quellenangabe), umgesetzt in das Format von engines/avalanche.js.
 * USA: nur verlinkt (avalancheRegions.js), weil avalanche.org für seine Daten keine Lizenz nennt.
 * Kein oder ein abgelaufener Bericht heißt immer null, nie eine Stufe.
 */

const NVE_BASE = 'https://api01.nve.no/hydrology/forecast/avalanche/v6.3.0/api/AvalancheWarningByCoordinates/Detail';

const ASPECTS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
const NVE_PROBLEMS = [
  { ids: [3, 5, 7], id: 'new_snow', name: 'Neuschnee', icon: '🌨️' },
  { ids: [10], id: 'wind_slab', name: 'Triebschnee', icon: '💨' },
  { ids: [30, 37], id: 'persistent_weak_layers', name: 'Altschnee', icon: '❄️' },
  { ids: [40, 45], id: 'wet_snow', name: 'Nassschnee', icon: '💧' },
  { ids: [50], id: 'gliding_snow', name: 'Gleitschnee', icon: '💧' }
];

const SIZES = { 1: 'klein', 2: 'mittel', 3: 'groß', 4: 'sehr groß', 5: 'extrem groß' };

/** Deutscher Name der europäischen Lawinengröße 1 bis 5, sonst leer. */
export const avalancheSizeText = (value) => {
  const size = parseInt(value, 10);
  return SIZES[size] ? `Lawinengröße ${size} (${SIZES[size]})` : '';
};

/** Zeitpunkt einer Uhrzeit in einer Zeitzone, unabhängig von der des Geräts. */
function zonedTimeToMs(localIso, timeZone) {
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

export function nveUrl(lat, lon, nowMs = Date.now()) {
  const day = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo' }).format(new Date(ms));
  return `${NVE_BASE}/${lat.toFixed(3)}/${lon.toFixed(3)}/2/${day(nowMs)}/${day(nowMs + 2 * 86400000)}`;
}

function nveBulletin(w) {
  const level = Number(w?.DangerLevel);
  if (!(level >= 1 && level <= 5)) return null;
  const problems = (Array.isArray(w.AvalancheProblems) ? w.AvalancheProblems : []).map((p) => {
    const known = NVE_PROBLEMS.find((k) => k.ids.includes(p.AvalancheProblemTypeId));
    const aspects = ASPECTS.filter((_, i) => String(p.ValidExpositions || '')[i] === '1');
    const lower = [1, 3].includes(p.ExposedHeightFill) ? Number(p.ExposedHeight1) || null : null;
    const upper = p.ExposedHeightFill === 2 ? Number(p.ExposedHeight1) || null : null;
    return {
      id: known?.id || 'problem',
      name: known?.name || String(p.AvalancheProblemTypeName || 'Lawinenproblem'),
      icon: known?.icon || '⚠️',
      level: null,
      aspects,
      elevationLower: lower,
      elevationUpper: upper,
      elevationText: (lower && `über ${lower.toLocaleString('de-DE')} m`) || (upper && `unter ${upper.toLocaleString('de-DE')} m`) || '',
      size: avalancheSizeText(p.DestructiveSizeExtId),
      frequency: '',
      stability: '',
      text: String(p.TriggerSenitivityPropagationDestuctiveSizeText || p.AvalTriggerSensitivityName || '').trim()
    };
  });
  return {
    agency: 'Snøskredvarslingen i Norge, www.varsom.no',
    link: 'https://www.varsom.no/en/avalanches/avalanche-warnings/',
    // Nur MainText und die Texte zu den Problemen sind englisch, die längeren norwegisch
    lang: 'en',
    bulletinID: String(w.RegId || ''),
    publishedMs: zonedTimeToMs(w.PublishTime, 'Europe/Oslo') || null,
    validStartMs: zonedTimeToMs(w.ValidFrom, 'Europe/Oslo'),
    validEndMs: zonedTimeToMs(w.ValidTo, 'Europe/Oslo'),
    dangerLevel: level,
    morningDangerLevel: level,
    afternoonDangerLevel: level,
    ratings: [{ level, period: 'all_day', lower: null, upper: null, text: '' }],
    criticalElevation: null,
    criticalText: '',
    criticalAspects: ASPECTS.filter((a) => problems.some((p) => p.aspects.includes(a))),
    problems,
    tendency: null,
    tendencyText: '',
    headline: String(w.MainText || '').trim(),
    activityText: '',
    snowpackText: ''
  };
}

export function parseNveWarnings(data, nowMs = Date.now()) {
  const list = (Array.isArray(data) ? data : []).map(nveBulletin)
    .filter((b) => b && b.validEndMs >= nowMs)
    .sort((a, b) => a.validStartMs - b.validStartMs);
  return list.length ? { ...list[0], upcoming: list[1] || null } : null;
}
