/**
 * BEST WEATHER — Wettercode für Modelle, die keinen nennen (IFS und das niederländische Modell)
 * Gerechnet wie bei Open-Meteo. Die Schwellen vergleichen wie dort mit einfacher Genauigkeit, sonst kippt der Code genau an der Grenze.
 */

const single = Math.fround;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Obergrenzen für leicht und mäßig, mm je Stunde */
const SHOWERS = [2.5, single(7.6)];
const RAIN_FROM = single(1.3);
const TRACE = single(0.01);
/** Obergrenzen für leicht und mäßig, cm je Stunde */
const SNOW = [single(0.2), single(0.8)];
const DRIZZLE = [0.5, 1];
const FOG_BELOW_M = 1000;
const THUNDER_FROM = 60;
const HAIL_FROM = 85;
/** Ab dieser Energie gilt Niederschlag als Schauer, auch wenn das Modell keine eigenen Schauer nennt. */
const SHOWERY_CAPE = 800;

/** @param {number} value @param {number[]} limits @param {number[]} codes */
const step = (value, limits, codes) => codes[limits.filter((limit) => value >= limit).length];

/**
 * Wie gewittrig es ist, 0 bis über 100.
 * @param {{ showers: number, precipitation: number, clouds: number, gusts: number, cape: number, inhibition: number, mixedLayer: number }} hour
 */
function thunderScore({ showers, precipitation, clouds, gusts, cape, inhibition, mixedLayer }) {
  if (cape <= 10 || clouds < 30 || inhibition > 250) return 0;
  const parts = [
    [0.25, clamp01((cape - 300) / 2200)],
    [0.15, inhibition <= 15 ? 1 : clamp01(1 - (inhibition - 15) / 135)],
    showers > 0 ? [0.25, Math.min(showers / 2, 1)] : [0.15, Math.min(precipitation / 3.2, 1)],
    [0.075, clamp01((mixedLayer - 300) / 1200)],
    [0.075, clamp01((gusts - 5) / 13)]
  ];
  let score = (100 * parts.reduce((sum, [weight, value]) => sum + weight * value, 0)) / parts.reduce((sum, [weight]) => sum + weight, 0);
  if (showers > 0.1 && cape > 300 && inhibition < 50) score = Math.min(score * 1.3, 100);
  if (showers <= 0) score *= 0.7;
  if (inhibition > 100) score *= 0.3;
  return score * (clouds >= 60 ? 1 : 0.6 + (0.4 * (clouds - 30)) / 30);
}

/**
 * @param {{ clouds: number, precipitation: number, snow: number, visibility: number, gusts?: number, showers?: number, cape?: number,
 *   inhibition?: number, mixedLayer?: number }} hour Ohne `cape` gibt es weder Schauer noch Gewitter.
 * @returns {number} NaN ohne Wolken oder Niederschlag
 */
export function weatherCodeOf({ clouds, precipitation, snow, visibility, gusts = 0, showers = 0, cape, inhibition = 0, mixedLayer = 0 }) {
  if (![clouds, precipitation, snow].every(Number.isFinite)) return NaN;
  const rain = single(precipitation);
  const snowfall = single(snow);
  if (cape !== undefined) {
    const score = thunderScore({ showers, precipitation, clouds, gusts, cape, inhibition, mixedLayer });
    if (score > THUNDER_FROM) return score > HAIL_FROM ? 96 : 95;
    if (showers > 0 || cape >= SHOWERY_CAPE) {
      if (snow >= 0.01) return snow >= 0.8 ? 86 : 85;
      if (rain >= RAIN_FROM) return step(rain, SHOWERS, [80, 81, 82]);
    }
  }
  if (snowfall >= TRACE) return step(snowfall, SNOW, [71, 73, 75]);
  if (rain >= RAIN_FROM) return step(rain, SHOWERS, [61, 63, 65]);
  if (rain >= TRACE) return step(rain, DRIZZLE, [51, 53, 55]);
  if (visibility <= FOG_BELOW_M) return 45;
  return [0, 1, 2, 3][clouds < 20 ? 0 : (clouds < 50 ? 1 : (clouds < 80 ? 2 : 3))];
}

/** Regen und Schnee gleicher Stärke */
const PAIRS = [[61, 71], [63, 73], [65, 75]];

/** Wettercode nach der Temperatur am Ort: Liegt er viel höher oder tiefer als die Zelle, fällt dort vielleicht das andere. */
export function codeAtHeight(code, temperature) {
  for (const [rain, snow] of PAIRS) {
    if (code === snow && temperature > 0) return rain;
    if (code === rain && temperature < 0) return snow;
  }
  return code;
}
