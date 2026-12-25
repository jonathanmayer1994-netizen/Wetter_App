/**
 * BEST WEATHER — Wettersymbol der Karte
 * Eine einzige Quelle für Zeitleiste, Zeit-Vorschau und Ortskarte, damit nie zwei Symbole
 * einander widersprechen. Der auf der Karte sichtbare Niederschlag geht dem Wettercode vor.
 */

import { WMO_CODES } from './constants.js';

/** Ab dieser Rate (mm/h) zeichnet die Karte Niederschlag. */
const WET_MM_H = 0.04;

/** @param {number} rate */
export function formatPrecipRate(rate) {
  const r = Number(rate) || 0;
  if (r < WET_MM_H) return '0 mm/h';
  return r < 0.1 ? '< 0.1 mm/h' : `${r.toFixed(1)} mm/h`;
}

const WET = {
  snow: { icon: '❄️', label: 'Schneefall' },
  sleet: { icon: '🌨️', label: 'Schneeregen' },
  rain: { icon: '🌧️', label: 'Regen' }
};

/**
 * @param {{ precip?: number, snow?: number, precipPhase?: string, weatherCode?: number, cloudCover?: number, isDay?: boolean } | null | undefined} w
 * @returns {{ phase: 'dry' | 'rain' | 'sleet' | 'snow', icon: string, label: string }}
 */
export function describeMapWeather(w) {
  if (!w) return { phase: 'dry', icon: '–', label: 'Keine Daten' };
  const code = Number(w.weatherCode);
  const info = WMO_CODES[code];
  const isThunder = code >= 95;

  if (Number(w.precip) >= WET_MM_H) {
    const phase = w.precipPhase === 'snow' || w.precipPhase === 'sleet'
      ? w.precipPhase
      : (Number(w.snow) >= 0.02 && w.precipPhase !== 'rain' && w.precipPhase !== 'trace' ? 'snow' : 'rain');
    if (isThunder) return { phase, icon: info?.icon || '⛈️', label: info?.label || 'Gewitter' };
    return { phase, ...WET[phase] };
  }

  // Trocken auf der Karte: Ein Regen- oder Schneecode würde 0 mm/h widersprechen, dann zählt die Bewölkung
  const clouds = Number(w.cloudCover);
  const dryCode = info && (code <= 48 || isThunder)
    ? code
    : (clouds >= 80 ? 3 : (clouds >= 45 ? 2 : (clouds >= 20 ? 1 : 0)));
  const dry = WMO_CODES[dryCode];
  return { phase: 'dry', icon: w.isDay === false ? dry.iconNight : dry.icon, label: dry.label };
}
