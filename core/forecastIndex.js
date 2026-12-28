/**
 * BEST WEATHER — Stellen in den Zeitreihen der Vorhersage
 * Alle Zeiten der Vorhersage sind Ortszeiten und werden mit der Zeitverschiebung des Ortes gelesen.
 */

import { state } from './state.js';
import { convertTempValue } from './domUtils.js';
import { closestTimeIndex, runningTimeIndex, toLocationDateKey } from './timeUtils.js';

export { forecastClock, getDayHourlyStartIndex, parseLocalDateKey } from './timeUtils.js';

const deviceOffsetSec = () => -new Date().getTimezoneOffset() * 60;
/** Zeitverschiebung des angezeigten Ortes in Sekunden; ohne Vorhersage die des Geräts. */
export const placeOffsetSec = () => state.weatherData?.utc_offset_seconds ?? deviceOffsetSec();

export function getTodayDailyIndex(daily, offsetSec = placeOffsetSec(), nowMs = Date.now()) {
  const todayKey = toLocationDateKey(nowMs, offsetSec);
  const keys = (daily?.time || []).map((t) => String(t).slice(0, 10));
  const exact = keys.indexOf(todayKey);
  if (exact >= 0) return { idx: exact, todayKey, isExactToday: true, isAllPast: false };
  const next = keys.findIndex((key) => key > todayKey);
  return { idx: Math.max(0, next >= 0 ? next : keys.length - 1), todayKey, isExactToday: false, isAllPast: keys.length > 0 && next < 0 };
}

export function getClosestHourlyIndex(hourly, nowMs = Date.now(), offsetSec = placeOffsetSec()) {
  return closestTimeIndex(hourly?.time, offsetSec, nowMs);
}

/** Eintrag der laufenden Stunde: um 8:40 Uhr der von 8 Uhr. */
export function getRunningHourIndex(hourly, nowMs = Date.now(), offsetSec = placeOffsetSec()) {
  return Math.max(0, runningTimeIndex(hourly?.time, offsetSec, nowMs));
}

export const convertTemp = (celsius) => convertTempValue(celsius, state.unit);
