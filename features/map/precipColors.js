/**
 * BEST WEATHER — Farben der Niederschlagskarte
 *
 * Vier benannte Stärken wie in der Vorhersage. Leichter und mäßiger Regen haben darin feinere Abstufungen, sonst wäre ein
 * Landregen auf der Karte eine einzige Fläche. Schneeregen und Schnee werden mit der Stärke deckender. Genaue Mengen nennt die
 * Karte zum angetippten Punkt.
 */

import { HEAVY_RATE, MODERATE_RATE, WET_RATE } from '../../core/conditions.js';

/** Ab dieser Rate (mm/h) warnt der Deutsche Wetterdienst vor Unwetter durch Starkregen. */
const VERY_HEAVY_RATE = 25;
/** Untergrenzen der Farbstufen ab der zweiten in mm/h; Stufe 1 beginnt bei WET_RATE und ist kaum mehr als Niesel. */
export const PRECIP_STEPS = Object.freeze([0.3, 1, MODERATE_RATE, 5, HEAVY_RATE, VERY_HEAVY_RATE]);
/** Benannte Stärken mit ihrer Obergrenze und ihren Farbstufen */
export const PRECIP_CLASSES = Object.freeze([
  { name: 'leicht', until: MODERATE_RATE, tiers: [1, 2, 3] },
  { name: 'mäßig', until: HEAVY_RATE, tiers: [4, 5] },
  { name: 'stark', until: VERY_HEAVY_RATE, tiers: [6] },
  { name: 'sehr stark', until: null, tiers: [7] }
]);

const RAIN = {
  dark: [[132, 200, 255, 72], [92, 178, 255, 118], [54, 130, 250, 146], [30, 78, 232, 166], [24, 44, 176, 188], [250, 196, 24, 188], [226, 36, 44, 204]],
  light: [[112, 180, 250, 112], [60, 146, 246, 158], [38, 108, 232, 158], [22, 66, 214, 164], [18, 38, 150, 178], [245, 180, 14, 190], [212, 28, 36, 204]]
};
/** Deckkraft von Schneeregen und Schnee je Farbstufe */
const FROZEN_ALPHA = [96, 132, 160, 182, 200, 214, 224];
const SLEET = { dark: [44, 200, 176], light: [16, 166, 146] };
const SNOW = { dark: [222, 242, 255], light: [150, 214, 250] };
const withAlpha = (/** @type {number[]} */ color) => FROZEN_ALPHA.map((alpha) => [...color, alpha]);
/** Farben je Darstellung, Art (Regen, Schneeregen, Schnee) und Stufe */
const COLORS = {
  dark: [RAIN.dark, withAlpha(SLEET.dark), withAlpha(SNOW.dark)],
  light: [RAIN.light, withAlpha(SLEET.light), withAlpha(SNOW.light)]
};

/** Farbstufe 0 (trocken) bis 7. */
export function precipTier(rate) {
  if (!(rate >= WET_RATE)) return 0;
  let tier = 1;
  while (tier <= PRECIP_STEPS.length && rate >= PRECIP_STEPS[tier - 1]) tier++;
  return tier;
}

/** 1 Regen, 2 Schneeregen, 3 Schnee */
export const phaseIndex = (snowShare) => (snowShare >= 0.68 ? 3 : (snowShare >= 0.22 ? 2 : 1));

/** Farbe einer Stufe als [r, g, b, a]. */
export const tierColor = (tier, phase, isDark) => COLORS[isDark ? 'dark' : 'light'][phase - 1][tier - 1];

const EDGE = 0.65;
/** Ab diesem Abstand von der Grenze ist die Niederschlagsart eindeutig (größte Breite des Übergangs). */
const PHASE_EDGE = EDGE * 0.28;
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
 * @returns {number} Anteil des Bildpunkts, der nass ist (0 bis 1)
 */
export function precipColor(rate, rateSlope, snowShare, snowSlope, isDark, out) {
  const slope = Math.max(rateSlope, 1e-6);
  const wet = coverage((rate - WET_RATE) / slope);
  if (wet === 0) {
    out[3] = 0;
    return 0;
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
  return wet;
}

/**
 * Farbstufe und Art, wenn eine Fläche dazwischen keine Grenze enthält, als `[Stufe, Art]`; sonst null. Solche Flächen
 * lassen sich in einem Zug füllen und sehen genauso aus wie Punkt für Punkt gerechnet.
 * @param {number} reach größte Änderung der Rate über die halbe Breite des Übergangs
 */
export function solidTier(minRate, maxRate, minSnow, maxSnow, reach) {
  const tier = precipTier(minRate - reach);
  if (tier !== precipTier(maxRate + reach) || tier === 0) return null;
  if (maxSnow <= 0.22 - PHASE_EDGE) return [tier, 1];
  if (minSnow >= 0.68 + PHASE_EDGE) return [tier, 3];
  return minSnow >= 0.22 + PHASE_EDGE && maxSnow <= 0.68 - PHASE_EDGE ? [tier, 2] : null;
}
/** Breite des halben Übergangs in Bildpunkten */
export const TIER_EDGE = EDGE;
