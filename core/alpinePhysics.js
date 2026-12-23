/**
 * BEST WEATHER — Shared Alpine Thermodynamics & Wet-Bulb Physics
 * Used identically by MicroEngine (main thread) and physics.worker.js (off-thread).
 */

/**
 * Barometrisch druckkorrigierte Wet-Bulb-Temperatur (Feuchtkugeltemperatur)
 * nach Stull (2011) + Sprung/Jensen/Sonntag Newton-Raphson-Korrektur im Gebirge.
 */
export function computeWetBulbTemp(t, rh, pressureHpa = null) {
  if (typeof t !== 'number' || isNaN(t)) return 0;
  const r = Math.max(1, Math.min(100, (typeof rh === 'number' && !isNaN(rh)) ? rh : 65));

  let tw = t * Math.atan(0.151977 * Math.pow(r + 8.313659, 0.5)) +
    Math.atan(t + r) -
    Math.atan(r - 1.676331) +
    0.00391838 * Math.pow(r, 1.5) * Math.atan(0.023101 * r) -
    4.686035;

  const p = (typeof pressureHpa === 'number' && pressureHpa > 200 && pressureHpa < 1100) ? pressureHpa : 1013.25;
  if (Math.abs(p - 1013.25) < 15) {
    return Math.round(tw * 100) / 100;
  }

  const es = (temp) => 6.112 * Math.exp((17.67 * temp) / (temp + 243.5));
  const esT = es(t);
  const e = (r / 100) * esT;

  for (let iter = 0; iter < 2; iter++) {
    const esTw = es(tw);
    const gamma = 0.000662 * p * (1 + 0.00115 * tw);
    const f = esTw - gamma * (t - tw) - e;
    const df = esTw * ((17.67 * 243.5) / Math.pow(tw + 243.5, 2)) + gamma;
    if (Math.abs(df) > 0.0001) {
      tw = tw - (f / df);
    }
  }

  return Math.round(tw * 100) / 100;
}

/**
 * Schneefallgrenze auf Basis barometrisch korrigierter Wet-Bulb-Temperatur (Tw = 1.0 °C)
 * anhand der Druckflächen (1000, 925, 850, 700, 600, 500 hPa) und 2m-Werte.
 */
export function calculateWetBulbSnowLevel(h, hourIdx = 0, peakElevation = 2000) {
  if (!h) {
    return { snowLevelMeters: 2000, freezingLevelMeters: 2300, isFallback: true };
  }

  const dryFreezingLevel = (h.freezing_level_height && typeof h.freezing_level_height[hourIdx] === 'number')
    ? h.freezing_level_height[hourIdx]
    : 2500;

  const levels = [1000, 925, 850, 700, 600, 500];
  const layerPoints = [];

  const t2m = (h.temperature_2m && typeof h.temperature_2m[hourIdx] === 'number') ? h.temperature_2m[hourIdx] : null;
  const rh2m = (h.relative_humidity_2m && typeof h.relative_humidity_2m[hourIdx] === 'number') ? h.relative_humidity_2m[hourIdx] : 70;
  const pSurface = (h.surface_pressure && typeof h.surface_pressure[hourIdx] === 'number') ? h.surface_pressure[hourIdx] : 1013.25;
  if (t2m !== null) {
    const tw2m = computeWetBulbTemp(t2m, rh2m, pSurface);
    // Open-Meteo is queried with elevation = terrain.elevation (peakElevation),
    // so t2m/pSurface sit at peakElevation (not an assumed valley floor).
    const anchorZ = Number.isFinite(peakElevation) && peakElevation > 0 ? Math.round(peakElevation) : 500;
    layerPoints.push({ z: anchorZ, t: t2m, rh: rh2m, tw: tw2m });
  }

  for (const lvl of levels) {
    const z = h[`geopotential_height_${lvl}hPa`]?.[hourIdx];
    const t = h[`temperature_${lvl}hPa`]?.[hourIdx];
    const rh = h[`relative_humidity_${lvl}hPa`]?.[hourIdx] || rh2m;
    if (typeof z === 'number' && typeof t === 'number') {
      const tw = computeWetBulbTemp(t, rh, lvl);
      layerPoints.push({ z, t, rh, tw });
    }
  }

  layerPoints.sort((a, b) => a.z - b.z);

  if (layerPoints.length < 2) {
    const surfaceT = t2m !== null ? t2m : 10;
    const surfaceTw = computeWetBulbTemp(surfaceT, rh2m, pSurface);
    const anchorZ = Number.isFinite(peakElevation) && peakElevation > 0 ? Math.round(peakElevation) : 500;
    const snowDeltaZ = ((surfaceTw - 1.0) / 0.65) * 100;
    const estSnowLevel = Math.max(300, Math.round(anchorZ + snowDeltaZ));
    return {
      snowLevelMeters: estSnowLevel,
      freezingLevelMeters: dryFreezingLevel,
      isFallback: true
    };
  }

  let snowZ = null;
  if (layerPoints[0].tw <= 1.0) {
    snowZ = layerPoints[0].z;
  } else {
    for (let i = 0; i < layerPoints.length - 1; i++) {
      const p1 = layerPoints[i];
      const p2 = layerPoints[i + 1];
      if (p1.tw >= 1.0 && p2.tw <= 1.0) {
        const dTw = p1.tw - p2.tw;
        const frac = dTw > 0.01 ? (p1.tw - 1.0) / dTw : 0.5;
        snowZ = Math.round(p1.z + frac * (p2.z - p1.z));
        break;
      }
    }
  }

  if (snowZ === null) {
    const top = layerPoints[layerPoints.length - 1];
    if (top.tw > 1.0) {
      snowZ = Math.round(top.z + ((top.tw - 1.0) / 0.65) * 100);
    } else {
      snowZ = Math.round(layerPoints[0].z);
    }
  }

  snowZ = Math.max(200, Math.min(5000, snowZ));

  return {
    snowLevelMeters: snowZ,
    freezingLevelMeters: dryFreezingLevel,
    isFallback: false
  };
}

/**
 * Berechnet die atmosphärische Lapse-Rate (°C / 100m) aus den Druckflächen 1000..500 hPa.
 */
export function calculatePressureLapseRate(h, hourIdx = 0, targetElevation = null) {
  if (!h) {
    return { lapseRatePer100m: -0.65, isInversion: false, isFallback: true };
  }

  const t1000 = (h.temperature_1000hPa && typeof h.temperature_1000hPa[hourIdx] === 'number') ? h.temperature_1000hPa[hourIdx] : null;
  const t925 = (h.temperature_925hPa && typeof h.temperature_925hPa[hourIdx] === 'number') ? h.temperature_925hPa[hourIdx] : null;
  const t850 = (h.temperature_850hPa && typeof h.temperature_850hPa[hourIdx] === 'number') ? h.temperature_850hPa[hourIdx] : null;
  const t700 = (h.temperature_700hPa && typeof h.temperature_700hPa[hourIdx] === 'number') ? h.temperature_700hPa[hourIdx] : null;
  const t500 = (h.temperature_500hPa && typeof h.temperature_500hPa[hourIdx] === 'number') ? h.temperature_500hPa[hourIdx] : null;
  const t2m = (h.temperature_2m && typeof h.temperature_2m[hourIdx] === 'number') ? h.temperature_2m[hourIdx] : null;

  const z1000 = (h.geopotential_height_1000hPa && typeof h.geopotential_height_1000hPa[hourIdx] === 'number') ? h.geopotential_height_1000hPa[hourIdx] : 180;
  const z925 = (h.geopotential_height_925hPa && typeof h.geopotential_height_925hPa[hourIdx] === 'number') ? h.geopotential_height_925hPa[hourIdx] : 830;
  const z850 = (h.geopotential_height_850hPa && typeof h.geopotential_height_850hPa[hourIdx] === 'number') ? h.geopotential_height_850hPa[hourIdx] : 1457;
  const z700 = (h.geopotential_height_700hPa && typeof h.geopotential_height_700hPa[hourIdx] === 'number') ? h.geopotential_height_700hPa[hourIdx] : 3012;
  const z500 = (h.geopotential_height_500hPa && typeof h.geopotential_height_500hPa[hourIdx] === 'number') ? h.geopotential_height_500hPa[hourIdx] : 5574;

  const hasInversion = (t850 !== null && t925 !== null && t850 >= t925 - 0.2) ||
    (t850 !== null && t2m !== null && t850 > t2m + 1.0) ||
    (t925 !== null && t2m !== null && t925 > t2m + 1.0) ||
    (t850 !== null && t1000 !== null && t850 > t1000);

  let lapseRate = null;

  if (targetElevation !== null) {
    if (targetElevation >= z700 && t700 !== null && t500 !== null) {
      const dz = Math.max(100, z500 - z700);
      lapseRate = ((t500 - t700) / dz) * 100;
    } else if (targetElevation >= z850 && targetElevation < z700 && t850 !== null && t700 !== null) {
      const dz = Math.max(100, z700 - z850);
      lapseRate = ((t700 - t850) / dz) * 100;
    } else if (targetElevation < z850 && t925 !== null && t850 !== null) {
      const dz = Math.max(100, z850 - z925);
      lapseRate = ((t850 - t925) / dz) * 100;
    }
  }

  if (lapseRate === null) {
    if (t850 !== null && t700 !== null) {
      const dz = Math.max(100, z700 - z850);
      lapseRate = ((t700 - t850) / dz) * 100;
    } else if (t700 !== null && t500 !== null) {
      const dz = Math.max(100, z500 - z700);
      lapseRate = ((t500 - t700) / dz) * 100;
    } else if (t850 !== null && t500 !== null) {
      const dz = Math.max(100, z500 - z850);
      lapseRate = ((t500 - t850) / dz) * 100;
    }
  }

  if (lapseRate === null || isNaN(lapseRate)) {
    return {
      lapseRatePer100m: -0.65,
      isInversion: hasInversion,
      isFallback: true
    };
  }

  return {
    lapseRatePer100m: Math.round(lapseRate * 100) / 100,
    isInversion: hasInversion || (lapseRate > 0),
    isFallback: false
  };
}
