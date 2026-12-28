/**
 * BEST WEATHER — Werte der Karte
 *
 * Bild, Zeitleiste und Ortskarte lesen hier dieselben Werte: das Radar, wo es misst, sonst das Wettermodell. Für den
 * gewählten Ort gilt seine eigene Vorhersage, für angetippte Punkte das Mittel der umliegenden Modellpunkte.
 */

import { WET_RATE, describeConditions, weatherAt } from '../../core/conditions.js';
import { finite } from '../../core/metrics.js';
import { LAPSE_RATE, WET_BULB_LAPSE_RATE, isPlainPrecipCode, phaseFromCode, wetBulbForPhase } from '../../core/physics/precipAndComfort.js';
import { getSolarPosition } from '../../core/solarEngine.js';
import { state } from '../../core/state.js';
import { ModelGrid } from './modelGrid.js';
import { nearestPoint, sampleLayer } from './pointGrid.js';
import { precipitationAt } from './precipLayer.js';
import { RainGrid, sampleRain } from './rainGrid.js';
import { surfaceHeight } from './terrainView.js';

/** Umkreis in Grad, in dem die eigene Vorhersage des gewählten Ortes in das Gitter einfließt. */
const HOME_RADIUS = { inRaster: 0.015, min: 0.03, max: 0.25, share: 0.35 };

/** @returns {import('./pointGrid.js').Bounds} */
export function mapBounds() {
  const b = state.map.instance.getBounds();
  return { south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() };
}

/** Werte des Wettermodells für den sichtbaren Ausschnitt oder null. */
export const modelField = (ms) => (state.map.instance ? ModelGrid.fieldAt(ms, mapBounds()) : null);

/**
 * Eigene Vorhersage des gewählten Ortes als zusätzlicher Stützpunkt im Gitter des Niederschlagsbilds. `wetBulbShift` passt
 * die Feuchtkugeltemperatur so an, dass am Ort seine Niederschlagsart herauskommt; darüber und darunter gilt weiter die Höhe.
 */
function homeSupport(ms, field, rain) {
  if (!field) return null;
  const place = state.currentLocation;
  const own = state.weatherData ? weatherAt(state.weatherData, ms) : null;
  if (!finite(own?.rate) || !finite(place?.lat)) return null;
  const phase = (own.rate >= WET_RATE && phaseFromCode(own.code, { precipMm: own.rate, snowCm: own.snowCm })) || own.wetPhase;
  const height = surfaceHeight(finite(place.elevation) ? place.elevation : NaN, sampleLayer(field, 'elevation', place.lat, place.lon));
  const wetBulb = sampleLayer(field, 'seaWetBulb', place.lat, place.lon) - height * WET_BULB_LAPSE_RATE;
  const wetBulbShift = !phase || Number.isNaN(wetBulb) ? 0 : wetBulbForPhase(phase, wetBulb) - wetBulb;
  // Das 1-km-Raster ist rund um den Ort genauer als ein weiter Übergang
  const radius = rain && !Number.isNaN(sampleRain(rain, place.lat, place.lon)) ? HOME_RADIUS.inRaster : Math.max(HOME_RADIUS.min, Math.min(HOME_RADIUS.max, field.lattice.step * HOME_RADIUS.share));
  return { lat: place.lat, lon: place.lon, rate: own.rate, wetBulbShift, radius };
}

function precipMoment(frame) {
  const field = modelField(frame.timestampMs);
  const rain = state.map.instance ? RainGrid.windowAt(frame.timestampMs, mapBounds()) : null;
  return { radarPath: frame.radarPath, field, rain, home: homeSupport(frame.timestampMs, field, rain) };
}

/** Niederschlag der beiden Zeitschritte, zwischen denen die Zeitleiste steht. */
export const precipMoments = ({ frameA, frameB, morphAlpha }) => ({
  a: precipMoment(frameA), b: frameB ? precipMoment(frameB) : null, alpha: morphAlpha
});

/**
 * Modellwerte eines angetippten Punktes, die Temperatur auf seine Höhe umgerechnet. Ob dort Regen oder Schnee fällt, sagt
 * wie im Bild die Höhe und nicht der Code des nächsten Gitterpunkts, der viel tiefer liegen kann.
 */
function gridWeather({ lat, lon, elevation }, ms, rate) {
  const field = modelField(ms);
  if (!field) return null;
  const at = (name) => {
    const value = sampleLayer(field, name, lat, lon);
    return Number.isNaN(value) ? null : value;
  };
  const height = finite(elevation) ? elevation : at('elevation');
  const [seaTemp, u, v] = [at('seaTemp'), at('u'), at('v')];
  const nearest = nearestPoint(field, lat, lon);
  return {
    elevation: height,
    temp: seaTemp === null || height === null ? null : seaTemp - height * LAPSE_RATE,
    wind: at('speed'), gusts: at('gusts'), cloudCover: at('clouds'), rate,
    windDeg: u === null || v === null ? null : ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360,
    code: nearest && !isPlainPrecipCode(nearest.code) ? nearest.code : null,
    isDay: getSolarPosition(ms, lat, lon).altitude > -0.833
  };
}

/**
 * Wetter am angetippten Punkt oder am gewählten Ort zur Zeit der Zeitleiste. Fehlende Werte sind null.
 * @param {ReturnType<typeof import('./mapTimeline.js').getInterpolatedRadarSpec>} spec
 */
export function pointWeather(spec) {
  const tapped = state.map.inspectedPoint;
  const place = tapped || state.currentLocation;
  const ms = spec.frame.timestampMs;
  const precip = precipitationAt(place.lat, place.lon, precipMoments(spec), finite(place.elevation) ? place.elevation : NaN);
  const isRadar = precip.source === 'radar';
  const grid = tapped ? gridWeather(tapped, ms, precip.rate) : null;
  const own = tapped ? null : weatherAt(state.weatherData, ms, isRadar ? precip.rate : null);
  const values = grid || own;
  const rate = values?.rate ?? precip.rate;
  const hasData = Boolean(values) || rate !== null;
  const condition = values || rate >= WET_RATE
    ? describeConditions({ code: null, isDay: true, ...values, rate, wetPhase: precip.phase ?? own?.wetPhase ?? null })
    : { icon: '–', label: 'Keine Daten', phase: 'dry' };
  return {
    isTapped: Boolean(tapped), place, hasData, rate, ...condition,
    elevation: finite(place.elevation) ? place.elevation : (grid?.elevation ?? null),
    temp: values?.temp ?? null, wind: values?.wind ?? null, gusts: values?.gusts ?? null, windDeg: values?.windDeg ?? null,
    cloudCover: values?.cloudCover ?? null,
    source: isRadar ? spec.frame.kind : (hasData ? 'model' : null),
    isRaster: precip.source === 'raster'
  };
}
