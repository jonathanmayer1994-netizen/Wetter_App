/**
 * BEST WEATHER — DST- & Timezone-Safe Time Utilities (Single Source of Truth)
 * Prevents naive local-timezone parsing (`new Date("YYYY-MM-DDTHH:mm")`) and
 * broken `+ d * 86400000` loops across daylight saving time transitions.
 */

/**
 * Parses an Open-Meteo ISO string (with or without explicit offset) into UTC epoch ms
 * using the location's `utc_offset_seconds` when no timezone suffix is present.
 * @param {string|number} rawTime
 * @param {number} [utcOffsetSeconds=0]
 * @returns {number} epoch ms or NaN
 */
export function parseOpenMeteoTimeMs(rawTime, utcOffsetSeconds = 0) {
  if (typeof rawTime === 'number') return Number.isFinite(rawTime) ? rawTime : NaN;
  if (typeof rawTime !== 'string' || !rawTime.trim()) return NaN;
  const s = rawTime.trim();

  // Explicit timezone designator (Z or ±HH:MM / ±HHMM)
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  // Date-only "YYYY-MM-DD"
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const offsetMs = Number.isFinite(Number(utcOffsetSeconds)) ? Number(utcOffsetSeconds) * 1000 : 0;
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    return Date.UTC(y, m - 1, d, 0, 0, 0) - offsetMs;
  }

  // Local wall-clock "YYYY-MM-DDTHH:mm(:ss)?"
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
 * Adds a number of calendar days to a `YYYY-MM-DD` string without DST drift.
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
 * Formats an epoch ms timestamp into the location's local `YYYY-MM-DD` date key.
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
 * Formats an epoch ms timestamp into the location's local `HH:MM` clock string.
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

/**
 * Index of the hourly slot closest to `nowMs`. Open-Meteo returns wall-clock times of the
 * forecast location, so they must be read with that location's UTC offset. Without an offset
 * the strings are read in the device time zone (location and device in the same zone).
 * @param {Array<string|number>} times
 * @param {number|null|undefined} utcOffsetSeconds
 * @param {number} [nowMs]
 * @param {number} [limit] only look at the first `limit` entries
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
 * Epoch ms of an Open-Meteo time string, falling back to the device zone if the offset is unknown.
 * @param {string|number} rawTime
 * @param {number|null|undefined} utcOffsetSeconds
 * @returns {number}
 */
export function locationTimeMs(rawTime, utcOffsetSeconds) {
  return typeof utcOffsetSeconds === 'number' && Number.isFinite(utcOffsetSeconds)
    ? parseOpenMeteoTimeMs(rawTime, utcOffsetSeconds)
    : new Date(rawTime).getTime();
}
