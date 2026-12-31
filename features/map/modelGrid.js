/**
 * BEST WEATHER — Wettermodell für den Kartenausschnitt
 *
 * In Europa stammen die Werte aus den eigenen Dateien (valuePackSource.js), überall sonst und bei deren Ausfall von Open-Meteo. Temperatur und Feuchte werden auf Meereshöhe umgerechnet, damit die Karte sie an die Geländehöhe anpassen kann.
 */

import { computeWetBulbTemp } from '../../core/alpinePhysics.js';
import { LAPSE_RATE, WET_BULB_LAPSE_RATE, phaseFromCode, wetBulbForPhase } from '../../core/physics/precipAndComfort.js';
import { phaseDuring, precipAs } from '../../core/physics/snowAtHeight.js';
import { state } from '../../core/state.js';
import { AlpineStorage } from '../../storage.js';
import { PointGrid, num } from './pointGrid.js';
import { hasRainRaster } from './rainField.js';
import { ValuePacks } from './valuePackSource.js';

const HOUR = 60 * 60 * 1000;
/**
 * Punkte je Ausschnitt, die Open-Meteo liefern soll. In den Rastern von rainField.js braucht der Regen das Gitter nicht, sonst zeichnet
 * es ihn allein. Ist das Budget verbraucht, reichen `few`. Eigene Dateien kosten keine Abrufe, dort begrenzt `packed` nur die Rechenzeit.
 */
export const VIEW_POINTS = Object.freeze({ few: 45, usual: 100, rain: 240, packed: 1000 });
/**
 * Open-Meteo erlaubt 10.000 Abfragen am Tag für alle Geräte zusammen, je Punkt fallen 1,2 an. Mehr als vier feine Ausschnitte am Tag
 * nimmt die Karte eines Geräts deshalb nicht; danach genügen wenige Punkte.
 */
const BUDGET = Object.freeze({ hour: 500, day: 1000 });
const BUDGET_KEY = 'bw_map_points_v1';
/** Etwa ganz Europa. Weiter heraus reichten diese Punkte nicht mehr für den Ausschnitt. */
export const MIN_MAP_ZOOM = 4;

/**
 * Regenrate zu einem Zeitpunkt. Eine Stundenmenge gilt für die Mitte ihrer Stunde, wie bei den Rastern in rainField.js.
 * @param {{ times: number[], hourly: Record<string, any[]> }} point
 * @param {number} end Eintrag, dessen Stunde `ms` enthält
 * @param {number} ms
 */
function rateAt({ times, hourly }, end, ms) {
  const amount = (i) => num(hourly.precipitation[i]);
  const offset = (ms - (times[end] - HOUR / 2)) / HOUR;
  const neighbor = amount(end + Math.sign(offset));
  return Number.isNaN(neighbor) ? amount(end) : amount(end) * (1 - Math.abs(offset)) + neighbor * Math.abs(offset);
}

/** Werte eines Punktes; Böen, Schneemenge und Wettercode gelten für die Stunde, die zum Zeitstempel endet. */
export function pointValuesAt(point, ms) {
  const { times, hourly } = point;
  const last = times.length - 1;
  if (!times.length || ms < times[0] - HOUR || ms > times[last]) return null;
  const next = times.findIndex((t) => t > ms);
  const after = next < 0 ? last : next;
  const before = Math.max(0, after - 1);
  const share = after === before ? 0 : (ms - times[before]) / (times[after] - times[before]);
  const between = (key) => num(hourly[key][before]) * (1 - share) + num(hourly[key][after]) * share;

  const wind = (i) => {
    const speed = num(hourly.wind_speed_10m[i]);
    const rad = (num(hourly.wind_direction_10m[i]) * Math.PI) / 180;
    return [-speed * Math.sin(rad), -speed * Math.cos(rad)];
  };
  const [u0, v0] = wind(before);
  const [u1, v1] = wind(after);

  const temp = between('temperature_2m');
  const humidity = between('relative_humidity_2m');
  const elevation = num(point.elevation);
  const hourRate = num(hourly.precipitation[after]);
  const { code, snowCm } = precipAs(phaseDuring(point, after), hourly.weather_code[after], hourly.precipitation[after], hourly.snowfall[after]);
  let wetBulb = NaN;
  if (Number.isFinite(temp) && Number.isFinite(humidity)) {
    const pressure = 1013.25 * Math.pow(Math.max(0.2, 1 - 2.25577e-5 * (Number.isFinite(elevation) ? elevation : 0)), 5.25588);
    wetBulb = computeWetBulbTemp(temp, humidity, pressure);
    // Nennt das Modell die Niederschlagsart, gilt sie an diesem Punkt; das Gelände verschiebt sie nur mit der Höhe
    const phase = hourRate >= 0.1 ? phaseFromCode(code, { precipMm: hourRate, snowCm }) : null;
    if (phase) wetBulb = wetBulbForPhase(phase, wetBulb);
  }
  return {
    lat: point.lat, lon: point.lon, elevation, temp, humidity, rate: rateAt(point, after, ms), snowCm: num(snowCm), code: code ?? null,
    clouds: between('cloud_cover'), lowClouds: between('cloud_cover_low'), pressure: between('pressure_msl'),
    u: u0 * (1 - share) + u1 * share, v: v0 * (1 - share) + v1 * share, speed: between('wind_speed_10m'),
    gusts: num(hourly.wind_gusts_10m[after]), cape: between('cape'),
    seaTemp: temp + elevation * LAPSE_RATE, seaWetBulb: wetBulb + elevation * WET_BULB_LAPSE_RATE
  };
}

/** Zuletzt geladene Punkte als Paare aus Zeit und Anzahl; der Speicher kann alt oder kaputt sein. */
function recentLoads(nowMs) {
  const saved = AlpineStorage.safeGetItem(BUDGET_KEY);
  return (Array.isArray(saved) ? saved : []).filter((load) => Array.isArray(load) && load.every(Number.isFinite) && nowMs - load[0] < 24 * HOUR && load[0] <= nowMs);
}

/** @type {{ atMs: number, isOver: boolean } | null} */
let spent = null;

export function rememberLoad(points, nowMs = Date.now()) {
  AlpineStorage.safeSetItem(BUDGET_KEY, [...recentLoads(nowMs), [nowMs, points]].slice(-200));
  spent = null;
}

function isBudgetSpent(nowMs) {
  if (!spent || nowMs - spent.atMs > 60 * 1000 || nowMs < spent.atMs) {
    const loads = recentLoads(nowMs);
    const sum = (withinMs) => loads.reduce((total, [ms, points]) => total + (nowMs - ms < withinMs ? points : 0), 0);
    spent = { atMs: nowMs, isOver: sum(HOUR) >= BUDGET.hour || sum(24 * HOUR) >= BUDGET.day };
  }
  return spent.isOver;
}

/** Wie viele Punkte ein Ausschnitt haben darf. */
export function viewPoints(bounds, nowMs = Date.now()) {
  if (isBudgetSpent(nowMs)) return VIEW_POINTS.few;
  return hasRainRaster(bounds) ? VIEW_POINTS.usual : VIEW_POINTS.rain;
}

/** Welche Gruppen von Größen eine Ebene zeichnet. @type {Record<string, import('./valuePack.js').ValueGroup[]>} */
const OVERLAY_GROUPS = {
  precip: ['surface'], temp: ['surface'], wind: ['wind'], clouds: ['sky'], pressure: ['sky'], lightning: ['surface', 'wind', 'sky'], pollen: ['wind']
};

/** Größen der gezeigten Ebene und der angetippte Punkt, dessen Karte alle Größen nennt. */
export function neededValues() {
  const { activeOverlay = 'precip', showLightningOverlay, inspectedPoint } = state.map;
  const hasStorms = activeOverlay === 'precip' && showLightningOverlay;
  return { groups: OVERLAY_GROUPS[hasStorms ? 'lightning' : activeOverlay] ?? OVERLAY_GROUPS.precip, place: inspectedPoint ?? null };
}

export const ModelGrid = new PointGrid({
  label: 'Wettermodell',
  endpoint: 'https://api.open-meteo.com/v1/forecast',
  hourly: [
    'temperature_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'weather_code', 'cloud_cover', 'cloud_cover_low',
    'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cape'
  ],
  layers: ['rate', 'temp', 'seaTemp', 'seaWetBulb', 'elevation', 'clouds', 'lowClouds', 'pressure', 'u', 'v', 'speed', 'gusts', 'cape'],
  steps: [0.125, 0.1875, 0.25, 0.375, 0.5, 0.75, 1, 1.5, 2, 3, 4, 8, 16],
  maxPoints: viewPoints,
  onLoad: rememberLoad,
  // Die Modelle rechnen höchstens stündlich neu
  ttlMs: HOUR,
  staleMs: 6 * HOUR,
  valuesAt: pointValuesAt,
  packs: { source: ValuePacks, maxPoints: VIEW_POINTS.packed, needs: neededValues }
});

/** Stammen Werte des Ausschnitts aus den Dateien des Deutschen Wetterdienstes? Dann nennt ihn die Karte. */
export function usesOwnFiles(bounds, ms = Date.now()) {
  const lattice = ModelGrid.latticeFor(bounds, ms);
  return ValuePacks.openPoints(lattice, ms) < lattice.rows * lattice.cols;
}
