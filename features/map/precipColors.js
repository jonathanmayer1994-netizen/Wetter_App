/**
 * BEST WEATHER — Farben der Niederschlagskarte
 *
 * Wenige, große Stufen: vier Farben für Regen, je eine für Schneeregen und Schnee. Wie stark es schneit, zeigt die Dichte
 * der Flocken in precipLayer.js. Genaue Mengen nennt die Karte zum angetippten Punkt.
 */

import { HEAVY_RATE, MODERATE_RATE, WET_RATE } from '../../core/conditions.js';

/** Ab dieser Rate (mm/h) warnt der Deutsche Wetterdienst vor Unwetter durch Starkregen. */
const VERY_HEAVY_RATE = 25;
/** Untergrenzen der Farbstufen 2 bis 4 in mm/h; Stufe 1 beginnt bei WET_RATE. */
export const PRECIP_STEPS = Object.freeze([MODERATE_RATE, HEAVY_RATE, VERY_HEAVY_RATE]);

const RAIN = {
  dark: [[92, 178, 255, 118], [30, 78, 232, 156], [250, 196, 24, 188], [226, 36, 44, 204]],
  light: [[60, 146, 246, 158], [22, 66, 214, 158], [245, 180, 14, 190], [212, 28, 36, 204]]
};
const SLEET = { dark: [44, 200, 176, 142], light: [16, 166, 146, 146] };
const SNOW = { dark: [222, 242, 255, 158], light: [150, 214, 250, 168] };

/** Farbstufe 0 (trocken) bis 4. */
export function precipTier(rate) {
  if (!(rate >= WET_RATE)) return 0;
  let tier = 1;
  while (tier <= PRECIP_STEPS.length && rate >= PRECIP_STEPS[tier - 1]) tier++;
  return tier;
}

/** 1 Regen, 2 Schneeregen, 3 Schnee */
export const phaseIndex = (snowShare) => (snowShare >= 0.68 ? 3 : (snowShare >= 0.22 ? 2 : 1));

/** Farbe einer Stufe als [r, g, b, a]. */
export function tierColor(tier, phase, isDark) {
  const mode = isDark ? 'dark' : 'light';
  if (phase === 3) return SNOW[mode];
  return phase === 2 ? SLEET[mode] : RAIN[mode][tier - 1];
}

const EDGE = 0.65;
const smooth01 = (t) => {
  const c = t <= 0 ? 0 : (t >= 1 ? 1 : t);
  return c * c * (3 - 2 * c);
};
/** Anteil der höheren Stufe an der Farbgrenze, etwa einen Bildpunkt breit geglättet. */
const coverage = (distance) => (distance <= -EDGE ? 0 : (distance >= EDGE ? 1 : smooth01(distance / (2 * EDGE) + 0.5)));

const mix = (out, color, share) => {
  for (let i = 0; i < 4; i++) out[i] += (color[i] - out[i]) * share;
};

/** Farbe einer Stufe, an der Grenze der Niederschlagsarten geglättet. */
function phaseColor(tier, snowShare, slope, isDark, out) {
  const base = tierColor(tier, 1, isDark);
  for (let i = 0; i < 4; i++) out[i] = base[i];
  const width = Math.min(Math.max(slope, 1e-4), 0.28);
  mix(out, tierColor(tier, 2, isDark), coverage((snowShare - 0.22) / width));
  mix(out, tierColor(tier, 3, isDark), coverage((snowShare - 0.68) / width));
}

const band = [0, 0, 0, 0];

/**
 * Farbe eines Bildpunkts mit geglätteten Stufengrenzen.
 * @param {number} rate mm/h
 * @param {number} rateSlope Änderung der Rate je Bildpunkt
 * @param {number} snowShare
 * @param {number} snowSlope Änderung des Schneeanteils je Bildpunkt
 * @param {boolean} isDark
 * @param {number[]} out [r, g, b, a]
 */
export function precipColor(rate, rateSlope, snowShare, snowSlope, isDark, out) {
  const slope = Math.max(rateSlope, 1e-6);
  const wet = coverage((rate - WET_RATE) / slope);
  if (wet === 0) {
    out[3] = 0;
    return;
  }
  let top = 0;
  while (top < PRECIP_STEPS.length && (rate - PRECIP_STEPS[top]) / slope > -EDGE) top++;
  let bottom = top;
  while (bottom > 0 && (rate - PRECIP_STEPS[bottom - 1]) / slope < EDGE) bottom--;
  phaseColor(bottom + 1, snowShare, snowSlope, isDark, out);
  for (let tier = bottom + 2; tier <= top + 1; tier++) {
    phaseColor(tier, snowShare, snowSlope, isDark, band);
    mix(out, band, coverage((rate - PRECIP_STEPS[tier - 2]) / slope));
  }
  out[3] *= wet;
}
