/**
 * BEST WEATHER — Rechnen mit Zeiten am Ort der Vorhersage
 *
 * Zeiten der Dienste gelten in der Zeitzone des Ortes, nicht des Geräts. Tage zählen über den Kalender,
 * nicht in Schritten von 24 Stunden, sonst stimmt es bei der Zeitumstellung nicht.
 */

/**
 * Zeitangabe von Open-Meteo als Zeitpunkt in Millisekunden. Ohne eigene Zeitzone gilt `utc_offset_seconds` des Ortes.
 * @param {string|number} rawTime
 * @param {number} [utcOffsetSeconds=0]
 * @returns {number} Zeitpunkt oder NaN
 */
export function parseOpenMeteoTimeMs(rawTime, utcOffsetSeconds = 0) {
  if (typeof rawTime === 'number') return Number.isFinite(rawTime) ? rawTime : NaN;
  if (typeof rawTime !== 'string' || !rawTime.trim()) return NaN;
  const s = rawTime.trim();

  // Mit Zeitzone: Z, ±HH:MM oder ±HHMM
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  // Nur ein Datum: "YYYY-MM-DD"
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const offsetMs = Number.isFinite(Number(utcOffsetSeconds)) ? Number(utcOffsetSeconds) * 1000 : 0;
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    return Date.UTC(y, m - 1, d, 0, 0, 0) - offsetMs;
  }

  // Uhrzeit am Ort: "YYYY-MM-DDTHH:mm(:ss)"
  const dt = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (dt) {
    const y = Number(dt[1]);
    const m = Number(dt[2]);
    const d = Number(dt[3]);
    const hh = Number(dt[4]);
    const mm = Number(dt[5]);
    const ss = dt[6] ? Number(dt[6]) : 0;
    return Date.UTC(y, m - 1, d, hh, mm, ss) - offsetMs;
  }

  const fallback = Date.parse(s);
  return Number.isFinite(fallback) ? fallback : NaN;
}

/**
 * Zählt Kalendertage zu einem Datum `YYYY-MM-DD`, auch über eine Zeitumstellung hinweg.
 * @param {string} dateStr
 * @param {number} days
 * @returns {string} `YYYY-MM-DD`
 */
export function addCalendarDays(dateStr, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (Number(days) || 0)));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/**
 * Datum am Ort als `YYYY-MM-DD`.
 * @param {number} epochMs
 * @param {number} [utcOffsetSeconds=0]
 * @returns {string}
 */
export function toLocationDateKey(epochMs, utcOffsetSeconds = 0) {
  const offsetMs = Number.isFinite(Number(utcOffsetSeconds)) ? Number(utcOffsetSeconds) * 1000 : 0;
  const shifted = new Date(epochMs + offsetMs);
  if (Number.isNaN(shifted.getTime())) return '';
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Uhrzeit am Ort als `HH:MM`.
 * @param {number} epochMs
 * @param {number} [utcOffsetSeconds=0]
 * @returns {string}
 */
export function toLocationClockHM(epochMs, utcOffsetSeconds = 0) {
  const offsetMs = Number.isFinite(Number(utcOffsetSeconds)) ? Number(utcOffsetSeconds) * 1000 : 0;
  const shifted = new Date(epochMs + offsetMs);
  if (Number.isNaN(shifted.getTime())) return '--:--';
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Datum und Uhrzeit in einer Zeitzone. Unbekannte Zonen lehnt der Browser ab, dann gilt die des Geräts. */
function zonedParts(epochMs, timeZone) {
  /** @type {Intl.DateTimeFormatOptions} */
  const options = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  let format;
  try {
    format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone });
  } catch (_) {
    format = new Intl.DateTimeFormat('en-GB', options);
  }
  return Object.fromEntries(format.formatToParts(new Date(epochMs)).map(({ type, value }) => [type, value]));
}

/**
 * Datum in einer Zeitzone als `YYYY-MM-DD`. Anders als mit festem Abstand zu UTC stimmt es auch nach einer Zeitumstellung, die
 * zwischen heute und dem Zeitpunkt liegt. Ohne Angabe gilt die Zone des Geräts.
 * @param {number} epochMs
 * @param {string} [timeZone]
 */
export function zonedDateKey(epochMs, timeZone) {
  const { year, month, day } = zonedParts(epochMs, timeZone);
  return `${year}-${month}-${day}`;
}

/**
 * Uhrzeit in einer Zeitzone als `HH:MM`.
 * @param {number} epochMs
 * @param {string} [timeZone]
 */
export function zonedClockHM(epochMs, timeZone) {
  const { hour, minute } = zonedParts(epochMs, timeZone);
  return `${hour}:${minute}`;
}

/**
 * Eintrag, der `nowMs` am nächsten liegt. Die Zeiten gelten am Ort der Vorhersage und brauchen deshalb dessen
 * Zeitzone; fehlt sie, gilt die des Geräts.
 * @param {Array<string|number>} times
 * @param {number|null|undefined} utcOffsetSeconds
 * @param {number} [nowMs]
 * @param {number} [limit] nur die ersten `limit` Einträge ansehen
 * @returns {number}
 */
export function closestTimeIndex(times, utcOffsetSeconds, nowMs = Date.now(), limit = Infinity) {
  if (!Array.isArray(times)) return 0;
  const n = Math.min(times.length, limit);
  let bestIdx = 0;
  let minDiff = Infinity;
  for (let i = 0; i < n; i++) {
    const diff = Math.abs(locationTimeMs(times[i], utcOffsetSeconds) - nowMs);
    if (diff < minDiff) {
      minDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Index des Eintrags, dessen Stunde gerade läuft: Eintrag <= Zeitpunkt < nächster Eintrag. -1 außerhalb der Reihe.
 * @param {Array<string|number>} times
 * @param {number|null|undefined} utcOffsetSeconds
 * @param {number} [ms]
 * @returns {number}
 */
export function runningTimeIndex(times, utcOffsetSeconds, ms = Date.now()) {
  if (!Array.isArray(times)) return -1;
  const next = times.findIndex((t) => locationTimeMs(t, utcOffsetSeconds) > ms);
  return next > 0 ? next - 1 : -1;
}

/**
 * Zeitpunkt einer Zeitangabe von Open-Meteo; ist die Zeitzone des Ortes unbekannt, gilt die des Geräts.
 * @param {string|number} rawTime
 * @param {number|null|undefined} utcOffsetSeconds
 * @returns {number}
 */
export function locationTimeMs(rawTime, utcOffsetSeconds) {
  return typeof utcOffsetSeconds === 'number' && Number.isFinite(utcOffsetSeconds)
    ? parseOpenMeteoTimeMs(rawTime, utcOffsetSeconds)
    : new Date(rawTime).getTime();
}

/** Kalendertag als Datum um 12 Uhr, damit keine Zeitumstellung den Tag verschiebt. */
export function parseLocalDateKey(dateStr) {
  const [y, m, d] = String(dateStr || '').slice(0, 10).split('-').map(Number);
  const date = new Date(y, m - 1, d, 12);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/** „Sa“ */
export const shortWeekday = (dateKey) => parseLocalDateKey(dateKey).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '');
/** „Sa, 3.1.“ aus eigenen Teilen: Die Browser setzen in kurzen Daten verschiedene Satzzeichen. */
export const shortDate = (dateKey) => `${shortWeekday(dateKey)}, ${Number(String(dateKey).slice(8, 10))}.${Number(String(dateKey).slice(5, 7))}.`;

/** Index von 00:00 Uhr eines Tages in den Stundenreihen. */
export function getDayHourlyStartIndex(dateKey, rawDayIdx, hourly) {
  const key = String(dateKey || '').slice(0, 10);
  const matched = (hourly?.time || []).findIndex((t) => String(t).slice(0, 10) === key);
  if (matched < 0) return Math.max(0, rawDayIdx * 24);
  return Math.max(0, matched - Number(String(hourly.time[matched]).slice(11, 13)));
}

/**
 * "heute 14 Uhr", "morgen 6 Uhr", "Sa 6 Uhr", ab einer Woche "Sa, 3.1., 6 Uhr"; Ortszeit.
 * @param {number} ms
 * @param {number} utcOffsetSeconds
 * @param {number} [nowMs]
 */
export function describeMoment(ms, utcOffsetSeconds, nowMs = Date.now()) {
  const [today, key] = [nowMs, ms].map((t) => toLocationDateKey(t, utcOffsetSeconds));
  const [hours, minutes] = toLocationClockHM(ms, utcOffsetSeconds).split(':');
  const clock = `${Number(hours)}${minutes === '00' ? '' : `:${minutes}`} Uhr`;
  if (key === today) return `heute ${clock}`;
  if (key === addCalendarDays(today, 1)) return `morgen ${clock}`;
  return key > today && key <= addCalendarDays(today, 6) ? `${shortWeekday(key)} ${clock}` : `${shortDate(key)}, ${clock}`;
}

/** Zeitraum in Worten: „heute 13 bis 19 Uhr“, über Mitternacht hinaus „heute 13 Uhr bis morgen 4 Uhr“. */
export function describeSpan(startMs, endMs, utcOffsetSeconds, nowMs = Date.now()) {
  const [start, end] = [startMs, endMs].map((ms) => describeMoment(ms, utcOffsetSeconds, nowMs));
  const [startDay, endDay] = [startMs, endMs].map((ms) => toLocationDateKey(ms, utcOffsetSeconds));
  return startDay === endDay ? `${start.replace(/ Uhr$/, '')} bis ${end.split(' ').slice(-2).join(' ')}` : `${start} bis ${end}`;
}

/** Uhrzeit "HH:MM" eines Zeitstempels der Vorhersage, unabhängig von der Zeitzone des Geräts. */
export const forecastClock = (isoTime) => String(isoTime || '').slice(11, 16);
