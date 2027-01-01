/**
 * BEST WEATHER — Viertelstunden und aktuelle Werte aus den eigenen Dateien
 *
 * Sie kommen vom genauesten Modell. Was es nicht viertelstündlich rechnet, liegt auf der Kurve zwischen den Stunden; Böen und Wettercode
 * von ICON gelten für die ganze Stunde.
 */

import { curveAt, roundTo } from './interpolate.js';
import { apparentTemperature, directionOf, isOtherHeight, snowOf, warmerBy } from './modelFields.js';
import { inWest } from './models.js';
import { CLEAR_SUN, CLEAR_UV, quarterSun } from './sun.js';
import { codeAtHeight, weatherCodeOf } from './weatherCode.js';

/** @typedef {import('./modelFields.js').ModelCell} ModelCell */

const HOUR = 3600;
const QUARTER = HOUR / 4;
const QUARTERS = HOUR / QUARTER;

/** Zugriff auf die Reihen eines Modells zu beliebigen Zeitpunkten, `seconds` seit 1970. @param {ModelCell} model */
function timeAccess({ read }) {
  /** @type {Map<string, import('./files.js').Series | null>} */
  const known = new Map();
  const series = (name) => {
    if (!known.has(name)) known.set(name, read(name));
    return known.get(name) || { first: 0, step: 1, values: new Float64Array(0) };
  };
  const at = (name, seconds) => seconds / HOUR - series(name).first;
  const ofHour = (name, seconds) => series(name).values[Math.ceil(at(name, seconds))] ?? NaN;
  return {
    ofHour,
    /** Auf der Kurve zwischen den Stunden */
    onCurve: (name, seconds, perUnit) => roundTo(curveAt(series(name).values, at(name, seconds)) ?? NaN, perUnit),
    /** Gleichmäßig zwischen zwei Stunden; bei Richtungen auf dem kürzeren Weg */
    between(name, seconds, perUnit, isAngle = false) {
      const [from, to] = [Math.floor, Math.ceil].map((side) => series(name).values[side(at(name, seconds))] ?? NaN);
      const change = isAngle ? ((to - from + 540) % 360) - 180 : to - from;
      const value = from + change * (at(name, seconds) % 1);
      return roundTo(isAngle ? (value + 360) % 360 || 360 : value, perUnit);
    },
    /** Menge der 15 Minuten davor */
    ofQuarter: (name, seconds) => series(name).values[Math.round(at(name, seconds) * QUARTERS) - 1] ?? NaN
  };
}

/** Viertelstunden von ICON-D2-RUC */
function fromIcon(ruc, temperature, humidity, isOther, seconds) {
  const { ofHour, onCurve, ofQuarter } = timeAccess(ruc);
  const [u, v] = ['wind_u_component_10m', 'wind_v_component_10m'].map((name) => onCurve(name, seconds, 10));
  const wind = Math.hypot(u, v);
  const code = ofHour('weather_code', seconds);
  return {
    pressure_msl: onCurve('pressure_msl', seconds, 10), wind_speed_10m: wind, wind_direction_10m: directionOf(u, v),
    precipitation: ofQuarter('quarter_precipitation', seconds),
    snowfall: snowOf(ofQuarter('quarter_snowfall_water_equivalent', seconds), temperature, isOther),
    weather_code: isOther ? codeAtHeight(code, temperature) : code, wind_gusts_10m: ofHour('wind_gusts_10m', seconds),
    apparent_temperature: apparentTemperature(temperature, humidity, wind, ofQuarter('quarter_shortwave_radiation', seconds))
  };
}

/** Im Westen gibt es nur Stunden: Mengen werden geviertelt, der Wettercode folgt daraus. Der Luftdruck kommt von IFS. */
function fromKnmi(knmi, ifs, temperature, humidity, isOther, seconds) {
  const { ofHour, onCurve, between } = timeAccess(knmi);
  const wind = onCurve('wind_speed_10m', seconds, 10);
  const precipitation = ofHour('precipitation', seconds);
  const snow = snowOf(ofHour('snowfall_water_equivalent', seconds), temperature, isOther);
  const sun = quarterSun((time) => ofHour('shortwave_radiation', time), CLEAR_SUN, seconds, knmi.cell.lat, knmi.cell.lon);
  return {
    pressure_msl: timeAccess(ifs).onCurve('pressure_msl', seconds, 10),
    wind_gusts_10m: onCurve('wind_gusts_10m', seconds, 10), wind_speed_10m: wind, wind_direction_10m: between('wind_direction_10m', seconds, 1, true),
    precipitation: precipitation / QUARTERS, snowfall: snow / QUARTERS,
    weather_code: weatherCodeOf({ clouds: between('cloud_cover', seconds, 1), precipitation, snow, visibility: between('visibility', seconds, 0.05) }),
    apparent_temperature: apparentTemperature(temperature, humidity, wind, sun)
  };
}

/**
 * Werte zu einer Viertelstunde, `seconds` seit 1970. Mengen gelten für die 15 Minuten davor.
 * @param {Record<string, ModelCell>} models
 * @param {{ lat: number, lon: number, elevation: number }} place
 * @returns {(seconds: number) => Record<string, number>}
 */
export function quarterHours(models, place) {
  const isWest = inWest(place);
  const model = isWest ? models.knmi : models.ruc;
  const warmer = warmerBy(model.cell, place.elevation);
  const isOther = isOtherHeight(model.cell, place.elevation);
  const { onCurve, between } = timeAccess(model);
  const uv = timeAccess(models.uv);
  const { lat, lon } = models.uv.cell;

  return (seconds) => {
    const temperature = onCurve('temperature_2m', seconds, 20) + warmer;
    const humidity = Math.min(100, Math.max(0, onCurve('relative_humidity_2m', seconds, 1)));
    return {
      temperature_2m: temperature, relative_humidity_2m: humidity, cloud_cover: between('cloud_cover', seconds, 1),
      uv_index: quarterSun((time) => uv.ofHour('uv_index', time), CLEAR_UV, seconds, lat, lon),
      ...(isWest
        ? fromKnmi(model, models.ifs, temperature, humidity, isOther, seconds)
        : fromIcon(model, temperature, humidity, isOther, seconds))
    };
  };
}
