/**
 * BEST WEATHER — Legende und Ebenennamen der Karte
 * Die Legende ist eine flache Leiste neben dem Info-Knopf: Titel, Farbfelder, höchstens ein kurzer Hinweis.
 * Die Farben kommen aus denselben Tabellen, mit denen die Karte zeichnet.
 */

import { convertTemp } from '../../core/forecastIndex.js';
import { formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { isMapCurrentlyDark } from '../mapSolar.js';
import { CAPE_COLORS, POLLEN_COLORS, TEMP_COLORS, temperatureColor } from './fieldLayers.js';
import { PRECIP_CLASSES, tierColor } from './precipColors.js';
import { WIND_COLORS, windColor } from './windLayer.js';

/** Name, Symbol und Kurztext je Wetterebene, wie im Menü der Karte. */
export const OVERLAYS = {
  precip: { icon: '🌧️', name: 'Regen und Schnee', subtitle: 'Radar und Vorhersage' },
  wind: { icon: '💨', name: 'Wind', subtitle: 'Mit Böen, in 10 m Höhe' },
  lightning: { icon: '⚡', name: 'Gewitter', subtitle: 'Neigung laut Modell' },
  clouds: { icon: '☁️', name: 'Bewölkung', subtitle: 'Bedeckung in %' },
  temp: { icon: '🌡️', name: 'Temperatur', subtitle: 'An die Geländehöhe angepasst' },
  pressure: { icon: '⏲️', name: 'Luftdruck', subtitle: 'Auf Meereshöhe' },
  pollen: { icon: '🌿', name: 'Pollenflug', subtitle: 'Belastung und Wind' }
};

const rgb = (/** @type {number[]} */ [r, g, b]) => `rgb(${r}, ${g}, ${b})`;

/** Farbfelder nebeneinander, darunter je eine kurze Beschriftung. @param {Array<[string, string]>} entries Farbe und Text */
const scale = (entries) => `<ul class="map-legend-scale">${entries.map(([color, label]) => `<li><i style="background:${color}"></i>${label}</li>`).join('')}</ul>`;

const chip = (color, label) => `<span class="map-legend-chip"><i style="background:${color}"></i>${label}</span>`;

function precipLegend(isDark) {
  const hasPhase = state.map.precipPhaseEnabled !== false;
  // Feinere Abstufungen einer Stärke stehen nebeneinander im selben Farbfeld
  const swatch = (tiers) => `linear-gradient(90deg, ${tiers.map((tier, i) => `${rgb(tierColor(tier, 1, isDark))} ${(i / tiers.length) * 100}% ${((i + 1) / tiers.length) * 100}%`).join(', ')})`;
  const steps = PRECIP_CLASSES.map(({ name, until, tiers }) => /** @type {[string, string]} */ ([
    swatch(tiers), until ? `${name} <span>bis ${formatNumber(until, until % 1 ? 1 : 0)}</span>` : name
  ]));
  return {
    title: hasPhase ? 'Regen in mm/h' : 'Niederschlag in mm/h',
    body: scale(steps),
    notes: [
      hasPhase ? chip(rgb(tierColor(1, 2, isDark)), 'Schneeregen') + chip(rgb(tierColor(1, 3, isDark)), 'Schnee') : '',
      state.map.showStratusOverlay !== false ? chip('var(--map-fog)', 'Tiefe Wolken') : ''
    ]
  };
}

/** Je Ebene: Titel mit Einheit, Farbfelder und höchstens ein kurzer Hinweis. */
function legendOf(overlay) {
  const isDark = isMapCurrentlyDark();
  if (overlay === 'precip') return precipLegend(isDark);
  if (overlay === 'wind') {
    return { title: 'Wind in km/h', body: scale(WIND_COLORS.map(([from]) => [windColor(from, isDark), `ab ${from}`])), notes: ['An Graten oft stärker'] };
  }
  if (overlay === 'temp') {
    const steps = TEMP_COLORS.map(([celsius]) => /** @type {[string, string]} */ ([temperatureColor(celsius), `${Math.round(convertTemp(celsius))}°`]));
    return { title: 'Temperatur', body: scale(steps), notes: ['Gestrichelt: 0-Grad-Linie'] };
  }
  if (overlay === 'clouds') {
    const shade = isDark ? '226, 232, 240' : '71, 85, 105';
    const steps = [25, 50, 75, 100].map((cover) => /** @type {[string, string]} */ ([`rgba(${shade}, ${((cover - 8) / 92) * 0.9})`, `${cover}`]));
    return { title: 'Bewölkung in %', body: scale(steps), notes: [] };
  }
  if (overlay === 'pressure') {
    const steps = [[985, '239, 68, 68', 0.8], [1000, '239, 68, 68', 0.4], [1013, '148, 163, 184', 0.25], [1025, '59, 130, 246', 0.4], [1040, '59, 130, 246', 0.8]]
      .map(([p, color, alpha]) => /** @type {[string, string]} */ ([`rgba(${color}, ${alpha})`, `${p}`]));
    return { title: 'Luftdruck in hPa', body: scale(steps), notes: ['H Hoch, T Tief'] };
  }
  if (overlay === 'lightning') {
    const steps = CAPE_COLORS.slice(1).map(([cape, color]) => /** @type {[string, string]} */ ([rgb(color), formatNumber(cape)]));
    return { title: 'Gewitterenergie in J/kg', body: scale(steps), notes: ['Vorhersage, keine Blitzmessung'] };
  }
  const levels = ['gering', 'mäßig', 'hoch', 'sehr hoch'].map((name, i) => /** @type {[string, string]} */ ([rgb(POLLEN_COLORS[i]), name]));
  return { title: 'Pollenbelastung', body: scale(levels), notes: ['Nur in Europa'] };
}

export function updateMapLegend(overlay = state.map.activeOverlay) {
  const title = document.getElementById('map-legend-title');
  const body = document.getElementById('map-legend-body');
  const notes = document.getElementById('map-legend-notes');
  if (!title || !body || !notes) return;
  const legend = legendOf(OVERLAYS[overlay] ? overlay : 'precip');
  title.textContent = legend.title;
  body.innerHTML = legend.body;
  notes.innerHTML = legend.notes.join('');
}
