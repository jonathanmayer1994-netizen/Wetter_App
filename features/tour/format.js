/** BEST WEATHER — Schreibweise von Zeiten und Werten im Touren-Tab */

import { formatTemp } from '../../core/domUtils.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { addCalendarDays, shortDate, toLocationClockHM, toLocationDateKey } from '../../core/timeUtils.js';

const offset = () => state.sports.tour?.utcOffsetSeconds ?? -new Date().getTimezoneOffset() * 60;

/** Uhrzeit am Ort der Tour */
export const clock = (ms) => (finite(ms) ? toLocationClockHM(ms, offset()) : '–');
export const dateKeyOf = (ms) => toLocationDateKey(ms, offset());
export const todayKey = () => dateKeyOf(Date.now());

export const temp = (celsius, options = {}) => (finite(celsius) ? formatTemp(celsius, { unit: state.unit, ...options }) : '–');
export const kilometres = (km, digits = 1) => `${formatNumber(km, digits)} km`;
export const metres = (m) => (finite(m) ? `${formatNumber(Math.round(m))} m` : '–');

export function duration(hours) {
  const minutes = Math.round(hours * 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** "Heute", "Morgen" oder "Sa, 27.12." */
export function dayName(dateKey) {
  const today = todayKey();
  if (dateKey === today) return 'Heute';
  if (dateKey === addCalendarDays(today, 1)) return 'Morgen';
  return shortDate(dateKey);
}
