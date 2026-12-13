/**
 * BEST WEATHER — Central DOM, Security & Calendar Helpers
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

export const haversineDistanceKm = calculateHaversineDistanceKm;

export function getTempUnitSymbol(unit = 'celsius') {
  return unit === 'fahrenheit' ? '°F' : '°C';
}

export function convertTempValue(celsius, unit = 'celsius') {
  const num = Number(celsius);
  if (!Number.isFinite(num)) return NaN;
  return unit === 'fahrenheit' ? (num * 9 / 5) + 32 : num;
}

export function formatTemp(celsius, { withUnit = true, decimals = 0, unit = 'celsius', signed = false } = {}) {
  const converted = convertTempValue(celsius, unit);
  if (!Number.isFinite(converted)) return withUnit ? `--${getTempUnitSymbol(unit)}` : '--°';
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(converted * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const valStr = decimals > 0 ? normalized.toFixed(decimals) : String(Math.round(normalized));
  const prefix = signed && normalized > 0 ? '+' : '';
  const suffix = withUnit ? getTempUnitSymbol(unit) : '°';
  return `${prefix}${valStr}${suffix}`;
}

export function formatTempDelta(deltaCelsius, { withUnit = true, decimals = 1, unit = 'celsius', signed = false } = {}) {
  const num = Number(deltaCelsius);
  if (!Number.isFinite(num)) return withUnit ? `--${getTempUnitSymbol(unit)}` : '--°';
  const scaled = unit === 'fahrenheit' ? num * (9 / 5) : num;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(scaled * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const valStr = decimals > 0 ? normalized.toFixed(decimals) : String(Math.round(normalized));
  const prefix = signed && normalized > 0 ? '+' : '';
  const suffix = withUnit ? getTempUnitSymbol(unit) : '°';
  return `${prefix}${valStr}${suffix}`;
}

/**
 * Escaped HTML-Sonderzeichen sicher für HTML-Text & HTML-Attribute
 */
export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch] || ch);
}

/**
 * Validiert eine externe HTTPS-URL streng per WHATWG URL Parser
 * und prüft optional gegen erlaubte Hostnamen (exakt oder Subdomain).
 */
export function validateHttpsUrl(rawUrl, allowedHosts = null) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (!host) return null;
    if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
      const ok = allowedHosts.some((allowed) => {
        const cleanAllowed = String(allowed || '').toLowerCase();
        return host === cleanAllowed || host.endsWith(`.${cleanAllowed}`);
      });
      if (!ok) return null;
    }
    return u;
  } catch (_) {
    return null;
  }
}

/**
 * Liefert den lokalen Kalendertag (YYYY-MM-DD) ohne UTC-Tagesverschiebung um Mitternacht
 */
export function getLocalCalendarDateKey(ts = Date.now()) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Parst Open-Meteo ISO-Zeitstrings ohne Z/Offset korrekt relativ zur Zielzeitzone
 * (verhindert Versatz bei westlichen/auswärtigen Orten und UTC-CI-Runnern).
 */
export function parseOpenMeteoTimeMs(rawTime, utcOffsetSeconds = null) {
  const s = String(rawTime || '').trim();
  if (!s) return NaN;
  const hasOffset = typeof utcOffsetSeconds === 'number' && Number.isFinite(utcOffsetSeconds);
  if (hasOffset && !/Z$|[+-]\d{2}:\d{2}$/.test(s)) {
    const normalized = s.length === 16 ? `${s}:00Z` : `${s}Z`;
    return Date.parse(normalized) - utcOffsetSeconds * 1000;
  }
  return new Date(s).getTime();
}
