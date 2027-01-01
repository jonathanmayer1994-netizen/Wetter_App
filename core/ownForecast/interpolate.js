/**
 * BEST WEATHER — Zwischenwerte und Übergänge zwischen Modellen
 * Reihen sind Float64Array mit NaN für fehlende Werte.
 */

/** Gleichmäßige Kurve durch `b` und `c`; `a` und `d` sind die Nachbarn davor und danach, `t` läuft von 0 bis 1. */
export const curve = (a, b, c, d, t) => (((-a / 2 + 1.5 * b - 1.5 * c + d / 2) * t + (a - 2.5 * b + 2 * c - d / 2)) * t + (c - a) / 2) * t + b;

const orElse = (v, other) => (Number.isFinite(v) ? v : other);

/** Wert einer Reihe bei der gebrochenen Stelle `at`. */
export function curveAt(values, at) {
  const i = Math.floor(at);
  if (i === at) return values[i];
  const [b, c] = [values[i], values[i + 1]];
  return curve(orElse(values[i - 1], b), b, c, orElse(values[i + 2], c), at - i);
}

/** Auf Stufen gerundet, halbe Stufen vom Nullpunkt weg */
export const roundTo = (value, perUnit) => (Math.sign(value) * Math.floor(Math.abs(value) * perUnit + 0.5)) / perUnit;

/** So viele Stunden vor dem Ende des genaueren Modells beginnt der Übergang zum nächsten. */
const BLEND_HOURS = 3;

/**
 * Ergänzt, was `high` fehlt, aus `low`. In den letzten Stunden vor einer Lücke gehen beide gleitend ineinander über.
 * @param {Float64Array} high
 * @param {Float64Array} low
 * @param {boolean} isSmooth Codes und UV-Index wechseln ohne Übergang
 */
export function fillFrom(high, low, isSmooth) {
  const result = high.slice();
  let since = BLEND_HOURS;
  for (let i = result.length - 1; i >= 0; i--) {
    since++;
    if (Number.isNaN(low[i])) continue;
    if (Number.isNaN(result[i])) {
      since = 0;
      result[i] = low[i];
    } else if (isSmooth && since <= BLEND_HOURS) {
      result[i] = (low[i] * (BLEND_HOURS + 1 - since) + result[i] * since) / (BLEND_HOURS + 1);
    }
  }
  return result;
}

/** Tiefster und höchster Wert der gleichmäßigen Kurve in der Stunde vor jedem Zeitpunkt. */
export function hourlyExtremes(values) {
  const min = new Float64Array(values.length).fill(NaN);
  const max = min.slice();
  for (let i = 1; i < values.length; i++) {
    const [b, c] = [values[i - 1], values[i]];
    if (!Number.isFinite(b) || !Number.isFinite(c)) continue;
    const startSlope = (c - orElse(values[i - 2], b)) / 2;
    const endSlope = (orElse(values[i + 1], c) - b) / 2;
    const cubic = 2 * (b - c) + startSlope + endSlope;
    const square = 3 * (c - b) - 2 * startSlope - endSlope;
    const at = (t) => ((cubic * t + square) * t + startSlope) * t + b;
    const root = Math.sqrt(square * square - 3 * cubic * startSlope);
    const turns = cubic ? [(-square - root) / (3 * cubic), (-square + root) / (3 * cubic)] : [-startSlope / (2 * square)];
    const reached = [b, c, ...turns.filter((t) => t > 0 && t < 1).map(at)];
    min[i] = Math.min(...reached);
    max[i] = Math.max(...reached);
  }
  return { min, max };
}
