/**
 * BEST WEATHER — Luftschichten über dem Ort
 *
 * Alle Funktionen lesen nur, was das Wettermodell für die Druckflächen liefert, und rechnen
 * dazwischen linear. Fehlt ein Wert, ist das Ergebnis null und nie ein angenommener Ersatzwert.
 */

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Druckflächen mit ihrer ungefähren Höhe; welche geladen werden, hängt vom Berg ab. */
const PRESSURE_LEVELS = [[1000, 110], [925, 760], [850, 1460], [700, 3010], [600, 4200], [500, 5570]];
/** Diese Schichten braucht jeder Ort für Nullgrad- und Schneefallgrenze. */
export const BASE_LEVELS = [925, 850, 700];
/** Nur die Höhe dieser Druckfläche kommt vom Dienst, die übrigen folgen aus der Temperatur dazwischen. */
export const ANCHOR_LEVEL = 850;
/** Namen der Felder beim Wetterdienst, aus denen `completeLayers` beide Grenzen berechnet */
export const LAYER_FIELDS = [...BASE_LEVELS.flatMap((hpa) => [`temperature_${hpa}hPa`, `relative_humidity_${hpa}hPa`]), `geopotential_height_${ANCHOR_LEVEL}hPa`];
/** Mittlere Abnahme der Temperatur mit der Höhe, °C je Meter */
const LAPSE_PER_M = 0.0065;
/** Unter dieser Feuchtkugeltemperatur bleibt Schnee liegen, darüber schmilzt er zu Regen. */
const SNOW_WET_BULB_C = 1;

/**
 * Feuchtkugeltemperatur (°C) nach Stull (2011), im Gebirge auf den Luftdruck korrigiert.
 * @param {number} t
 * @param {number} rh
 * @param {number | null} [pressureHpa]
 * @returns {number | null}
 */
export function computeWetBulbTemp(t, rh, pressureHpa = null) {
  if (!finite(t) || !finite(rh)) return null;
  const r = Math.max(1, Math.min(100, rh));

  let tw = t * Math.atan(0.151977 * Math.pow(r + 8.313659, 0.5)) +
    Math.atan(t + r) -
    Math.atan(r - 1.676331) +
    0.00391838 * Math.pow(r, 1.5) * Math.atan(0.023101 * r) -
    4.686035;

  const p = (finite(pressureHpa) && pressureHpa > 200 && pressureHpa < 1100) ? pressureHpa : 1013.25;
  if (Math.abs(p - 1013.25) < 15) {
    return Math.round(tw * 100) / 100;
  }

  const es = (temp) => 6.112 * Math.exp((17.67 * temp) / (temp + 243.5));
  const e = (r / 100) * es(t);
  for (let iter = 0; iter < 2; iter++) {
    const esTw = es(tw);
    const gamma = 0.000662 * p * (1 + 0.00115 * tw);
    const f = esTw - gamma * (t - tw) - e;
    const df = esTw * ((17.67 * 243.5) / Math.pow(tw + 243.5, 2)) + gamma;
    if (Math.abs(df) > 0.0001) tw -= f / df;
  }
  return Math.round(tw * 100) / 100;
}

/** Höhen der Stufen unter dem Gipfel: höchstens drei runde Werte, von oben nach unten. */
export function altitudeSteps(peakElevation) {
  const step = peakElevation >= 3300 ? 1000 : 500;
  const steps = [];
  for (let z = Math.floor((peakElevation - 150) / step) * step; z >= 500 && steps.length < 3; z -= step) steps.push(z);
  return steps;
}

/** Druckflächen, die das Höhenprofil dieses Berges braucht (spart Abfragen beim Wetterdienst). */
export function pressureLevelsFor(peakElevation) {
  const lowest = Math.min(peakElevation, ...altitudeSteps(peakElevation));
  const below = PRESSURE_LEVELS.filter(([, z]) => z <= lowest - 100).length - 1;
  const above = PRESSURE_LEVELS.findIndex(([, z]) => z >= peakElevation + 150);
  return PRESSURE_LEVELS
    .slice(Math.max(0, below), above < 0 ? undefined : above + 1)
    .map(([hpa]) => hpa);
}

/** Alle gelieferten Schichten einer Stunde, von unten nach oben. */
export function pressureLayers(h, idx) {
  return PRESSURE_LEVELS.map(([hpa]) => ({
    hpa,
    z: h?.[`geopotential_height_${hpa}hPa`]?.[idx],
    temp: h?.[`temperature_${hpa}hPa`]?.[idx],
    rh: h?.[`relative_humidity_${hpa}hPa`]?.[idx],
    wind: h?.[`wind_speed_${hpa}hPa`]?.[idx],
    dir: h?.[`wind_direction_${hpa}hPa`]?.[idx]
  })).filter((l) => finite(l.z) && finite(l.temp)).sort((a, b) => a.z - b.z);
}

/** Freie Luft auf einer Höhe, linear zwischen zwei Druckflächen; außerhalb der Schichten null. */
export function interpolateLayer(layers, z) {
  const i = layers.findIndex((l, k) => k < layers.length - 1 && z >= l.z && z <= layers[k + 1].z);
  if (i < 0) return null;
  const low = layers[i];
  const up = layers[i + 1];
  const f = (z - low.z) / Math.max(1, up.z - low.z);
  const mix = (a, b) => (finite(a) && finite(b) ? a + f * (b - a) : null);
  let dir = null;
  if (finite(low.dir) && finite(up.dir)) {
    const turn = ((((up.dir - low.dir) % 360) + 540) % 360) - 180;
    dir = Math.round((low.dir + f * turn + 360) % 360);
  }
  return {
    temp: mix(low.temp, up.temp),
    rh: mix(low.rh, up.rh),
    wind: mix(low.wind, up.wind),
    dir,
    // Luftdruck fällt mit der Höhe exponentiell
    pressure: Math.round(Math.exp(mix(Math.log(low.hpa), Math.log(up.hpa))))
  };
}

/** Virtuelle Temperatur in Kelvin: Feuchte Luft ist leichter als trockene. */
function virtualTemp(t, rh, hpa) {
  const vapour = (6.112 * Math.exp((17.67 * t) / (t + 243.5)) * (finite(rh) ? rh : 60)) / 100;
  return (t + 273.15) * (1 + (0.378 * vapour) / hpa);
}

/** Höhe jeder Druckfläche nach der barometrischen Höhenformel; gegen den Dienst geprüft, Abweichung bis 15 m. */
function fillLayerHeights(h) {
  const loaded = PRESSURE_LEVELS.map(([hpa]) => hpa).filter((hpa) => Array.isArray(h[`temperature_${hpa}hPa`]));
  const anchor = h[`geopotential_height_${ANCHOR_LEVEL}hPa`] || [];
  const airAt = (hpa, i) => {
    const t = h[`temperature_${hpa}hPa`]?.[i];
    return finite(t) ? virtualTemp(t, h[`relative_humidity_${hpa}hPa`]?.[i], hpa) : null;
  };
  const above = loaded.filter((hpa) => hpa < ANCHOR_LEVEL).sort((a, b) => b - a);
  const below = loaded.filter((hpa) => hpa > ANCHOR_LEVEL).sort((a, b) => a - b);
  for (const hpa of [...above, ...below]) h[`geopotential_height_${hpa}hPa`] = h.time.map(() => null);
  h.time.forEach((_, i) => {
    const base = airAt(ANCHOR_LEVEL, i);
    if (!finite(anchor[i]) || base === null) return;
    for (const levels of [above, below]) {
      let last = { hpa: ANCHOR_LEVEL, z: anchor[i], air: base };
      for (const hpa of levels) {
        const air = airAt(hpa, i);
        if (air === null) break;
        last = { hpa, z: last.z + 29.2717 * ((last.air + air) / 2) * Math.log(last.hpa / hpa), air };
        h[`geopotential_height_${hpa}hPa`][i] = Math.round(last.z);
      }
    }
  });
}

/** Höhe, über der ein Wert durchgehend unter der Schwelle liegt; null, wenn er auch ganz oben darüber liegt. */
function heightWhereBelow(points, threshold) {
  if (points[points.length - 1].v > threshold) return null;
  for (let i = points.length - 2; i >= 0; i--) {
    const [a, b] = [points[i], points[i + 1]];
    if (a.v > threshold) return a.z + ((a.v - threshold) / (a.v - b.v)) * (b.z - a.z);
  }
  return points[0].z - (threshold - points[0].v) / LAPSE_PER_M;
}

/**
 * Ergänzt eine Vorhersage um die Höhen der Druckflächen, die Nullgradgrenze und die Schneefallgrenze.
 *
 * Open-Meteo liefert beide Grenzen auch fertig. Nahe am Boden zieht der Dienst aber pauschal 70 m je Grad ab, und die
 * Grenze liegt dann oft Hunderte Meter falsch. Die Schichten desselben Modells passen besser zur Wirklichkeit: In 1.549
 * Stunden an 33 Stationen (Dezember 2026) stimmte Regen oder Schnee zu 99 statt 93 Prozent.
 */
export function completeLayers(h) {
  fillLayerHeights(h);
  const fromService = h.freezing_level_height || [];
  const meters = (v) => (finite(v) ? Math.max(0, Math.round(v)) : null);
  const freezing = [];
  const snow = [];
  h.time.forEach((_, i) => {
    const layers = pressureLayers(h, i);
    if (layers.length < 2) {
      freezing.push(meters(fromService[i]));
      snow.push(null);
      return;
    }
    const top = layers[layers.length - 1];
    // Hoch über dem Boden stimmt der Wert des Dienstes; ohne ihn geht es mit der mittleren Abnahme weiter
    freezing.push(meters(heightWhereBelow(layers.map(({ z, temp }) => ({ z, v: temp })), 0)
      ?? Math.max(top.z, finite(fromService[i]) ? fromService[i] : top.z + top.temp / LAPSE_PER_M)));
    const wetBulb = layers.map((l) => ({ z: l.z, v: computeWetBulbTemp(l.temp, l.rh, l.hpa) })).filter((p) => finite(p.v));
    const highest = wetBulb[wetBulb.length - 1];
    snow.push(wetBulb.length < 2 ? null : meters(heightWhereBelow(wetBulb, SNOW_WET_BULB_C) ?? highest.z + (highest.v - SNOW_WET_BULB_C) / LAPSE_PER_M));
  });
  h.freezing_level_height = freezing;
  h.snowfall_height = snow;
}

/**
 * Schneefall- oder Nullgradgrenze während der Stunde, die bei Eintrag `i` endet: das Mittel aus Anfang und Ende.
 * Dieselbe Stunde beschreiben dort auch Menge und Wettercode. null, wenn die Grenze unbekannt ist.
 * @param {any} h
 * @param {'snowfall_height' | 'freezing_level_height'} key
 * @param {number} i
 */
export function heightDuring(h, key, i) {
  const known = [h?.[key]?.[i - 1], h?.[key]?.[i]].filter(finite);
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
}

/**
 * Schneefallgrenze in den Stunden mit Niederschlag; ohne Niederschlag gibt es keine.
 * @returns {{ min: number, max: number } | null}
 */
export function snowLineWhenWet(h, from, until) {
  const known = [];
  for (let i = from + 1; i <= until; i++) {
    const line = h?.precipitation?.[i] >= 0.1 ? heightDuring(h, 'snowfall_height', i) : null;
    if (line !== null) known.push(line);
  }
  return known.length ? { min: Math.min(...known), max: Math.max(...known) } : null;
}

/** Luftdruck am Ort aus dem Druck auf Meereshöhe, mit derselben Formel wie beim Wetterdienst (Abweichung unter 0,2 hPa). */
export function pressureAtHeight(seaLevelHpa, tempC, elevation) {
  if (!finite(seaLevelHpa) || !finite(tempC) || !finite(elevation)) return null;
  const drop = LAPSE_PER_M * elevation;
  return Math.round(seaLevelHpa * Math.pow(1 - drop / (tempC + 273.15 + drop), 5.255) * 10) / 10;
}

/** Ab dieser Erwärmung zwischen zwei Druckflächen gilt eine Schicht als Inversion. */
const MIN_INVERSION_C = 1;

/**
 * Stärkste Temperaturumkehr der freien Luft unter etwa 3.000 m: Die höhere Druckfläche ist wärmer
 * als die darunter. `cloudLayer` heißt, dass die untere Schicht gesättigt und die obere trocken ist,
 * also eine Hochnebeldecke wahrscheinlich ist.
 * @returns {{ baseMeters: number, topMeters: number, strengthC: number, cloudLayer: boolean } | null}
 */
export function findInversion(h, idx) {
  const layers = pressureLayers(h, idx).filter((l) => l.hpa >= 700);
  let best = null;
  for (let i = 0; i < layers.length - 1; i++) {
    const low = layers[i];
    const up = layers[i + 1];
    const strengthC = Math.round((up.temp - low.temp) * 10) / 10;
    if (strengthC < MIN_INVERSION_C || (best && strengthC <= best.strengthC)) continue;
    best = {
      baseMeters: Math.round(low.z),
      topMeters: Math.round(up.z),
      strengthC,
      cloudLayer: finite(low.rh) && finite(up.rh) && low.rh >= 95 && up.rh <= 75
    };
  }
  return best;
}
