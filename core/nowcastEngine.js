/**
 * BEST WEATHER — Regen und Gewitter in den nächsten Stunden
 * Läuft unverändert in App und Push-Dienst: reine Berechnungen ohne Zugriff auf Seite oder Netz.
 */

import { WET_RATE, describeConditions, hourAt, weatherAt } from './conditions.js';
import { finite, formatNumber } from './metrics.js';
import { describePhase } from './physics/precipAndComfort.js';
import { closestTimeIndex, locationTimeMs } from './timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const STEP = 5 * MINUTE;
/** Auf fünf Minuten gerundet: Genauer kennt niemand Anfang und Ende. */
export const roundTo5 = (ms) => Math.round(ms / STEP) * STEP;

// --- Gewitter ------------------------------------------------------------------------------------

/**
 * Gewitterstufe eines Zeitpunkts: 0 keine Anzeichen, 1 möglich (energiereiche Luft und Schauer),
 * 2 laut Vorhersage, 3 stark. „Stark“ folgt den Warnkriterien des DWD: Hagel, Böen ab 65 km/h oder
 * Regen ab 15 mm pro Stunde.
 * @param {{ weatherCode?: number | null, cape?: number | null, gusts?: number | null, rainRate?: number | null }} values
 */
export function describeThunderstorm({ weatherCode = null, cape = null, gusts = null, rainRate = null }) {
  const hail = weatherCode === 96 || weatherCode === 99;
  let level = 0;
  if (weatherCode >= 95) level = hail || gusts >= 65 || rainRate >= 15 ? 3 : 2;
  else if (cape >= 500 && (rainRate >= 0.3 || (weatherCode >= 80 && weatherCode <= 82))) level = 1;
  const label = ['Kein Gewitter', 'Gewitter möglich', 'Gewitter', hail ? 'Gewitter mit Hagel' : 'Starkes Gewitter'][level];
  const details = [
    rainRate >= 2.5 ? `Regen bis ${formatNumber(rainRate, rainRate < 10 ? 1 : 0)} mm/h` : '',
    gusts >= 50 ? `Böen bis ${Math.round(gusts)} km/h` : ''
  ].filter(Boolean);
  return { level, hail, label, icon: ['', '🌩️', '⛈️', '⛈️'][level], details };
}

/** Gewitterneigung der Stunde, die bei Eintrag `i` beginnt. */
export const stormInHour = (hourly, i) => {
  const { code, gusts, rate } = hourAt(hourly, i);
  const cape = Math.max(...[hourly.cape?.[i], hourly.cape?.[i + 1]].filter(finite));
  return describeThunderstorm({ weatherCode: code, cape: finite(cape) ? cape : null, gusts, rainRate: rate });
};

/**
 * Erster Abschnitt mit Gewitterneigung ab einer Stunde.
 * @returns {{ start: number, end: number, peak: ReturnType<typeof describeThunderstorm> } | null} Indizes der ersten und letzten Stunde
 */
export function findThunderstorms(hourly, from, hours = 12) {
  let found = null;
  for (let i = Math.max(0, from); i < Math.min(hourly?.time?.length || 0, from + hours); i++) {
    const storm = stormInHour(hourly, i);
    if (storm.level > 0) {
      if (!found) found = { start: i, end: i, peak: storm };
      else Object.assign(found, { end: i, peak: storm.level > found.peak.level ? storm : found.peak });
    } else if (found && i - found.end >= 2) break;
  }
  return found;
}

// --- Regenverlauf ----------------------------------------------------------------------------------

/** Regenraten der nächsten zwei Stunden aus dem 15-Minuten-Raster; der Zeitstempel dort ist das Ende des Abschnitts. */
export function rainStepsFromModel(weather, nowMs = Date.now()) {
  const quarter = weather?.minutely_15;
  return (quarter?.time || []).map((t, i) => ({
    ms: locationTimeMs(t, weather.utc_offset_seconds) - 7.5 * MINUTE,
    rate: finite(quarter.precipitation?.[i]) ? Math.round(quarter.precipitation[i] * 40) / 10 : null
  })).filter((s) => s.ms > nowMs - 7.5 * MINUTE && s.ms <= nowMs + 2 * HOUR);
}

const deviceClock = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

/** Bald in Minuten, später als Uhrzeit: „in etwa 20 Minuten“, „gegen 15:40 Uhr“. */
export function describeWhen(ms, nowMs, clock = deviceClock) {
  const minutes = Math.max(1, Math.round((ms - nowMs) / MINUTE));
  if (minutes > 45) return `gegen ${clock(roundTo5(ms))} Uhr`;
  return `in etwa ${minutes < 10 ? minutes : Math.round(minutes / 5) * 5} ${minutes === 1 ? 'Minute' : 'Minuten'}`;
}

/**
 * Regenverlauf in einem Satz.
 * @param {Array<{ ms: number, rate: number | null }>} steps aufsteigend, mindestens ab jetzt
 * @param {number} nowMs
 * @param {{ weather?: any, clock?: (ms: number) => string, withMinutes?: boolean }} [options] weather: Vorhersage, aus ihr folgt,
 *   ob Regen oder Schnee beginnt; clock: Uhrzeit am Ort; withMinutes: nahe Zeiten als „in etwa 20 Minuten“, sonst immer als Uhrzeit
 * @returns {{ status: 'dry' | 'starts' | 'stops' | 'continues', phase: import('./physics/precipAndComfort.js').PrecipPhase,
 *   text: string, startMs: number | null, endMs: number | null, peak: number } | null}
 */
export function describeRainCourse(steps, nowMs, { weather = null, clock = deviceClock, withMinutes = true } = {}) {
  const when = (ms) => (withMinutes ? describeWhen(ms, nowMs, clock) : `gegen ${clock(roundTo5(ms))} Uhr`);
  const ahead = (steps || []).filter((s) => s.ms >= nowMs - 7.5 * MINUTE && typeof s.rate === 'number');
  if (ahead.length < 4) return null;
  const isWet = (s) => s.rate >= WET_RATE;
  const peak = Math.max(...ahead.map((s) => s.rate));
  /** `ms` ist die Mitte eines Abschnitts, Regen beginnt und endet an seinem Rand. */
  const edgeOf = (s) => Math.max(nowMs, s.ms - (ahead[1].ms - ahead[0].ms) / 2);
  const until = clock(roundTo5(ahead[ahead.length - 1].ms));
  /** Zwei trockene Schritte in Folge gelten als Ende, einzelne Lücken nicht. */
  const endOf = (from) => ahead.findIndex((s, i) => i > from && !isWet(s) && !(ahead[i + 1] && isWet(ahead[i + 1])));

  const start = ahead.findIndex(isWet);
  if (start < 0) return { status: 'dry', phase: 'dry', text: `Kein Niederschlag bis ${until} Uhr`, startMs: null, endMs: null, peak };
  const point = weather ? weatherAt(weather, ahead[start].ms, ahead[start].rate, nowMs) : null;
  const phase = point ? describeConditions(point).phase : 'rain';
  const noun = describePhase(phase).longLabel;
  const end = endOf(start);
  if (start === 0) {
    return end > 0
      ? { status: 'stops', phase, text: `${noun} hört ${when(edgeOf(ahead[end]))} auf`, startMs: nowMs, endMs: edgeOf(ahead[end]), peak }
      : { status: 'continues', phase, text: `${noun} bis mindestens ${until} Uhr`, startMs: nowMs, endMs: null, peak };
  }
  const startMs = edgeOf(ahead[start]);
  const endMs = end > 0 ? edgeOf(ahead[end]) : null;
  const lasting = endMs ? ` und dauert etwa ${Math.max(5, Math.round((endMs - startMs) / MINUTE / 5) * 5)} Minuten` : '';
  return { status: 'starts', phase, text: `${noun} beginnt ${when(startMs)}${lasting}`, startMs, endMs, peak };
}

/** Index des Eintrags, der jetzt am nächsten liegt, oder -1, wenn die Vorhersage jetzt nicht abdeckt. */
export function currentHourIndex(weather, nowMs = Date.now()) {
  const i = closestTimeIndex(weather?.hourly?.time, weather?.utc_offset_seconds, nowMs);
  const time = weather?.hourly?.time?.[i];
  return time && Math.abs(locationTimeMs(time, weather.utc_offset_seconds) - nowMs) <= HOUR ? i : -1;
}
