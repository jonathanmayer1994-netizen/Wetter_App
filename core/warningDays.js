/**
 * BEST WEATHER — Amtliche Warnungen je Kalendertag
 *
 * Ordnet Warnungen den Tagen der Zehn-Tage-Liste zu und macht daraus Zeitraum und Ablauf. Eine Warnung steht an jedem Tag,
 * den sie berührt. Nennt der Dienst Beginn oder Ende nicht, bleibt das offen und wird nicht geschätzt.
 */

import { addCalendarDays, shortWeekday, zonedClockHM, zonedDateKey } from './timeUtils.js';

/** @typedef {{ level: number, event: string, headline: string, description: string, instruction: string, onsetMs: number | null, expiresMs: number | null, lang: string }} Warning */

/** So viele Zeichen passen in die Tagesliste; amerikanische und kanadische Meldungen füllen sonst mehrere Bildschirme. */
const SHORT_TEXT_MAX = 320;
/** Ein Wochentag allein ist nur innerhalb einer Woche eindeutig. */
const WEEKDAY_DAYS = 6;
const MIDNIGHT = '00:00';

/** Letzter Tag, den die Warnung berührt; bis 0 Uhr zählt sie noch zum Tag davor. */
function lastDayOf({ onsetMs, expiresMs }, today, timeZone) {
  if (expiresMs !== null) return zonedDateKey(expiresMs - 1, timeZone);
  // Ohne Ende gilt nur als sicher, was schon begonnen hat
  const first = zonedDateKey(onsetMs ?? 0, timeZone);
  return first > today ? first : today;
}

/**
 * Warnungen, die einen Tag berühren, in der Reihenfolge der Liste (schwerste zuerst).
 * @param {Warning[] | undefined} warnings
 * @param {string} dateKey `JJJJ-MM-TT` am Ort
 * @param {{ timeZone?: string, nowMs?: number }} [options]
 * @returns {Warning[]}
 */
export function findWarningsOfDay(warnings, dateKey, { timeZone, nowMs = Date.now() } = {}) {
  const today = zonedDateKey(nowMs, timeZone);
  return (warnings || []).filter((w) => {
    if (w.expiresMs !== null && w.expiresMs <= nowMs) return false;
    return zonedDateKey(w.onsetMs ?? nowMs, timeZone) <= dateKey && dateKey <= lastDayOf(w, today, timeZone);
  });
}

/** „15“ oder „15:30“ */
function shortClock(ms, timeZone) {
  const [hours, minutes] = zonedClockHM(ms, timeZone).split(':');
  return `${Number(hours)}${minutes === '00' ? '' : `:${minutes}`}`;
}

/** Wann die Warnung an diesem Tag gilt: „ab 15 Uhr“, „bis 6 Uhr“, „9 bis 15 Uhr“ oder „ganztägig“. */
export function describeWarningOnDay({ onsetMs, expiresMs }, dateKey, timeZone) {
  const isInside = (ms) => ms !== null && zonedDateKey(ms, timeZone) === dateKey && zonedClockHM(ms, timeZone) !== MIDNIGHT;
  const [startsHere, endsHere] = [isInside(onsetMs), isInside(expiresMs)];
  if (startsHere && endsHere) return `${shortClock(onsetMs, timeZone)} bis ${shortClock(expiresMs, timeZone)} Uhr`;
  if (startsHere) return `ab ${shortClock(onsetMs, timeZone)} Uhr`;
  if (endsHere) return `bis ${shortClock(expiresMs, timeZone)} Uhr`;
  if (expiresMs === null) return 'Ende nicht angegeben';
  return onsetMs === null ? 'Beginn nicht angegeben' : 'ganztägig';
}

/** Uhrzeit, an anderen Tagen mit Wochentag oder Datum: „15:00“, „Fr, 06:00“, „9.12., 06:00“ */
function momentOnDay(ms, dateKey, timeZone) {
  const [key, clock] = [zonedDateKey(ms, timeZone), zonedClockHM(ms, timeZone)];
  if (key === dateKey) return clock;
  const isNear = key >= addCalendarDays(dateKey, -WEEKDAY_DAYS) && key <= addCalendarDays(dateKey, WEEKDAY_DAYS);
  return `${isNear ? shortWeekday(key) : `${Number(key.slice(8))}.${Number(key.slice(5, 7))}.`}, ${clock}`;
}

/**
 * Ablauf eines Tages: je Warnung ein Schritt zum Beginn und einer zum Ende. Beginnt im selben Moment die nächste, entfällt der
 * Schritt zum Ende; es steht auch beim Beginn.
 * @param {Warning[]} warnings Warnungen dieses Tages
 * @returns {Array<{ time: string, warning: Warning | null, until: string, ended: string[], level: number, nextLevel: number }>}
 *   level: Stufe des Schritts, 0 am Ende; nextLevel: höchste Stufe bis zum nächsten Schritt, 0 ohne Warnung
 */
export function buildWarningSteps(warnings, dateKey, timeZone) {
  const startOf = (w) => w.onsetMs ?? -Infinity;
  const endOf = (w) => w.expiresMs ?? Infinity;
  const timeOf = (ms) => (Number.isFinite(ms) ? momentOnDay(ms, dateKey, timeZone) : '–');
  const levelAfter = (ms) => Math.max(0, ...warnings.filter((w) => startOf(w) <= ms && endOf(w) > ms).map((w) => w.level));
  const starts = warnings.map((w) => ({
    ms: startOf(w), warning: w, until: w.expiresMs === null ? 'Ende nicht angegeben' : `bis ${timeOf(w.expiresMs)} Uhr`, ended: []
  }));
  const endTimes = [...new Set(warnings.map(endOf))].filter((ms) => Number.isFinite(ms) && !starts.some((s) => s.ms === ms));
  const ends = endTimes.map((ms) => ({ ms, warning: null, until: '', ended: warnings.filter((w) => endOf(w) === ms).map((w) => w.event) }));
  return [...starts, ...ends].sort((a, b) => (a.ms === b.ms ? 0 : a.ms - b.ms))
    .map(({ ms, ...step }) => ({ ...step, time: timeOf(ms), level: step.warning?.level ?? 0, nextLevel: levelAfter(ms) }));
}

/** Amtlicher Wortlaut, so weit er in die Tagesliste passt. Gekürzt wird nur um ganze Teile, nie mitten im Satz. */
export function pickShortWarningText({ headline, description, instruction }) {
  const flat = [description, instruction].map((part) => String(part || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const fitting = [flat.join(' '), flat[0]].find((part) => part && part.length <= SHORT_TEXT_MAX);
  return fitting ?? headline ?? '';
}
