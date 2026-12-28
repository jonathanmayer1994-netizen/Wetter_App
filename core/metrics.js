/**
 * BEST WEATHER — Kennzahlen für Kacheln, Detailfenster und Tagesansicht
 *
 * Reine Berechnungen aus den Werten der Vorhersage. Fehlt ein Wert, bleibt das Ergebnis null;
 * die Anzeige macht daraus einen Strich.
 */

import { getSunTimes } from './solarEngine.js';
import { locationTimeMs } from './timeUtils.js';

const HOUR = 60 * 60 * 1000;
export const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Zahl in deutscher Schreibweise oder „–“. */
export function formatNumber(value, digits = 0) {
  return finite(value) ? value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '–';
}

/** Luftdruck wie auf Wetterkarten ohne Tausenderpunkt: "1024" */
export function formatPressure(value, digits = 0) {
  return finite(value) ? value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }) : '–';
}

/** Höhe über dem Meer: "1.234 m", leer bei unbekannter Höhe. */
export const formatHeight = (meters) => (finite(meters) ? `${formatNumber(meters)} m` : '');

/** "Kempten (Allgäu), 674 m" */
export const placeWithHeight = (place) => [place.name, formatHeight(place.elevation)].filter(Boolean).join(', ');

// --- UV ------------------------------------------------------------------------------------------

const UV_LEVELS = [
  { from: 11, label: 'Extrem', color: 'var(--scale-6)', protection: 2 },
  { from: 8, label: 'Sehr hoch', color: 'var(--scale-5)', protection: 2 },
  { from: 6, label: 'Hoch', color: 'var(--scale-4)', protection: 1 },
  { from: 3, label: 'Mittel', color: 'var(--scale-3)', protection: 1 },
  { from: 0, label: 'Niedrig', color: 'var(--scale-1)', protection: 0 }
];
const UV_ADVICE = [
  { short: 'In der Regel ist kein Schutz nötig.', long: 'In der Regel ist kein Schutz nötig.' },
  {
    short: 'Mittags Schatten suchen, Haut schützen.',
    long: 'Schutz ist nötig: mittags Schatten suchen, Kleidung, Hut und Sonnenbrille tragen und unbedeckte Haut mit Sonnencreme schützen.'
  },
  {
    short: 'Mittags möglichst nicht draußen bleiben.',
    long: 'Schutz ist unbedingt nötig: mittags möglichst nicht draußen sein, sonst im Schatten bleiben. Kleidung, Hut, Sonnenbrille und Sonnencreme gehören dazu.'
  }
];

/** Stufen des UV-Index nach WHO, Schutzhinweise nach dem Bundesamt für Strahlenschutz. */
export function describeUv(value) {
  if (!finite(value)) return null;
  const uv = Math.max(0, Math.round(value));
  const level = UV_LEVELS.find((l) => uv >= l.from);
  return { uv, label: level.label, color: level.color, protection: level.protection, advice: UV_ADVICE[level.protection] };
}

// --- Wind ----------------------------------------------------------------------------------------

const COMPASS = [
  ['N', 'Nord'], ['NNO', 'Nordnordost'], ['NO', 'Nordost'], ['ONO', 'Ostnordost'], ['O', 'Ost'], ['OSO', 'Ostsüdost'], ['SO', 'Südost'],
  ['SSO', 'Südsüdost'], ['S', 'Süd'], ['SSW', 'Südsüdwest'], ['SW', 'Südwest'], ['WSW', 'Westsüdwest'], ['W', 'West'], ['WNW', 'Westnordwest'],
  ['NW', 'Nordwest'], ['NNW', 'Nordnordwest']
];

/** Himmelsrichtung, aus der der Wind kommt. */
export function describeDirection(deg) {
  if (!finite(deg)) return null;
  const [code, name] = COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
  return { deg: Math.round(((deg % 360) + 360) % 360), code, name };
}

/** Mittlere Richtung; Gradzahlen dürfen nicht einfach gemittelt werden (350° und 10° ergeben 0°). */
export function meanDirection(degrees) {
  const known = (degrees || []).filter(finite).map((d) => (d * Math.PI) / 180);
  if (!known.length) return null;
  const x = known.reduce((sum, r) => sum + Math.cos(r), 0);
  const y = known.reduce((sum, r) => sum + Math.sin(r), 0);
  // Heben sich die Richtungen auf, gibt es keine vorherrschende
  if (Math.hypot(x, y) / known.length < 0.2) return null;
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

/** @type {Array<[number, string, string]>} */
const BEAUFORT = [
  [0, 'Windstille', 'Rauch steigt senkrecht auf.'],
  [1, 'Leiser Zug', 'Rauch zeigt die Windrichtung an.'],
  [6, 'Leichte Brise', 'Der Wind ist im Gesicht spürbar, Blätter rascheln.'],
  [12, 'Schwache Brise', 'Blätter und dünne Zweige bewegen sich.'],
  [20, 'Mäßige Brise', 'Zweige bewegen sich, loses Papier fliegt auf.'],
  [29, 'Frische Brise', 'Kleine Laubbäume schwanken.'],
  [39, 'Starker Wind', 'Dicke Äste bewegen sich, Regenschirme sind schwer zu halten.'],
  [50, 'Steifer Wind', 'Bäume schwanken, das Gehen gegen den Wind ist mühsam.'],
  [62, 'Stürmischer Wind', 'Zweige brechen ab, das Gehen fällt schwer.'],
  [75, 'Sturm', 'Äste brechen, Ziegel können sich lösen.'],
  [89, 'Schwerer Sturm', 'Bäume können entwurzelt werden.'],
  [103, 'Orkanartiger Sturm', 'Verbreitet schwere Sturmschäden.'],
  [118, 'Orkan', 'Schwerste Schäden.']
];

/** Windstärke nach Beaufort aus dem mittleren Wind in km/h. */
export function describeBeaufort(kmh) {
  if (!finite(kmh)) return null;
  const speed = Math.max(0, Math.round(kmh));
  const force = BEAUFORT.filter(([from]) => speed >= from).length - 1;
  return { force, label: BEAUFORT[force][1], effect: BEAUFORT[force][2] };
}

// --- Feuchte -------------------------------------------------------------------------------------

/** Feuchte, Taupunkt und was beides bedeutet. */
export function describeHumidity({ temperature, humidity, dewPoint }) {
  const rh = finite(humidity) ? Math.max(0, Math.min(100, Math.round(humidity))) : null;
  const spread = finite(temperature) && finite(dewPoint) ? Math.max(0, Math.round((temperature - dewPoint) * 10) / 10) : null;
  let text = '';
  if (spread !== null && spread <= 1) text = 'Die Luft ist fast gesättigt: Nebel oder Tau sind möglich';
  else if (finite(dewPoint) && dewPoint >= 20) text = 'Sehr schwül: Schweiß verdunstet kaum';
  else if (finite(dewPoint) && dewPoint >= 16) text = 'Schwül: Der Taupunkt liegt über 16 °C';
  else if (rh !== null && rh < 30) text = 'Trockene Luft';
  else if (rh !== null) text = rh >= 85 ? 'Feuchte Luft' : 'Weder schwül noch besonders trocken';
  return { rh, dewPoint: finite(dewPoint) ? dewPoint : null, spread, text };
}

// --- Luftdruck -----------------------------------------------------------------------------------

/**
 * Änderung des Luftdrucks auf Meereshöhe in den letzten drei Stunden.
 * @returns {{ delta: number, arrow: string, label: string, text: string } | null}
 */
export function describePressureTrend(forecast, nowMs = Date.now()) {
  const offset = forecast?.utc_offset_seconds;
  const past = forecast?._past;
  const known = new Map();
  for (const series of [past, forecast?.hourly]) {
    (series?.time || []).forEach((t, i) => {
      if (finite(series.pressure_msl?.[i])) known.set(locationTimeMs(t, offset), series.pressure_msl[i]);
    });
  }
  const hour = Math.round(nowMs / HOUR) * HOUR;
  const now = known.get(hour);
  const before = known.get(hour - 3 * HOUR);
  if (!finite(now) || !finite(before)) return null;
  const delta = Math.round((now - before) * 10) / 10;
  const result = (arrow, label, text) => ({ delta, arrow, label, text });
  if (delta <= -3) return result('↓', 'fällt stark', 'Stark fallender Luftdruck kündigt oft Wind und schlechteres Wetter an.');
  if (delta < -0.8) return result('↓', 'fällt', 'Fallender Luftdruck kündigt oft mehr Wolken oder Regen an.');
  if (delta >= 3) return result('↑', 'steigt stark', 'Stark steigender Luftdruck folgt oft auf eine durchgezogene Front.');
  if (delta > 0.8) return result('↑', 'steigt', 'Steigender Luftdruck bringt oft ruhigeres Wetter.');
  return result('→', 'gleichbleibend', 'Der Luftdruck ändert sich kaum.');
}

// --- Niederschlag ----------------------------------------------------------------------------------

/**
 * Summe der nächsten Stunden nach `index`; null, wenn mehr als ein Sechstel der Stunden fehlt.
 * Open-Meteo stempelt Mengen mit dem Ende der Stunde.
 */
export function sumNextHours(series, index, hours = 24) {
  const values = (series || []).slice(index + 1, index + 1 + hours).filter(finite);
  return values.length >= hours * (5 / 6) ? Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10 : null;
}

// --- Sonne und Mond ----------------------------------------------------------------------------------

const clockOf = (iso) => (iso ? String(iso).slice(11, 16) : '–');

/** Stand der Sonne zwischen Auf- und Untergang, 0 bis 1. */
export function describeSun(daily, dayIndex, utcOffsetSeconds, nowMs = Date.now()) {
  const rise = daily?.sunrise?.[dayIndex];
  const set = daily?.sunset?.[dayIndex];
  if (!rise || !set) return null;
  const riseMs = locationTimeMs(rise, utcOffsetSeconds);
  const setMs = locationTimeMs(set, utcOffsetSeconds);
  if (!(setMs > riseMs)) return null;
  const progress = Math.max(0, Math.min(1, (nowMs - riseMs) / (setMs - riseMs)));
  return { sunrise: clockOf(rise), sunset: clockOf(set), isUp: nowMs >= riseMs && nowMs <= setMs, progress, daylightHours: (setMs - riseMs) / HOUR };
}

/** Bürgerliche Dämmerung (Sonne bis 6° unter dem Horizont); in den Polargebieten kann sie fehlen. */
export function getCivilTwilight(dateKey, lat, lon, utcOffsetSeconds) {
  const { sunriseIso, sunsetIso } = getSunTimes(dateKey, lat, lon, utcOffsetSeconds, 96);
  return { dawn: clockOf(sunriseIso), dusk: clockOf(sunsetIso) };
}

/** "9 h 32 min" */
export function formatDuration(hours) {
  if (!finite(hours)) return '–';
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Mondphase und beleuchteter Anteil (Meeus, Kapitel 48; auf etwa 1 % genau). */
export function describeMoon(ms) {
  const T = (ms / 86400000 + 2440587.5 - 2451545) / 36525;
  const rad = Math.PI / 180;
  const D = (297.8501921 + 445267.1114034 * T) * rad;
  const M = (357.5291092 + 35999.0502909 * T) * rad;
  const Mm = (134.9633964 + 477198.8675055 * T) * rad;
  const elongation = D / rad + 6.289 * Math.sin(Mm) - 2.1 * Math.sin(M) + 1.274 * Math.sin(2 * D - Mm) + 0.658 * Math.sin(2 * D) + 0.214 * Math.sin(2 * Mm) + 0.11 * Math.sin(D);
  const phase = (((elongation % 360) + 360) % 360) / 360;
  const illumination = Math.round(((1 - Math.cos(2 * Math.PI * phase)) / 2) * 100);
  /** @type {Array<[number, string, string]>} */
  const names = [
    [0.033, 'Neumond', '🌑'], [0.217, 'Zunehmende Sichel', '🌒'], [0.283, 'Erstes Viertel', '🌓'], [0.467, 'Zunehmender Mond', '🌔'],
    [0.533, 'Vollmond', '🌕'], [0.717, 'Abnehmender Mond', '🌖'], [0.783, 'Letztes Viertel', '🌗'], [0.967, 'Abnehmende Sichel', '🌘'], [1.001, 'Neumond', '🌑']
  ];
  const [, name, icon] = names.find(([until]) => phase < until);
  return { name, icon, illumination, phase };
}
