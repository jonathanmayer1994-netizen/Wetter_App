/**
 * BEST WEATHER — Niederschlagsart und Wärmeempfinden (reine Funktionen)
 *
 * Eine Quelle für die ganze App: Ob Regen, Schnee, Schneeregen oder Glatteis fällt, sagen Wettercode und Mengen des
 * Modells. Für hohe Orte sind sie vorher schon berichtigt, siehe snowAtHeight.js.
 */

/**
 * Gefühlte Temperatur (°C) nach Steadman, dieselbe Formel wie bei Open-Meteo.
 * @param {number} tempC
 * @param {number} [rhPct=65]
 * @param {number} [windKmh=10]
 * @returns {number | null}
 */
export function computeApparentTemp(tempC, rhPct = 65, windKmh = 10) {
  if (typeof tempC !== 'number' || Number.isNaN(tempC)) return null;
  const rh = Math.max(1, Math.min(100, (typeof rhPct === 'number' && !Number.isNaN(rhPct)) ? rhPct : 65));
  const windMs = Math.max(0, ((typeof windKmh === 'number' && !Number.isNaN(windKmh)) ? windKmh : 10) / 3.6);
  const e = (rh / 100) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  return Math.round((tempC + 0.33 * e - 0.70 * windMs - 4.00) * 10) / 10;
}

/**
 * Taupunkt (°C) nach Magnus, Werte von Sonntag (1990).
 * @param {number} tempC
 * @param {number} [rhPct]
 * @returns {number | null} null ohne Feuchte
 */
export function computeDewPoint(tempC, rhPct) {
  if (!Number.isFinite(tempC) || !Number.isFinite(rhPct)) return null;
  const rh = Math.max(1, Math.min(100, rhPct));
  const a = 17.625;
  const b = 243.04;
  const gamma = Math.log(rh / 100) + (a * tempC) / (b + tempC);
  return Math.round(((b * gamma) / (a - gamma)) * 10) / 10;
}

/** @typedef {'dry' | 'rain' | 'sleet' | 'snow' | 'freezing_rain'} PrecipPhase */

/** Gefrierender Regen und Sprühregen */
export const FREEZING_CODES = new Set([56, 57, 66, 67]);
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
const SLEET_CODES = new Set([68, 69]);
const RAIN_CODES = new Set([51, 53, 55, 61, 63, 65, 80, 81, 82, 95, 96, 99]);
/** Ab dieser Menge flüssigen Niederschlags in einer Stunde (mm) gilt gefrierender Regen als Glatteis. */
const GLAZE_MM = 0.1;
/** So viel Schnee (cm) ergibt bei Open-Meteo ein Millimeter Wasser. */
export const SNOW_CM_PER_MM = 0.7;

/** Nennt der Wettercode irgendeinen Niederschlag? */
export const isPrecipCode = (code) => FREEZING_CODES.has(code) || SNOW_CODES.has(code) || SLEET_CODES.has(code) || RAIN_CODES.has(code);
/** Regen, Schneeregen oder Schnee ohne Gewitter und ohne Glatteis: Was davon fällt, hängt nur von der Höhe ab. */
export const isPlainPrecipCode = (code) => isPrecipCode(code) && code < 95 && !FREEZING_CODES.has(code);

const amount = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null);

/**
 * Niederschlagsart laut Modell oder null, wenn der Code keinen Niederschlag nennt. Alle Mengen gehören zum selben Zeitraum.
 * @param {number | null | undefined} code
 * @param {{ precipMm?: number | null, snowCm?: number | null }} [amounts]
 * @returns {PrecipPhase | null}
 */
export function phaseFromCode(code, { precipMm = null, snowCm = null } = {}) {
  if (typeof code !== 'number') return null;
  if (SLEET_CODES.has(code)) return 'sleet';
  const snowMm = (amount(snowCm) ?? 0) / SNOW_CM_PER_MM;
  const rain = amount(precipMm) === null ? null : Math.max(0, precipMm - snowMm);
  if (FREEZING_CODES.has(code)) return snowMm >= 0.05 && rain !== null && rain < GLAZE_MM ? 'snow' : 'freezing_rain';
  const isMixed = snowMm >= 0.15 && rain !== null && rain >= 0.15;
  if (SNOW_CODES.has(code)) return isMixed ? 'sleet' : 'snow';
  if (RAIN_CODES.has(code)) return isMixed ? 'sleet' : (snowMm >= 0.15 && rain !== null ? 'snow' : 'rain');
  return null;
}

/**
 * Gefahr durch gefrierenden Regen in einer Stunde: 2 = Glatteis, es fällt messbar flüssiger Niederschlag oder die Menge ist unbekannt;
 * 1 = Glätte möglich, der Code nennt gefrierenden Regen ohne messbare Menge oder bei Schneefall; 0 = nichts davon.
 * Geprüft an 35 DWD-Stationen über zwei Winter: Stufe 2 traf in 61 % der Stunden zu (unter 700 m in 85 %), Stufe 1 in 32 %.
 * @returns {0 | 1 | 2}
 */
export function glazeLevel(code, precipMm = null, snowCm = null) {
  if (!FREEZING_CODES.has(code)) return 0;
  if (amount(precipMm) === null) return 2;
  return precipMm >= GLAZE_MM && phaseFromCode(code, { precipMm, snowCm }) === 'freezing_rain' ? 2 : 1;
}

/** Bis zu diesem Rest (mm) ist ein Unterschied zwischen Schnee und Niederschlag nur gerundet. */
const ROUNDING_MM = 0.06;

/** Anteil des Niederschlags, der als Schnee fällt; null, wenn im selben Zeitraum gar keiner vorhergesagt ist. */
export function snowShareOf(snowCm, precipMm) {
  if (amount(snowCm) === null || !(precipMm > 0)) return null;
  const liquid = precipMm - snowCm / SNOW_CM_PER_MM;
  return liquid < ROUNDING_MM ? 1 : 1 - liquid / precipMm;
}

/** Schnee (cm/h), der bei diesem Anteil zu einer Niederschlagsrate (mm/h) gehört */
export const snowAmount = (rate, share) => (amount(rate) === null || share === null ? null : rate * share * SNOW_CM_PER_MM);

/** Abnahme der Temperatur mit der Höhe, wie Open-Meteo sie beim Anpassen an die Geländehöhe ansetzt (°C je Meter). */
export const LAPSE_RATE = 0.0065;
/** Die Feuchtkugeltemperatur nimmt in feuchter Luft etwas langsamer ab. */
export const WET_BULB_LAPSE_RATE = 0.0056;

/** Anteil Schnee je Niederschlagsart */
export const SNOW_SHARE = Object.freeze({ rain: 0, freezing_rain: 0, sleet: 0.45, snow: 1 });

/**
 * Schneeanteil nach der Feuchtkugeltemperatur, für Punkte zwischen den Modellorten der Karte. Die Schneefallgrenze liegt bei 1 °C.
 * Wie in snowAtHeight.js fällt 100 m darüber und darunter beides, das sind 0,6 °C.
 */
export const snowShareFromWetBulb = (wetBulbC) => Math.max(0, Math.min(1, 0.86 - 0.41 * wetBulbC));

/** @returns {'rain' | 'sleet' | 'snow'} */
export const phaseFromSnowShare = (share) => (share >= 0.68 ? 'snow' : (share >= 0.22 ? 'sleet' : 'rain'));

/** Feuchtkugeltemperatur, die zur genannten Niederschlagsart passt; passt sie schon, bleibt sie unverändert. */
export function wetBulbForPhase(phase, wetBulbC) {
  if (phase === 'snow') return Math.min(wetBulbC, 0.2);
  if (phase === 'sleet') return Math.max(0.6, Math.min(1.4, wetBulbC));
  return Math.max(wetBulbC, 1.8);
}

/** Darstellung je Niederschlagsart; `label` ist kurz genug für die Stundenkacheln. Glatteis ist eine Weggefahr, kein Wetter. */
const PHASE_META = Object.freeze({
  snow: { icon: '❄️', label: 'Schnee', longLabel: 'Schneefall', color: 'var(--snow)' },
  sleet: { icon: '🌨️', label: 'Schneeregen', longLabel: 'Schneeregen', color: 'var(--sleet)' },
  rain: { icon: '💧', label: 'Regen', longLabel: 'Regen', color: 'var(--rain)' },
  freezing_rain: { icon: '🌧️', label: 'Gefr. Regen', longLabel: 'Gefrierender Regen', color: 'var(--ice)' }
});

export const describePhase = (phase) => PHASE_META[phase] || PHASE_META.rain;
