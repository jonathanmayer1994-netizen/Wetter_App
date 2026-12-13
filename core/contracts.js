/**
 * BEST WEATHER — Runtime Schema Validation & Contract Layer (Task 4a)
 * Sanitizes and normalizes third-party API payloads (Open-Meteo, RainViewer, LAWIS)
 * to guarantee complete type-safety and eliminate undefined/null runtime errors.
 */

import { DEFAULT_FALLBACK_LOCATION } from './constants.js';

/**
 * @typedef {Object} ValidatedLocation
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {number} elevation
 * @property {string} country
 * @property {boolean} isMountain
 */

/**
 * Validates and normalizes location coordinates and elevation
 * @param {any} raw
 * @returns {ValidatedLocation}
 */
export function validateLocation(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_FALLBACK_LOCATION };
  }

  const rawLat = typeof raw.lat === 'number' ? raw.lat : Number(raw.latitude);
  const rawLon = typeof raw.lon === 'number' ? raw.lon : Number(raw.longitude);
  const lat = Number.isFinite(rawLat) ? Math.max(-90, Math.min(90, rawLat)) : DEFAULT_FALLBACK_LOCATION.lat;
  const lon = Number.isFinite(rawLon) ? Math.max(-180, Math.min(180, rawLon)) : DEFAULT_FALLBACK_LOCATION.lon;
  const rawElev = Number(raw.elevation);
  const elevation = (raw.elevation !== null && raw.elevation !== undefined && Number.isFinite(rawElev))
    ? Math.round(rawElev)
    : DEFAULT_FALLBACK_LOCATION.elevation;
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : 'Unbekannter Ort';
  const country = typeof raw.country === 'string' ? raw.country : '';
  const isMountain = Boolean(raw.isMountain !== undefined ? raw.isMountain : elevation >= 1100);

  const validated = {
    name,
    lat,
    lon,
    elevation,
    country,
    isMountain
  };
  if (raw.isGps !== undefined) validated.isGps = Boolean(raw.isGps);
  if (raw.postcode) validated.postcode = String(raw.postcode);
  if (raw.regionLabel) validated.regionLabel = String(raw.regionLabel);
  if (Number.isFinite(Number(raw.updatedAt))) validated.updatedAt = Number(raw.updatedAt);
  if (raw.source) validated.source = String(raw.source);
  if (raw.isAutoDetect !== undefined) validated.isAutoDetect = Boolean(raw.isAutoDetect);
  return validated;
}

/**
 * Validates and normalizes current weather telemetry
 * @param {any} cur
 * @returns {Object}
 */
export function validateCurrentWeather(cur) {
  if (!cur || typeof cur !== 'object') {
    return {
      temperature_2m: 12.0,
      apparent_temperature: 11.5,
      relative_humidity_2m: 60,
      is_day: 1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 0,
      cloud_cover: 30,
      pressure_msl: 1013.2,
      surface_pressure: 955.0,
      wind_speed_10m: 12.0,
      wind_direction_10m: 240,
      wind_gusts_10m: 18.0,
      uv_index: 3.0
    };
  }

  const num = (v, fb) => (typeof v === 'number' && Number.isFinite(v)) ? v : fb;
  const temp2m = num(cur.temperature_2m, 12.0);
  return {
    temperature_2m: temp2m,
    apparent_temperature: num(cur.apparent_temperature, temp2m),
    relative_humidity_2m: Math.max(0, Math.min(100, num(cur.relative_humidity_2m, 60))),
    is_day: cur.is_day === 0 ? 0 : 1,
    precipitation: Math.max(0, num(cur.precipitation, 0)),
    rain: Math.max(0, num(cur.rain, 0)),
    showers: Math.max(0, num(cur.showers, 0)),
    snowfall: Math.max(0, num(cur.snowfall, 0)),
    weather_code: num(cur.weather_code, 0),
    cloud_cover: Math.max(0, Math.min(100, num(cur.cloud_cover, 30))),
    pressure_msl: num(cur.pressure_msl, 1013.2),
    surface_pressure: num(cur.surface_pressure, 955.0),
    wind_speed_10m: Math.max(0, num(cur.wind_speed_10m, 12.0)),
    wind_direction_10m: ((num(cur.wind_direction_10m, 240) % 360) + 360) % 360,
    wind_gusts_10m: Math.max(0, num(cur.wind_gusts_10m, 18.0)),
    uv_index: Math.max(0, num(cur.uv_index, 3.0))
  };
}

/**
 * Validates and normalizes hourly weather dataset
 * @param {any} hourly
 * @returns {Object|null}
 */
export function validateHourlyWeather(hourly) {
  if (!hourly || typeof hourly !== 'object' || !Array.isArray(hourly.time) || hourly.time.length === 0) {
    return null;
  }

  const length = hourly.time.length;
  const sanitizeArray = (arr, defaultValue = 0, zeroLeading = false) => {
    if (!Array.isArray(arr)) return new Array(length).fill(defaultValue);
    let lastValid = defaultValue;
    if (!zeroLeading) {
      for (let i = 0; i < arr.length; i++) {
        if (typeof arr[i] === 'number' && Number.isFinite(arr[i])) {
          lastValid = arr[i];
          break;
        }
      }
    }
    const out = new Array(length);
    for (let i = 0; i < length; i++) {
      const v = arr[i];
      if (typeof v === 'number' && Number.isFinite(v)) {
        lastValid = v;
        out[i] = v;
      } else {
        out[i] = zeroLeading ? defaultValue : lastValid;
      }
    }
    return out;
  };

  const sanitizeIsDay = (arr) => {
    const deriveFromTime = (idx) => {
      const d = new Date(hourly.time[idx]);
      const h = !isNaN(d.getTime()) ? d.getHours() : 12;
      return (h >= 6 && h <= 20) ? 1 : 0;
    };
    if (Array.isArray(arr) && arr.length === length) {
      return arr.map((v, idx) => (v === 0 || v === 1) ? v : deriveFromTime(idx));
    }
    return hourly.time.map((_, idx) => deriveFromTime(idx));
  };

  const result = {
    time: hourly.time,
    is_day: sanitizeIsDay(hourly.is_day),
    temperature_2m: sanitizeArray(hourly.temperature_2m, 10.0),
    apparent_temperature: sanitizeArray(hourly.apparent_temperature, 10.0),
    relative_humidity_2m: sanitizeArray(hourly.relative_humidity_2m, 60),
    dew_point_2m: sanitizeArray(hourly.dew_point_2m, 3.0),
    precipitation: sanitizeArray(hourly.precipitation, 0, true),
    precipitation_probability: sanitizeArray(hourly.precipitation_probability, 0, true),
    weather_code: sanitizeArray(hourly.weather_code, 0, true),
    wind_speed_10m: sanitizeArray(hourly.wind_speed_10m, 10.0),
    wind_direction_10m: sanitizeArray(hourly.wind_direction_10m, 180),
    wind_gusts_10m: sanitizeArray(hourly.wind_gusts_10m, 15.0),
    pressure_msl: sanitizeArray(hourly.pressure_msl, 1013.0),
    surface_pressure: sanitizeArray(hourly.surface_pressure, 955.0),
    cloud_cover: sanitizeArray(hourly.cloud_cover, 50),
    uv_index: sanitizeArray(hourly.uv_index, 0),
    freezing_level_height: sanitizeArray(hourly.freezing_level_height, 2200),
    global_tilted_irradiance: sanitizeArray(hourly.global_tilted_irradiance, 0)
  };

  // Erhalte alle 3D-Druckflächen (*hPa) und Strahlungsgrößen für physikalische Alpin-Modellierung
  for (const [key, value] of Object.entries(hourly)) {
    if (!(key in result) && Array.isArray(value)) {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Validates multi-model ensemble comparisons (ECMWF vs GFS)
 * @param {any} mm
 * @returns {Object|null}
 */
export function validateMultiModel(mm) {
  if (!mm || typeof mm !== 'object' || !mm.ecmwf || !mm.gfs) {
    return null;
  }

  return {
    timestamp: mm.timestamp || new Date().toISOString(),
    elevation: typeof mm.elevation === 'number' ? mm.elevation : null,
    consensusScore: typeof mm.consensusScore === 'number' ? Math.max(50, Math.min(99, mm.consensusScore)) : 82,
    consensusText: mm.consensusText || 'Gute Modell-Übereinstimmung',
    hourlyTime: Array.isArray(mm.hourlyTime) ? mm.hourlyTime : [],
    strategy: mm.strategy || null,
    weights: mm.weights || null,
    activeRegionalModel: mm.activeRegionalModel || null,
    regional: mm.regional || null,
    icon: mm.icon || null,
    weightedConsensus: mm.weightedConsensus || null,
    ensembleSpread: mm.ensembleSpread || null,
    ecmwf: {
      name: mm.ecmwf.name || 'ECMWF IFS 0.25°',
      origin: mm.ecmwf.origin || 'Europäisches Zentrum für mittelfristige Wettervorhersage',
      currentTemp: typeof mm.ecmwf.currentTemp === 'number' ? mm.ecmwf.currentTemp : null,
      precip24h: typeof mm.ecmwf.precip24h === 'number' ? mm.ecmwf.precip24h : 0,
      maxWind24h: typeof mm.ecmwf.maxWind24h === 'number' ? mm.ecmwf.maxWind24h : 0,
      hourlyTemp: Array.isArray(mm.ecmwf.hourlyTemp) ? mm.ecmwf.hourlyTemp : [],
      hourlyPrecip: Array.isArray(mm.ecmwf.hourlyPrecip) ? mm.ecmwf.hourlyPrecip : [],
      hourlyWind: Array.isArray(mm.ecmwf.hourlyWind) ? mm.ecmwf.hourlyWind : []
    },
    gfs: {
      name: mm.gfs.name || 'GFS Seamless',
      origin: mm.gfs.origin || 'US NOAA',
      currentTemp: typeof mm.gfs.currentTemp === 'number' ? mm.gfs.currentTemp : null,
      precip24h: typeof mm.gfs.precip24h === 'number' ? mm.gfs.precip24h : 0,
      maxWind24h: typeof mm.gfs.maxWind24h === 'number' ? mm.gfs.maxWind24h : 0,
      hourlyTemp: Array.isArray(mm.gfs.hourlyTemp) ? mm.gfs.hourlyTemp : [],
      hourlyPrecip: Array.isArray(mm.gfs.hourlyPrecip) ? mm.gfs.hourlyPrecip : [],
      hourlyWind: Array.isArray(mm.gfs.hourlyWind) ? mm.gfs.hourlyWind : []
    }
  };
}
