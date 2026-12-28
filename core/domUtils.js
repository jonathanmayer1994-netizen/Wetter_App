/**
 * BEST WEATHER — Entfernung, Temperaturtexte und HTML
 */

const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function calculateHaversineDistanceKm(lat1, lon1, lat2, lon2) {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return Infinity;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function getTempUnitSymbol(unit = 'celsius') {
  return unit === 'fahrenheit' ? '°F' : '°C';
}

/** Ein fehlender Wert ist nicht 0. */
const numberOf = (value) => (value === null || value === '' ? NaN : Number(value));

export function convertTempValue(celsius, unit = 'celsius') {
  const num = numberOf(celsius);
  if (!Number.isFinite(num)) return NaN;
  return unit === 'fahrenheit' ? (num * 9 / 5) + 32 : num;
}

/** "5,5 °C" mit schmalem, nicht umbrechendem Leerzeichen; ohne Einheit "5,5°". */
function degreeText(value, { decimals, signed, unit, withUnit }) {
  const number = value.toLocaleString('de-DE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false });
  return `${signed && value > 0 ? '+' : ''}${number}${withUnit ? `\u202F${getTempUnitSymbol(unit)}` : '°'}`;
}

export function formatTemp(celsius, { withUnit = true, decimals = 0, unit = 'celsius', signed = false } = {}) {
  const converted = convertTempValue(celsius, unit);
  if (!Number.isFinite(converted)) return '–';
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(converted * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return degreeText(normalized, { decimals, signed, unit, withUnit });
}

export function formatTempDelta(deltaCelsius, { withUnit = true, decimals = 1, unit = 'celsius', signed = false } = {}) {
  const num = numberOf(deltaCelsius);
  if (!Number.isFinite(num)) return '–';
  const scaled = unit === 'fahrenheit' ? num * (9 / 5) : num;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(scaled * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return degreeText(normalized, { decimals, signed, unit, withUnit });
}

/** Text für HTML und Attribute */
export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch] || ch);
}

/** Kalendertag des Geräts, z. B. „2026-12-27“ */
export function getLocalCalendarDateKey(ts = Date.now()) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Lange Wetterwörter mit ihren Trennstellen */
const SOFT_HYPHEN_WORDS = [
  'Über|wiegend', 'Ge|witter', 'ge|witter', 'Regen|schauer', 'Schnee|schauer', 'Schnee|fall', 'Schnee|regen', 'Schnee|griesel',
  'Niesel|regen', 'Dauer|regen', 'Raureif|nebel', 'Glatt|eis', 'Gefrie|render', 'gefrie|render', 'Wechsel|haft', 'Tempe|ratur'
];
const SOFT_HYPHENS = new Map(SOFT_HYPHEN_WORDS.map((word) => [word.replace('|', ''), word.replace('|', '\u00AD')]));
const SOFT_HYPHEN_PATTERN = new RegExp([...SOFT_HYPHENS.keys()].join('|'), 'g');

/**
 * Setzt Trennstellen in lange Wetterwörter. `hyphens: auto` allein reicht nicht: Manchen Browsern fehlt das deutsche Wörterbuch.
 * Nur für die Anzeige, nicht für Vergleiche.
 */
export const softHyphens = (text) => String(text).replace(SOFT_HYPHEN_PATTERN, (word) => SOFT_HYPHENS.get(word));
