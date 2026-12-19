/**
 * BEST WEATHER — Pure Precipitation Phase & Thermal Comfort Physics
 * Extracted from microEngine.js (Strangler-Fig P4) for reuse & unit testing.
 */
import { computeWetBulbTemp } from '../alpinePhysics.js';

/**
 * Steadman apparent temperature (°C), matching Open-Meteo's formula.
 * @param {number} tempC
 * @param {number} [rhPct=65]
 * @param {number} [windKmh=10]
 * @returns {number}
 */
export function computeApparentTemp(tempC, rhPct = 65, windKmh = 10) {
  if (typeof tempC !== 'number' || Number.isNaN(tempC)) return 0;
  const rh = Math.max(1, Math.min(100, (typeof rhPct === 'number' && !Number.isNaN(rhPct)) ? rhPct : 65));
  const windMs = Math.max(0, ((typeof windKmh === 'number' && !Number.isNaN(windKmh)) ? windKmh : 10) / 3.6);
  const e = (rh / 100) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  return Math.round((tempC + 0.33 * e - 0.70 * windMs - 4.00) * 10) / 10;
}

/**
 * Magnus-Tetens dew point (°C) per Sonntag (1990).
 * @param {number} tempC
 * @param {number} [rhPct=65]
 * @returns {number}
 */
export function computeDewPoint(tempC, rhPct = 65) {
  if (typeof tempC !== 'number' || Number.isNaN(tempC)) return 0;
  const rh = Math.max(1, Math.min(100, (typeof rhPct === 'number' && !Number.isNaN(rhPct)) ? rhPct : 65));
  const a = 17.625;
  const b = 243.04;
  const gamma = Math.log(rh / 100) + (a * tempC) / (b + tempC);
  return Math.round(((b * gamma) / (a - gamma)) * 10) / 10;
}

/**
 * Thermodynamic precipitation phase classifier (dry / rain / sleet / snow).
 * @param {{ tempC?: number, rhPct?: number, precipMm?: number, rainMm?: number, snowCm?: number, elevation?: number, freezingLevelM?: number | null, wCode?: number }} [params]
 * @returns {{ wetBulbC: number, snowRatio: number, phase: 'dry' | 'rain' | 'sleet' | 'snow' }}
 */
export function classifyPrecipPhase({
  tempC = 5,
  rhPct = 88,
  precipMm = 0,
  rainMm = 0,
  snowCm = 0,
  elevation = 500,
  freezingLevelM = null,
  wCode = 0
} = {}) {
  const pressureHpa = 1013.25 * Math.pow(Math.max(0.2, 1 - (2.25577e-5 * elevation)), 5.25588);
  const wetBulbC = computeWetBulbTemp(tempC, rhPct, pressureHpa);
  const smooth01 = (v) => {
    const c = Math.max(0, Math.min(1, v));
    return c * c * (3 - 2 * c);
  };

  // 1. Wet-bulb curve: T_w <= -0.4°C -> 100% snow, T_w >= +1.8°C -> 100% rain
  const thermoRatio = smooth01((1.8 - wetBulbC) / 2.2);

  // 2. Freezing-level curve (bright band sits ~100..450m below 0°C level)
  let altRatio = null;
  if (freezingLevelM !== null && freezingLevelM !== undefined && Number.isFinite(freezingLevelM)) {
    altRatio = smooth01((elevation - (freezingLevelM - 450)) / 380);
  }

  // 3. Explicit NWP snow/rain partition
  let modelRatio = null;
  const totalSweSnow = Math.max(0, snowCm || 0) / 0.72;
  const liquidRain = Math.max(0, rainMm || 0);
  if (totalSweSnow > 0.02 && liquidRain <= 0.02) {
    modelRatio = 1.0;
  } else if (totalSweSnow > 0.02 || liquidRain > 0.02) {
    modelRatio = Math.max(0, Math.min(1, totalSweSnow / (totalSweSnow + liquidRain)));
  }

  let snowRatio = thermoRatio;
  if (altRatio !== null && modelRatio !== null && freezingLevelM !== null) {
    if (elevation >= freezingLevelM - 150 && wetBulbC <= 0.6 && modelRatio < 0.5) {
      snowRatio = Math.max(thermoRatio, altRatio);
    } else {
      snowRatio = 0.52 * thermoRatio + 0.30 * altRatio + 0.18 * modelRatio;
    }
  } else if (altRatio !== null) {
    snowRatio = 0.62 * thermoRatio + 0.38 * altRatio;
  } else if (modelRatio !== null) {
    snowRatio = 0.60 * thermoRatio + 0.40 * modelRatio;
  }

  // WMO code plausibility boost
  if ((wCode >= 71 && wCode <= 77) || wCode === 85 || wCode === 86) {
    snowRatio = Math.max(snowRatio, wetBulbC <= 1.2 ? 0.85 : 0.55);
  } else if (wCode === 56 || wCode === 57 || wCode === 66 || wCode === 67 || wCode === 68 || wCode === 69) {
    snowRatio = Math.max(snowRatio, 0.45);
  }

  snowRatio = Math.max(0, Math.min(1, snowRatio));

  /** @type {'dry' | 'rain' | 'sleet' | 'snow'} */
  let phase = 'dry';
  if (precipMm >= 0.08 || snowCm >= 0.05) {
    if (snowRatio >= 0.68) phase = 'snow';
    else if (snowRatio >= 0.22) phase = 'sleet';
    else phase = 'rain';
  }

  return {
    wetBulbC,
    snowRatio: Math.round(snowRatio * 100) / 100,
    phase
  };
}

/**
 * UI presentation metadata for precipitation phases (rain / sleet / snow / freezing rain).
 * @param {{ tempC?: number, rhPct?: number, precipMm?: number, rainMm?: number, snowCm?: number, elevation?: number, freezingLevelM?: number | null, wCode?: number }} [params]
 */
export function getPrecipPhaseMeta(params = {}) {
  const { wCode = 0 } = params;
  const res = classifyPrecipPhase(params);
  const isFreezingRain = (wCode === 56 || wCode === 57 || wCode === 66 || wCode === 67) && res.wetBulbC <= 0.5 && res.snowRatio < 0.68;
  if (isFreezingRain) {
    return { ...res, phase: 'freezing_rain', icon: '🧊', label: 'Gefr. Regen', color: '#a5f3fc', barColor: '#a5f3fc' };
  }
  const effPhase = res.phase !== 'dry'
    ? res.phase
    : (res.snowRatio >= 0.68 ? 'snow' : (res.snowRatio >= 0.22 ? 'sleet' : 'rain'));
  if (effPhase === 'snow') {
    return { ...res, icon: '❄️', label: 'Schnee', color: '#e2e8f0', barColor: '#cbd5e1' };
  }
  if (effPhase === 'sleet') {
    return { ...res, icon: '🌨️', label: 'Schneeregen', color: '#7dd3fc', barColor: '#7dd3fc' };
  }
  return { ...res, icon: '💧', label: 'Regen', color: '#38bdf8', barColor: '#38bdf8' };
}
