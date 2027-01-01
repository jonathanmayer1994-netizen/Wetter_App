/**
 * BEST WEATHER — Sonne in den eigenen Vorhersagedateien
 *
 * Sonnenschein, direkte Strahlung, UV-Index je Viertelstunde, Auf- und Untergang, gerechnet wie bei Open-Meteo, damit beide Wege dieselben Werte
 * zeigen. Zeiten sind Sekunden seit 1970. Für alles Übrige in der App gilt core/solarEngine.js.
 */

import { curve } from './interpolate.js';

const RAD = Math.PI / 180;
const HOUR = 3600;
const DAY = 24 * HOUR;
const J2000 = 946728000;
/** Der Dienst kennt den Sonnenstand alle 20 Tage seit 1950 und verbindet die Werte durch eine gleichmäßige Kurve. */
const NODE_STEP = 20 * DAY;
const NODE_START = -631152000;
const HOUR_ANGLE = Math.PI / 12;
const SOLAR_CONSTANT = 1367.7;

/** Klarer Himmel nach Meinel: 0,7 hoch Luftmasse hoch 0,678, mit 10 % Spielraum. Zwischen 10 und 15 Grad Sonnenhöhe greift die Grenze gleitend. */
const TRANSMISSION = 0.7;
const AIR_MASS_POWER = 0.678;
const CLEAR_SKY_MARGIN = 1.1;
const FULL_LIMIT = Math.sin(10 * RAD);
const NO_LIMIT = Math.sin(15 * RAD);

/** Sonnenschein zählt ab 120 W/m²; halbe Werte zählen anteilig, zwischen 60 und 180 W/m². */
const SUN_FROM = 60;
const SUN_FULL = 180;
/** So viel Strahlung lässt auch hohe Sonne nicht durch. */
const OUT_OF_REACH = Infinity;

/** Stützstellen und Gewichte nach Gauß für drei Punkte */
const GAUSS = [[-Math.sqrt(0.6), 5 / 9], [0, 8 / 9], [Math.sqrt(0.6), 5 / 9]];

const mod = (value, n) => ((value % n) + n) % n;

function sunAtNode(seconds) {
  const days = (seconds - J2000) / DAY;
  const anomaly = (357.52911 + 0.98560028 * days) * RAD;
  const meanLon = 280.46646 + 0.98564736 * days;
  const node = (125.04 - 0.052954 * days) * RAD;
  const center = 1.914602 * Math.sin(anomaly) + 0.019993 * Math.sin(2 * anomaly) + 0.000289 * Math.sin(3 * anomaly);
  const lon = (meanLon + center - 0.00569 - 0.00478 * Math.sin(node)) * RAD;
  const tilt = (23.439291 - 3.563e-7 * days + 0.00256 * Math.cos(node)) * RAD;
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(lon), Math.cos(lon)) / RAD;
  return { declination: Math.asin(Math.sin(tilt) * Math.sin(lon)), equation: (mod(meanLon - 0.0057183 - ascension + 180, 360) - 180) / 15 };
}

/** @type {Map<number, { declination: number, equation: number }>} */
const nodes = new Map();
function node(number) {
  const known = nodes.get(number) || sunAtNode(NODE_START + number * NODE_STEP);
  nodes.set(number, known);
  return known;
}

/** Deklination (Bogenmaß) und Zeitgleichung (Stunden) */
export function sunAt(seconds) {
  const at = (seconds - NODE_START) / NODE_STEP;
  const i = Math.floor(at);
  const near = [i - 1, i, i + 1, i + 2].map(node);
  const between = (key) => curve(near[0][key], near[1][key], near[2][key], near[3][key], at - i);
  return { declination: between('declination'), equation: between('equation') };
}

/** @typedef {{ base: number, swing: number, end: number, solar: number }} SunPath Sonnenhöhe (Sinus) = base + swing * cos(Stundenwinkel) */

/** Bahn der Sonne bis zum Zeitpunkt `seconds`. @returns {SunPath} */
export function sunPath(seconds, lat, lon) {
  const { declination, equation } = sunAt(seconds);
  const hour = mod(seconds, DAY) / HOUR - 12 + equation;
  const days = mod(seconds, 31557600) / DAY - 3;
  const distance = 1 - 0.01672 * Math.cos((360 / 365.256363) * days * RAD);
  return {
    base: Math.sin(lat * RAD) * Math.sin(declination), swing: Math.cos(lat * RAD) * Math.cos(declination),
    end: mod((15 * hour + lon) * RAD + Math.PI, 2 * Math.PI) - Math.PI, solar: SOLAR_CONSTANT / (distance * distance)
  };
}

/** Teil der Stunde, in dem die Sonne höher als `height` (Sinus) steht, als Stundenwinkel; sonst null. @returns {[number, number] | null} */
function timeAbove({ base, swing, end }, height) {
  const needed = height - base;
  if (needed >= swing) return null;
  const limit = needed <= -swing ? Math.PI : Math.acos(needed / swing);
  /** @type {[number, number]} */
  const range = [Math.max(end - HOUR_ANGLE, -limit), Math.min(end, limit)];
  return range[1] > range[0] ? range : null;
}

/** Mittlere Sonnenhöhe mal Dauer. @param {SunPath} path @param {[number, number]} range */
const beamLength = ({ base, swing }, [from, to]) => base * (to - from) + swing * (Math.sin(to) - Math.sin(from));

const clearSky = (height) => TRANSMISSION ** ((1 / height) ** AIR_MASS_POWER);
/** Sonnenhöhe, ab der bei klarem Himmel so viel Strahlung ankommt */
const heightFor = (share) => (share >= clearSky(NO_LIMIT) ? OUT_OF_REACH : (Math.log(TRANSMISSION) / Math.log(share)) ** (1 / AIR_MASS_POWER));

/** Bei tiefer Sonne kann nicht mehr ankommen, als klarer Himmel durchlässt. */
function limitBeam(beam, solar, height) {
  const limit = CLEAR_SKY_MARGIN * solar * clearSky(height);
  if (beam <= limit || height >= NO_LIMIT) return beam;
  if (height <= FULL_LIMIT) return limit;
  const t = (height - FULL_LIMIT) / (NO_LIMIT - FULL_LIMIT);
  return limit + t * t * (3 - 2 * t) * (beam - limit);
}

/** Summe von `value(Sonnenhöhe)` über den Zeitraum, an den Knicken der Kurve geteilt. @param {SunPath} path @param {[number, number]} range */
function integrate({ base, swing }, [from, to], heights, value) {
  const bends = heights.filter((h) => h > base - swing && h < base + swing).flatMap((h) => [Math.acos((h - base) / swing), -Math.acos((h - base) / swing)]);
  const edges = [from, ...[...new Set(bends)].filter((x) => x > from && x < to).sort((a, b) => a - b), to];
  let sum = 0;
  for (let i = 1; i < edges.length; i++) {
    const half = (edges[i] - edges[i - 1]) / 2;
    const middle = (edges[i] + edges[i - 1]) / 2;
    for (const [x, weight] of GAUSS) sum += weight * half * value(base + swing * Math.cos(middle + half * x));
  }
  return sum;
}

/**
 * Sekunden Sonnenschein in der Stunde bis zum Ende der Bahn.
 * @param {number} direct direkte Strahlung auf die Ebene, W/m²
 * @param {SunPath} path
 */
export function sunshineSeconds(direct, path) {
  if (Number.isNaN(direct)) return NaN;
  const up = direct > 0 ? timeAbove(path, 0) : null;
  if (!up) return 0;
  const beam = Math.min(SUN_FULL, (direct * HOUR_ANGLE) / beamLength(path, up), path.solar);
  if (beam <= SUN_FROM) return 0;
  const bright = timeAbove(path, heightFor(SUN_FROM / (CLEAR_SKY_MARGIN * path.solar)));
  if (!bright) return 0;
  const bends = [heightFor(beam / (CLEAR_SKY_MARGIN * path.solar)), FULL_LIMIT, NO_LIMIT];
  const share = integrate(path, bright, bends, (height) => Math.max(0, limitBeam(beam, path.solar, height) - SUN_FROM) / (SUN_FULL - SUN_FROM));
  return HOUR * Math.min(1, share / HOUR_ANGLE);
}

/** Direkte Strahlung auf eine Fläche, die zur Sonne zeigt, im Mittel der Stunde (W/m²). @param {number} direct @param {SunPath} path */
export function directNormal(direct, path) {
  if (Number.isNaN(direct)) return NaN;
  const up = direct > 0 ? timeAbove(path, 0) : null;
  if (!up) return 0;
  const { base, swing, end, solar } = path;
  const beam = Math.min((direct * HOUR_ANGLE) / beamLength(path, up), solar);
  const lowest = end - HOUR_ANGLE <= -Math.PI ? base - swing : base + swing * Math.min(Math.cos(end), Math.cos(end - HOUR_ANGLE));
  if (lowest >= NO_LIMIT) return beam;
  const bends = [heightFor(beam / (CLEAR_SKY_MARGIN * solar)), FULL_LIMIT, NO_LIMIT];
  return integrate(path, up, bends, (height) => limitBeam(beam, solar, height)) / HOUR_ANGLE;
}

/** Diffuser Teil der Strahlung (W/m²) für Modelle, die nur die Summe nennen. @param {number} total @param {SunPath} path */
export function diffuseOf(total, path) {
  if (!(total > 0)) return Number.isNaN(total) ? NaN : 0;
  const up = timeAbove(path, 0);
  const length = up ? beamLength(path, up) : 0;
  const above = (path.solar * length) / HOUR_ANGLE;
  if (!up || above <= 5) return total;
  const k = total / Math.min(above, 0.95 * SOLAR_CONSTANT);
  const z = Math.acos(Math.min(1, length / (up[1] - up[0])));
  const share = 0.718 + 1.58 * k + 0.991 * z - 5.084 * k * k - 2.11 * k * z - 1.16 * z * z
    + 2.918 * k ** 3 + 1.307 * k * k * z + 0.762 * k * z * z + 0.432 * z ** 3;
  return Math.min(Math.max(share * total, 0), total);
}

const CLEAR_STEPS = 60;
/** Unter dieser Stärke sagt der Wert einer Stunde nichts über die Klarheit des Himmels. */
const DARK = 5 / SOLAR_CONSTANT;

/** Stärke nach Sonnenhöhe (Sinus) bei klarem Himmel; UV wird bei tiefer Sonne stärker geschluckt. */
export const CLEAR_UV = (height) => (height > 0.005 ? height * Math.exp(-0.057 / height) : 0);
export const CLEAR_SUN = (height) => Math.max(0, height);

/** Mittlere Stärke bei klarem Himmel in den `duration` Sekunden vor `seconds` */
function clearMean(strength, seconds, duration, lat, lon) {
  const { base, swing, end } = sunPath(seconds, lat, lon);
  const width = (duration / DAY) * 2 * Math.PI;
  let sum = 0;
  for (let k = 0; k < CLEAR_STEPS; k++) sum += strength(base + swing * Math.cos(end - width + ((k + 0.5) * width) / CLEAR_STEPS));
  return sum / CLEAR_STEPS;
}

/**
 * UV-Index oder Strahlung der Viertelstunde bis `seconds`. Zwischen den Stunden wird die Klarheit des Himmels verbunden, nicht der Wert selbst.
 * @param {(seconds: number) => number} hourlyAt Wert der Stunde bis zu einem vollen Zeitpunkt
 * @param {(height: number) => number} strength CLEAR_UV oder CLEAR_SUN
 */
export function quarterSun(hourlyAt, strength, seconds, lat, lon) {
  const quarter = HOUR / 4;
  const shifted = seconds + (HOUR - quarter) / 2;
  const hour = Math.floor(shifted / HOUR) * HOUR;
  const clearness = [-1, 0, 1, 2].map((k) => {
    const clear = clearMean(strength, hour + k * HOUR, HOUR, lat, lon);
    return clear > DARK ? hourlyAt(hour + k * HOUR) / clear : NaN;
  });
  const known = (...order) => order.map((i) => clearness[i]).find((v) => !Number.isNaN(v));
  const [a, b, c, d] = [known(0, 1, 2, 3), known(1, 0, 2, 3), known(2, 1, 0, 3), known(3, 2, 1, 0)];
  if (a === undefined || b === undefined || c === undefined || d === undefined) return 0;
  const between = curve(a, b, c, d, (shifted - hour) / HOUR);
  return Math.min(Math.max(between, Math.min(b, c)), Math.max(b, c)) * clearMean(strength, seconds, quarter, lat, lon);
}

/** Der Rand der Sonne und die Brechung der Luft */
const HORIZON = Math.sin(0.83333 * RAD);

/** Auf- und Untergang des Tages, der um `midnight` (Ortszeit) beginnt. */
export function sunTimes(midnight, utcOffsetSeconds, lat, lon) {
  const noon = 12 * HOUR - (lon / 15) * HOUR;
  const halfDay = (seconds) => {
    const { declination, equation } = sunAt(seconds);
    const cosine = -(HORIZON + Math.sin(lat * RAD) * Math.sin(declination)) / (Math.cos(lat * RAD) * Math.cos(declination));
    return { length: (Math.acos(cosine) / RAD / 15) * HOUR, equation: equation * HOUR };
  };
  const start = midnight + utcOffsetSeconds;
  const first = halfDay(start + noon);
  return [-1, 1].map((side) => {
    const { length, equation } = halfDay(start + noon + side * first.length - first.equation);
    return start + noon + side * length - equation;
  });
}
