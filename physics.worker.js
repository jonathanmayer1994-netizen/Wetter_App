/**
 * BEST WEATHER — Dedicated Alpine Physics & Microclimate Web Worker
 * Offloads vertical altitude profile interpolation from the main UI thread.
 */

import {
  calculatePressureLapseRate,
  computeWetBulbTemp,
  calculateWetBulbSnowLevel
} from './core/alpinePhysics.js';

self.onmessage = function (e) {
  const { id, action, payload } = e.data;

  try {
    let result = null;
    if (action === 'computeAltitudeProfileFull') {
      result = computeAltitudeProfileFull(payload);
    } else {
      throw new Error(`Unsupported physics worker action: ${String(action)}`);
    }

    self.postMessage({ id, status: 'success', data: result });
  } catch (err) {
    self.postMessage({ id, status: 'error', error: err.message });
  }
};

/**
 * Full 24-hour Alpine altitude profile interpolation across 4 key atmospheric levels
 */
function computeAltitudeProfileFull({ weatherData, peakElevation }) {
  const h = weatherData.hourly;
  if (!h || !h.time) return null;

  const valleyZ = Math.max(500, Math.min(1800, Math.round(peakElevation * 0.38)));
  const midZ = Math.round((peakElevation + valleyZ) / 2);
  const peakZ = Math.round(peakElevation);
  const highZ = Math.round(peakElevation + 800);

  const steps = [
    { name: 'Talboden', z: valleyZ, icon: '🏡', tpi: -25 },
    { name: 'Mittelstation', z: midZ, icon: '🌲', tpi: 0 },
    { name: 'Gipfel / Grat', z: peakZ, icon: '🏔️', tpi: 25 },
    { name: 'Freie Atmosphäre', z: highZ, icon: '🦅', tpi: 15 }
  ];

  // Finde den Index der aktuellen Stunde
  const nowMs = Date.now();
  let startIdx = 0;
  let minDiff = Infinity;
  for (let i = 0; i < Math.min(48, h.time.length); i++) {
    const diff = Math.abs(new Date(h.time[i]).getTime() - nowMs);
    if (diff < minDiff) {
      minDiff = diff;
      startIdx = i;
    }
  }

  const maxSteps = Math.min(25, h.time.length - startIdx);
  const hourlyProfiles = [];
  for (let stepIdx = 0; stepIdx < maxSteps; stepIdx++) {
    const i = startIdx + stepIdx;
    const timeStr = h.time[i];
    const { lapseRatePer100m, isInversion } = calculatePressureLapseRate(h, i, peakElevation);
    const { snowLevelMeters, freezingLevelMeters } = calculateWetBulbSnowLevel(h, i, peakElevation);

    const hourNum = new Date(timeStr).getHours();
    const hourObj = {
      offset: stepIdx,
      rawIndex: i,
      time: timeStr,
      hour: hourNum,
      weatherCode: (h.weather_code && h.weather_code[i] !== undefined) ? h.weather_code[i] : null,
      isDay: (h.is_day && h.is_day[i] !== undefined) ? h.is_day[i] === 1 : (hourNum >= 6 && hourNum <= 20),
      freezingLevel: freezingLevelMeters,
      snowLevel: snowLevelMeters,
      precip: h.precipitation ? h.precipitation[i] : 0,
      lapseRatePer100m,
      inversionActive: isInversion,
      levels: []
    };

    const levels = [1000, 925, 850, 700, 600, 500];
    const stack = levels.map(hpa => ({
      hpa,
      z: h[`geopotential_height_${hpa}hPa`]?.[i],
      temp: h[`temperature_${hpa}hPa`]?.[i],
      wind: h[`wind_speed_${hpa}hPa`]?.[i],
      dir: h[`wind_direction_${hpa}hPa`]?.[i],
      rh: h[`relative_humidity_${hpa}hPa`]?.[i]
    })).filter(l => typeof l.z === 'number' && Number.isFinite(l.z) && typeof l.temp === 'number' && Number.isFinite(l.temp))
      .sort((a, b) => a.z - b.z);

    for (const step of steps) {
      let t = 0;
      let w = 0;
      let d = 250;
      const defaultWind = (h.wind_speed_10m && typeof h.wind_speed_10m[i] === 'number' && Number.isFinite(h.wind_speed_10m[i])) ? h.wind_speed_10m[i] : 10;
      const defaultTemp = (h.temperature_2m && typeof h.temperature_2m[i] === 'number' && Number.isFinite(h.temperature_2m[i])) ? h.temperature_2m[i] : 10;
      const defaultDir = (h.wind_direction_10m && typeof h.wind_direction_10m[i] === 'number' && Number.isFinite(h.wind_direction_10m[i])) ? h.wind_direction_10m[i] : 210;
      let stepRh = (h.relative_humidity_2m && typeof h.relative_humidity_2m[i] === 'number' && Number.isFinite(h.relative_humidity_2m[i])) ? h.relative_humidity_2m[i] : 70;

      if (stack.length >= 2) {
        if (step.z < stack[0].z) {
          const low = stack[0];
          const dz = step.z - low.z;
          t = low.temp + (dz / 100) * lapseRatePer100m;
          w = (typeof low.wind === 'number') ? low.wind : (defaultWind * (1 + (step.z / 2000)));
          d = (typeof low.dir === 'number') ? low.dir : defaultDir;
          stepRh = (typeof low.rh === 'number') ? low.rh : stepRh;
        } else if (step.z > stack[stack.length - 1].z) {
          const up = stack[stack.length - 1];
          const dz = step.z - up.z;
          t = up.temp + (dz / 100) * lapseRatePer100m;
          w = (typeof up.wind === 'number') ? up.wind : (defaultWind * (1 + (step.z / 2000)));
          d = (typeof up.dir === 'number') ? up.dir : defaultDir;
          stepRh = (typeof up.rh === 'number') ? up.rh : stepRh;
        } else {
          let low = stack[0];
          let up = stack[stack.length - 1];
          for (let k = 0; k < stack.length - 1; k++) {
            if (step.z >= stack[k].z && step.z <= stack[k + 1].z) {
              low = stack[k];
              up = stack[k + 1];
              break;
            }
          }
          const weight = Math.max(0, Math.min(1, (step.z - low.z) / Math.max(1, up.z - low.z)));
          t = low.temp + weight * (up.temp - low.temp);
          const lowW = (typeof low.wind === 'number') ? low.wind : defaultWind;
          const upW = (typeof up.wind === 'number') ? up.wind : lowW;
          w = lowW + weight * (upW - lowW);
          const lowD = (typeof low.dir === 'number') ? low.dir : defaultDir;
          const upD = (typeof up.dir === 'number') ? up.dir : lowD;
          const diff = ((((upD - lowD) % 360) + 540) % 360) - 180;
          d = ((lowD + weight * diff) % 360 + 360) % 360;
          const lowRh = (typeof low.rh === 'number') ? low.rh : stepRh;
          const upRh = (typeof up.rh === 'number') ? up.rh : lowRh;
          stepRh = lowRh + weight * (upRh - lowRh);
        }
      } else {
        t = defaultTemp + ((step.z - valleyZ) / 100) * lapseRatePer100m;
        w = defaultWind * (1 + (step.z / 2000));
        d = (defaultDir + Math.min(65, (step.z / 4000) * 65)) % 360;
      }

      // Orographische Korrektur für Talboden / Hang / Gipfel (insbesondere bei Inversion)
      const windDampener = 1 / (1 + Math.max(0, w) / 16);
      const invStrength = Math.max(0, lapseRatePer100m);
      if (isInversion) {
        if (step.tpi < -8) {
          const poolDepth = 1.5 + (invStrength * 1.8) + (Math.abs(step.tpi) / 20);
          t -= Math.min(5.5, poolDepth) * windDampener;
        } else if (step.tpi > 8 && step.name.includes('Gipfel')) {
          const ridgeWarmth = (invStrength * 1.5) + (step.tpi / 35);
          t += Math.min(4.0, Math.max(0.2, ridgeWarmth));
        } else if (step.tpi === 0) {
          t += Math.min(2.5, Math.max(0.1, invStrength * 1.1));
        }
      }

      // Föhn- & Talwind-Heuristik im Höhenprofil (nur bei peakElevation > 800 m)
      let stepFoehn = false;
      let stepFoehnNote = null;
      let stepWindNote = null;

      if (peakElevation > 800) {
        const isSouthWind = (d >= 140 && d <= 230);
        const isNorthWind = (d >= 320 || d <= 40);
        const isDry = stepRh <= 60;
        const isWindy = w >= 16;

        if ((isSouthWind || isNorthWind) && isDry && isWindy && step.z < peakElevation) {
          const foehnBoostT = Math.min(4.0, Math.max(1.8, 1.8 + (w / 35) * 1.5));
          const foehnBoostW = Math.min(25, Math.max(8, Math.round(w * 0.35 + 8)));
          t += foehnBoostT;
          w += foehnBoostW;
          stepRh = Math.max(15, stepRh - 20);
          stepFoehn = true;
          stepFoehnNote = `${isSouthWind ? 'Südföhn' : 'Nordföhn'} (+${Math.round(foehnBoostT * 10) / 10}°C)`;
          hourObj.foehnActive = true;
        }

        const cloudVal = (h.cloud_cover && h.cloud_cover[i] !== undefined) ? h.cloud_cover[i] : 50;
        if (!stepFoehn && cloudVal <= 45) {
          const hHour = hourObj.hour;
          if (hHour >= 8 && hHour <= 18 && (step.name.includes('Mittelstation') || step.name.includes('Talboden'))) {
            w += 8;
            t += 0.8;
            stepWindNote = 'Hangaufwind';
          } else if ((hHour < 6 || hHour > 20) && step.name.includes('Talboden')) {
            w += 6;
            t -= 1.2;
            stepWindNote = 'Hangabwind';
          }
        }
      }

      const tw = computeWetBulbTemp(t, stepRh);
      let precipType = 'Regen';
      let precipIcon = '💧';
      let isSnow = false;
      if (tw <= 0.5 || t <= 0.0 || step.z >= hourObj.snowLevel) {
        precipType = 'Schnee';
        precipIcon = '❄️';
        isSnow = true;
      } else if (tw <= 1.8) {
        precipType = 'Schneeregen';
        precipIcon = '🌨️';
      }

      let felt = t;
      if (t <= 10 && w >= 5) {
        felt = 13.12 + (0.6215 * t) - (11.37 * Math.pow(w, 0.16)) + (0.3965 * t * Math.pow(w, 0.16));
      } else if (t > 10) {
        felt = t - (w * 0.04);
      }

      const pressHpa = Math.round(1013.25 * Math.pow(1 - (0.0065 * step.z) / 288.15, 5.255));
      const gusts = Math.round(w * 1.35);
      const freezingDiff = Math.round(step.z - hourObj.snowLevel);
      const compassDirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
      const dirIndex = Math.floor((Math.round(d) / 22.5) + 0.5) % 16;
      const dirLabel = compassDirs[dirIndex];

      hourObj.levels.push({
        name: step.name,
        icon: step.icon,
        z: step.z,
        temp: Math.round(t * 10) / 10,
        feltTemp: Math.round(felt),
        wetBulbTemp: Math.round(tw * 10) / 10,
        wind: Math.round(w),
        gusts,
        windDir: Math.round(d),
        windDirText: dirLabel,
        pressureHpa: pressHpa,
        freezingDiff,
        precipType,
        precipIcon,
        isAboveFreezing: t > 0,
        isSnow,
        foehnActive: stepFoehn,
        foehnNote: stepFoehnNote,
        windNote: stepWindNote
      });
    }

    hourlyProfiles.push(hourObj);
  }

  return hourlyProfiles;
}
