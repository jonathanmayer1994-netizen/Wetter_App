/**
 * BEST WEATHER — Temperatur aus mehreren Wettermodellen, gelernt an Messungen
 *
 * Reine Rechnung ohne Abrufe. Für jedes Modell zählt, wie es an der Messstation in den letzten 14 Tagen danebenlag:
 * 1. Der typische Fehler zur jeweiligen Uhrzeit wird abgezogen. Jüngere Tage und nahe Uhrzeiten zählen mehr.
 * 2. Je kleiner der Fehler ist, der danach übrig bleibt, desto mehr Gewicht bekommt das Modell.
 * 3. Weicht die jüngste Messung noch ab, klingt dieser Rest über einige Stunden ab.
 * Neben der Station gilt nur ein Teil davon. Alle Zahlen unten sind an Messungen eingestellt, siehe scripts/check-accuracy.mjs.
 */

export const BLEND = Object.freeze({
  days: 14,
  halfLifeDays: 4,
  /** Breite in Stunden: So ähnlich müssen Uhrzeiten sein, um voneinander zu lernen */
  hourWidth: 4,
  /** Zählt wie so viele fehlerfreie Stunden und hält kleine Stichproben zurück */
  shrink: 12,
  maxCorrection: 6,
  varianceFloor: 0.2,
  weightPower: 4,
  minPairs: 72,
  minModels: 3,
  /** Zerfall des Unterschieds zur jüngsten Messung in Stunden */
  anchorHours: 6,
  /** Am ersten Tag lernt die Rechnung aus frischen Vorhersagen, danach aus denen vom Vortag */
  freshUntilHours: 12,
  dayAheadFromHours: 36,
  /** Bis hier an Messungen geprüft; danach läuft die Korrektur bis zum zehnten Tag aus */
  fullUntilHours: 168,
  noneFromHours: 240
});

/** Das Modell, das Open-Meteo für einen Ort selbst auswählt. Von ihm geht jede Korrektur aus. */
export const BASE_MODEL = 'best_match';

const HOUR_S = 3600;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
const hourOfDay = (s) => Math.floor(s / HOUR_S) % 24;

/** Nähe zweier Uhrzeiten, 0 bis 1 */
const HOUR_NEARNESS = Array.from({ length: 24 }, (_, gap) => Math.exp(-((Math.min(gap, 24 - gap) / BLEND.hourWidth) ** 2)));

/**
 * @typedef {{ biasAt: number[], weight: number, pairs: number }} LearnedModel
 * @typedef {Record<string, Array<number | null>>} ModelSeries Modell → Temperaturen
 */

/**
 * Typischer Fehler je Uhrzeit (UTC) und Gewicht jedes Modells.
 * @param {number[]} times Unix-Zeit in Sekunden, stündlich
 * @param {ModelSeries} forecasts
 * @param {Map<number, number>} observed Unix-Zeit → Messwert
 * @param {number} nowS nur Messungen bis hierhin zählen
 * @returns {Map<string, LearnedModel>}
 */
export function learnModels(times, forecasts, observed, nowS) {
  const firstS = nowS - BLEND.days * 24 * HOUR_S;
  const learned = new Map();
  for (const [model, series] of Object.entries(forecasts)) {
    const errors = [];
    times.forEach((t, i) => {
      const measured = observed.get(t);
      if (t > firstS && t <= nowS && finite(series[i]) && finite(measured)) errors.push([t, series[i] - measured]);
    });
    if (errors.length < BLEND.minPairs) continue;
    const mean = errors.reduce((sum, [, e]) => sum + e, 0) / errors.length;
    const variance = errors.reduce((sum, [, e]) => sum + (e - mean) ** 2, 0) / errors.length;
    // Erst nach Uhrzeit zusammenfassen, dann über nahe Uhrzeiten mitteln
    const sums = new Array(24).fill(0);
    const counts = new Array(24).fill(0);
    for (const [t, e] of errors) {
      const share = 0.5 ** ((nowS - t) / HOUR_S / 24 / BLEND.halfLifeDays);
      sums[hourOfDay(t)] += share * e;
      counts[hourOfDay(t)] += share;
    }
    const biasAt = sums.map((_, hour) => {
      let sum = 0;
      let count = BLEND.shrink;
      for (let other = 0; other < 24; other++) {
        const nearness = HOUR_NEARNESS[Math.abs(hour - other)];
        sum += nearness * sums[other];
        count += nearness * counts[other];
      }
      return clamp(sum / count, -BLEND.maxCorrection, BLEND.maxCorrection);
    });
    learned.set(model, { biasAt, weight: 1 / (variance + BLEND.varianceFloor) ** BLEND.weightPower, pairs: errors.length });
  }
  return learned;
}

/** Gewichtetes Mittel der korrigierten Modelle zu einem Zeitpunkt; null ohne Werte. */
function blendAt(learned, forecasts, i, timeS) {
  let sum = 0;
  let weights = 0;
  for (const [model, { biasAt, weight }] of learned) {
    const value = forecasts[model]?.[i];
    if (!finite(value)) continue;
    sum += weight * (value - biasAt[hourOfDay(timeS)]);
    weights += weight;
  }
  return weights > 0 ? sum / weights : null;
}

/**
 * Wie weit die Erkenntnisse der Station für den Ort gelten. Direkt an der Station ganz; schon 1,5 km weiter oder 75 m höher
 * half in der Prüfung nur noch ein Drittel der Korrektur und die Hälfte des Unterschieds zur jüngsten Messung.
 */
export function transferShare({ distanceKm, heightDiffM }) {
  const closeness = clamp(1 - distanceKm / 1.5 - Math.abs(heightDiffM) / 75, 0, 1);
  return { learned: 0.3 + 0.7 * closeness, anchor: 0.5 + 0.5 * closeness };
}

const isUsable = (learned) => learned.size >= BLEND.minModels && learned.has(BASE_MODEL);

/** Wert einer Stundenreihe zwischen zwei vollen Stunden. */
function valueBetween(times, valueAt, s) {
  const i = Math.floor((s - times[0]) / HOUR_S);
  if (i < 0 || i >= times.length) return null;
  const share = (s - times[i]) / HOUR_S;
  const a = valueAt(i);
  if (share === 0) return a;
  const b = i + 1 < times.length ? valueAt(i + 1) : null;
  return finite(a) && finite(b) ? a + share * (b - a) : null;
}

/**
 * Mittlerer Fehler für den jeweils nächsten Tag an der Station, für den Dienst und für die App. Gelernt wird dabei nur aus den
 * Tagen davor, sonst wäre der Vergleich geschönt. null, solange zu wenige Stunden da sind.
 */
export function rateSkill(times, dayAhead, observed, nowS, days = 5) {
  let [service, app, count] = [0, 0, 0];
  for (let day = days; day >= 1; day--) {
    const startS = nowS - day * 24 * HOUR_S;
    const learned = learnModels(times, dayAhead, observed, startS);
    if (!isUsable(learned)) continue;
    times.forEach((t, i) => {
      const [measured, raw] = [observed.get(t), dayAhead[BASE_MODEL][i]];
      if (t <= startS || t > startS + 24 * HOUR_S || !finite(measured) || !finite(raw)) return;
      service += Math.abs(raw - measured);
      app += Math.abs(blendAt(learned, dayAhead, i, t) - measured);
      count++;
    });
  }
  return count >= 48 ? { service: service / count, app: app / count, hours: count } : null;
}

/**
 * Abweichung vom Wert des Dienstes für jede Stunde am Ort.
 * @param {{
 *   times: number[], place: ModelSeries, station: ModelSeries,
 *   history: { times: number[], fresh: ModelSeries, dayAhead: ModelSeries }, observed: Map<number, number>,
 *   latest?: { timeS: number, temperature: number } | null, fit: { distanceKm: number, heightDiffM: number }, nowS: number
 * }} input `times` gilt für Ort und Station; `latest` ist die jüngste Messung
 * @returns {{ times: number[], deltas: number[], share: number, anchor: number | null, shares: Record<string, number>, skill: { service: number, app: number, hours: number } | null } | null}
 *   null, wenn es zu wenig zu lernen gibt; dann bleibt der Wert des Dienstes
 */
export function computeAdjustment({ times, place, station, history, observed, latest = null, fit, nowS }) {
  const fresh = learnModels(history.times, history.fresh, observed, nowS);
  if (!times.length || !isUsable(fresh)) return null;
  const dayAheadLearned = learnModels(history.times, history.dayAhead, observed, nowS);
  const later = isUsable(dayAheadLearned) ? dayAheadLearned : fresh;
  const skill = rateSkill(history.times, history.dayAhead, observed, nowS);
  const share = transferShare(fit);

  let anchor = null;
  if (latest) {
    const expected = valueBetween(times, (i) => blendAt(fresh, station, i, times[i]), latest.timeS);
    if (finite(expected)) anchor = clamp(latest.temperature - expected, -BLEND.maxCorrection, BLEND.maxCorrection);
  }

  const deltas = times.map((t, i) => {
    const raw = place[BASE_MODEL]?.[i];
    const near = blendAt(fresh, place, i, t);
    const far = blendAt(later, place, i, t);
    if (!finite(raw) || near === null || far === null) return 0;
    const lead = (t - nowS) / HOUR_S;
    const farShare = clamp((lead - BLEND.freshUntilHours) / (BLEND.dayAheadFromHours - BLEND.freshUntilHours), 0, 1);
    const fade = clamp((BLEND.noneFromHours - lead) / (BLEND.noneFromHours - BLEND.fullUntilHours), 0, 1);
    const learnedDelta = share.learned * fade * (near + farShare * (far - near) - raw);
    const anchorDelta = anchor === null ? 0 : share.anchor * anchor * Math.exp(-Math.abs(t - latest.timeS) / HOUR_S / BLEND.anchorHours);
    return learnedDelta + anchorDelta;
  });

  const totalWeight = [...fresh.values()].reduce((sum, { weight }) => sum + weight, 0);
  const shares = Object.fromEntries([...fresh].map(([model, { weight }]) => [model, weight / totalWeight]));
  return { times, deltas, share: share.learned, anchor, shares, skill };
}
