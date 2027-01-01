/**
 * BEST WEATHER — welches Modell wo und wie lange gilt
 *
 * Dieselbe Reihenfolge wie bei der Auswahl „best_match“ von Open-Meteo: Das genaueste Modell beginnt, das nächste ergänzt, was danach fehlt.
 */

import { BASE_LEVELS } from '../alpinePhysics.js';
import { everyHour, iconFields, ifsFields, knmiFields, layerFields, LEVELS, onAxis, quarterSumFields } from './modelFields.js';
import { fillFrom, roundTo } from './interpolate.js';

/** @typedef {import('./modelFields.js').Fields} Fields */
/** @typedef {import('./modelFields.js').ModelCell} ModelCell */
/** @typedef {import('./modelFields.js').Axis} Axis */

/** Im Westen rechnet zuerst das Modell des niederländischen Wetterdienstes. Gegenstück: WEST in services/forecast/build.py */
const WEST = { south: 49.35, north: 53.79, west: 2.19, east: 7.66 };
export const inWest = ({ lat, lon }) => lat >= WEST.south && lat < WEST.north && lon >= WEST.west && lon < WEST.east;

/** Dateien eines Orts; die mit `high` gibt es auch mit Höhenwind und weiteren Schichten für Berge. */
const MODELS = [
  { name: 'ruc', grid: 'd2', tile: 16, high: 4 }, { name: 'd2', grid: 'd2', tile: 16, high: 4 }, { name: 'eu', grid: 'eu', tile: 16, high: 4 },
  { name: 'global', grid: 'global', tile: 16, high: 4 }, { name: 'ifs', grid: 'ifs', tile: 8 }, { name: 'eueps', grid: 'eueps', tile: 16 },
  { name: 'globaleps', grid: 'globaleps', tile: 16 }, { name: 'ifseps', grid: 'ifseps', tile: 8 }, { name: 'uv', grid: 'uv', tile: 16 },
  { name: 'gfs', grid: 'gfs', tile: 8, high: 8, only: 'east' }, { name: 'knmi', grid: 'knmi', tile: 16, only: 'west' },
  { name: 'ifs025', grid: 'ifs025', tile: 8, high: 8, only: 'west' }
];
export const modelsFor = (place) => MODELS.filter(({ only }) => !only || (only === 'west') === inWest(place));

/** Codes und UV-Index lassen sich nicht mischen. */
const WITHOUT_BLEND = new Set(['weather_code', 'uv_index']);

/** Speichergenauigkeit einer Luftschicht; auf sie rundet der Dienst auch Werte zwischen zwei Zeitschritten. */
function layerPrecision(name) {
  const hpa = Number(/_(\d+)hPa$/.exec(name)?.[1]);
  if (name.startsWith('temperature')) return 2 + (8 * (hpa - 300)) / 700;
  if (name.startsWith('relative_humidity')) return Math.min(1, 0.2 + (0.8 * hpa) / 800);
  return name.startsWith('wind') ? 3 + (7 * (hpa - 500)) / 500 : 1;
}

/** Schichten aus dem IFS mit 25 km, alle drei Stunden */
function coarseLayer(model, axis) {
  return (name) => everyHour(model.read(name), axis).map((v) => {
    const value = roundTo(v, layerPrecision(name));
    return name.startsWith('relative_humidity') ? Math.min(100, Math.max(0, value)) : value;
  });
}

/**
 * Werte aller Modelle eines Orts, das wichtigste zuerst.
 * @param {Record<string, ModelCell>} models
 * @param {{ lat: number, lon: number, elevation: number }} place
 * @param {Axis} axis
 * @param {{ hasQuarters: boolean, hasHighLayers: boolean }} options `hasQuarters`: Die Anfrage enthält Viertelstunden, `hasHighLayers`: Berg
 * @returns {Fields[]}
 */
export function modelChain(models, place, axis, { hasQuarters, hasHighLayers }) {
  const { elevation } = place;
  const levels = hasHighLayers ? LEVELS : BASE_LEVELS;
  const icon = (name) => iconFields(models[name], elevation, axis, { levels, isD2: name === 'ruc' || name === 'd2' });
  const hourly = (model, name) => onAxis(models[model].read(name), axis);
  const chance = 'precipitation_probability';
  const iconChance = { [chance]: fillFrom(hourly('eueps', chance), hourly('globaleps', chance), true) };
  const ifsChance = { [chance]: everyHour(models.ifseps.read(chance), axis).map((v) => Math.round(Math.min(100, Math.max(0, v)))) };
  const uv = { uv_index: hourly('uv', 'uv_index') };

  if (inWest(place)) {
    const layers = layerFields(coarseLayer(models.ifs025, axis), levels);
    return [
      knmiFields(models.knmi, elevation, axis), ifsFields(models.ifs, elevation, axis), layers,
      icon('ruc'), icon('d2'), icon('eu'), icon('global'), uv, ifsChance, iconChance
    ];
  }
  const gfs = { ...layerFields((name) => hourly('gfs', name), levels), freezing_level_height: hourly('gfs', 'freezing_level_height') };
  return [
    icon('ruc'), ...(hasQuarters ? [quarterSumFields(models.d2, axis)] : []), icon('d2'), icon('eu'), icon('global'),
    ifsFields(models.ifs, elevation, axis), { ...gfs, ...uv }, iconChance, ifsChance
  ];
}

/** Eine Größe über den ganzen Zeitraum; `null`, wenn kein Modell sie hat. @param {Fields[]} chain @param {string} name */
export function blended(chain, name) {
  /** @type {Float64Array | null} */
  let result = null;
  for (const fields of chain) {
    if (!fields[name]) continue;
    result = result ? fillFrom(result, fields[name], !WITHOUT_BLEND.has(name)) : fields[name];
    if (!result.some(Number.isNaN)) break;
  }
  return result;
}
