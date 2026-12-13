/**
 * BEST WEATHER — Hyperlocal Nowcast, Hail-Score & GPX-Collision Engine
 * Isomorphes ES-Modul für Client (Browser) und Server (GitLab CI Dispatcher).
 * Keine DOM-Abhängigkeiten — rein mathematische & meteorologische Berechnung.
 */

/**
 * Multi-Parameter Hagel- & Blitz-Risiko-Score (0–100)
 * Kombiniert Radar-Reflektivität (dBZ), CAPE, 0°C-Grenze, WMO-Code und Böen.
 */
export function computeHailRiskScore({
  maxDbz = 0,
  cape = 0,
  freezingLevelM = 2800,
  weatherCode = 0,
  windGustsKmh = 0,
  rainRateMmH = 0
} = {}) {
  let score = 0;
  const factors = [];

  const effDbz = maxDbz > 0
    ? maxDbz
    : (rainRateMmH > 0 ? Math.round(23.01 + 16 * Math.log10(Math.max(0.1, rainRateMmH))) : 0);

  if (effDbz >= 55) {
    score += 45;
    factors.push(`Radar ≥ ${Math.round(effDbz)} dBZ (Hagel-Kern)`);
  } else if (effDbz >= 48) {
    score += 25;
    factors.push(`Radar ${Math.round(effDbz)} dBZ (Starkniederschlag)`);
  } else if (effDbz >= 42) {
    score += 10;
    factors.push(`Radar ${Math.round(effDbz)} dBZ`);
  }

  if (weatherCode === 96 || weatherCode === 99) {
    score += 30;
    factors.push(weatherCode === 99 ? 'Schweres Hagelgewitter (WMO 99)' : 'Gewitter mit Hagel (WMO 96)');
  } else if (weatherCode === 95) {
    score += 15;
    factors.push('Gewitterzelle (WMO 95)');
  }

  if (cape >= 1200) {
    score += 20;
    factors.push(`Hohe Labilität (CAPE ${Math.round(cape)} J/kg)`);
  } else if (cape >= 650) {
    score += 10;
    factors.push(`Gewitter-Potenzial (CAPE ${Math.round(cape)} J/kg)`);
  }

  if (Number.isFinite(freezingLevelM) && freezingLevelM >= 1400 && freezingLevelM <= 3900 && (cape >= 500 || effDbz >= 45 || weatherCode >= 95)) {
    score += 10;
    factors.push(`0°C-Grenze ${Math.round(freezingLevelM)} m (Hagel-Überlebenszone)`);
  }

  if (windGustsKmh >= 75) {
    score += 10;
    factors.push(`Sturmböen ${Math.round(windGustsKmh)} km/h`);
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  let level = 'none';
  let emoji = '☀️';
  let label = 'Kein Hagel-/Unwetterrisiko';
  if (clamped >= 75) {
    level = 'severe';
    emoji = '🧊';
    label = 'Akute Hagel- & Schwergewittergefahr';
  } else if (clamped >= 50) {
    level = 'warning';
    emoji = '⛈️';
    label = 'Starkes Gewitter / Hagel-Verdacht';
  } else if (clamped >= 30) {
    level = 'watch';
    emoji = '⚡';
    label = 'Erhöhtes Konvektionspotenzial';
  }

  return {
    score: clamped,
    level,
    emoji,
    label,
    effDbz: Math.round(effDbz),
    factors
  };
}

/**
 * Wertet eine geordnete Zeitreihe aus (z. B. 5m/15m-Radar-Slots) und erkennt trockene/nasse Übergänge.
 * @param {Array<{minuteOffset:number, mmH:number, dbz?:number}>} slots
 */
export function analyzeRainNowcastSeries(slots = [], thresholdMmH = 0.18) {
  if (!Array.isArray(slots) || slots.length === 0) {
    return { status: 'dry', summary: 'Trocken in den nächsten 60 Min.', startMin: null, endMin: null, peakMmH: 0, peakDbz: 0 };
  }

  const sorted = [...slots].sort((a, b) => (a.minuteOffset || 0) - (b.minuteOffset || 0));
  const peakMmH = Math.max(0, ...sorted.map(s => Number(s.mmH) || 0));
  const peakDbz = Math.max(0, ...sorted.map(s => Number(s.dbz) || 0));

  const nowSlot = sorted[0];
  const isRainingNow = (Number(nowSlot.mmH) || 0) >= thresholdMmH;

  if (isRainingNow) {
    const firstDry = sorted.find(s => (s.minuteOffset || 0) > 0 && (Number(s.mmH) || 0) < thresholdMmH);
    if (firstDry) {
      return {
        status: 'ending',
        startMin: 0,
        endMin: Math.round(firstDry.minuteOffset),
        peakMmH: Math.round(peakMmH * 10) / 10,
        peakDbz: Math.round(peakDbz),
        summary: `🌧️ Niederschlag aktiv — klingt in ca. ${Math.round(firstDry.minuteOffset)} Min. ab`
      };
    }
    return {
      status: 'continuing',
      startMin: 0,
      endMin: null,
      peakMmH: Math.round(peakMmH * 10) / 10,
      peakDbz: Math.round(peakDbz),
      summary: `🌧️ Anhaltender Niederschlag (bis ${peakMmH.toFixed(1)} mm/h)`
    };
  }

  const firstWetIdx = sorted.findIndex(s => (s.minuteOffset || 0) > 0 && (Number(s.mmH) || 0) >= thresholdMmH);
  if (firstWetIdx >= 0) {
    const startMin = Math.round(sorted[firstWetIdx].minuteOffset);
    let endMin = null;
    for (let i = firstWetIdx + 1; i < sorted.length; i++) {
      if ((Number(sorted[i].mmH) || 0) < thresholdMmH) {
        endMin = Math.round(sorted[i].minuteOffset);
        break;
      }
    }
    const durStr = endMin && endMin > startMin ? ` (~${endMin - startMin} Min. Dauer)` : '';
    const heavyTag = peakDbz >= 45 || peakMmH >= 5 ? 'kräftiger ' : '';
    return {
      status: 'incoming',
      startMin,
      endMin,
      peakMmH: Math.round(peakMmH * 10) / 10,
      peakDbz: Math.round(peakDbz),
      summary: `🌧️ ${heavyTag ? 'Kräftiger ' : ''}Regen ab ca. +${startMin} Min.${durStr}`
    };
  }

  return {
    status: 'dry',
    startMin: null,
    endMin: null,
    peakMmH: Math.round(peakMmH * 10) / 10,
    peakDbz: Math.round(peakDbz),
    summary: '☀️ Trocken in den nächsten 60–90 Min.'
  };
}

/**
 * Erstellt normalisierte Nowcast-Slots aus Open-Meteo minutely_15 relativ zu nowMs.
 * Verhindert den 00:00-Index-Bug bei fehlendem past_minutely_15.
 */
export function buildMinutely15Slots(minutely15, nowMs = Date.now(), maxMin = 90, utcOffsetSeconds = null) {
  const slots = [];
  if (!minutely15 || !Array.isArray(minutely15.time) || !Array.isArray(minutely15.precipitation)) {
    return slots;
  }
  const hasOffset = typeof utcOffsetSeconds === 'number' && Number.isFinite(utcOffsetSeconds);
  const seenOffsets = new Set();
  for (let i = 0; i < minutely15.time.length; i++) {
    const raw = String(minutely15.time[i] || '');
    let tMs;
    if (hasOffset && raw && !/Z$|[+-]\d{2}:\d{2}$/.test(raw)) {
      tMs = Date.parse(`${raw.length === 16 ? `${raw}:00` : raw}Z`) - utcOffsetSeconds * 1000;
    } else {
      tMs = new Date(raw).getTime();
    }
    if (!Number.isFinite(tMs)) continue;
    const diffMin = Math.round((tMs - nowMs) / 60000);
    if (diffMin >= -10 && diffMin <= maxMin) {
      const mOff = Math.max(0, diffMin);
      if (seenOffsets.has(mOff)) continue;
      seenOffsets.add(mOff);
      slots.push({
        minuteOffset: mOff,
        mmH: (Number(minutely15.precipitation[i]) || 0) * 4,
        weatherCode: Number(minutely15.weather_code?.[i]) || 0
      });
    }
  }
  return slots;
}

/**
 * Prüft Kollision einer zeitgestempelten GPX-Tour mit Niederschlag, Gewitter & Hagelzellen
 */
export function detectRouteRadarCollision({
  timedPoints = [],
  hourly = null,
  sampleRadarFn = null,
  radarFrames = null
} = {}) {
  if (!Array.isArray(timedPoints) || timedPoints.length < 2) {
    return { hasCollision: false, riskLevel: 'green', title: '', detail: '' };
  }

  const hTimes = hourly?.time || [];
  const hCape = hourly?.cape || [];
  const hCode = hourly?.weather_code || [];
  const hPrecip = hourly?.precipitation || [];
  const hGusts = hourly?.wind_gusts_10m || [];
  const hFreeze = hourly?.freezing_level_height || [];

  const findClosestHourIdx = (ms) => {
    if (hTimes.length === 0) return -1;
    let best = 0, minD = Infinity;
    for (let i = 0; i < hTimes.length; i++) {
      const diff = Math.abs(new Date(hTimes[i]).getTime() - ms);
      if (diff < minD) { minD = diff; best = i; }
    }
    return minD <= 3 * 3600000 ? best : -1;
  };

  let worstScore = 0;
  let worstMeta = null;

  const step = Math.max(1, Math.floor(timedPoints.length / 24));
  for (let i = 0; i < timedPoints.length; i += step) {
    const pt = timedPoints[i];
    const arrivalMs = pt.arrivalMs || (pt.arrivalDate ? pt.arrivalDate.getTime() : 0);
    if (!arrivalMs) continue;

    let dbz = 0;
    let radarMmH = 0;
    if (typeof sampleRadarFn === 'function' && Array.isArray(radarFrames) && radarFrames.length > 0) {
      let bestFrame = radarFrames[0];
      let minFrameD = Infinity;
      for (const f of radarFrames) {
        const ts = f.timestampMs || (f.time ? f.time * 1000 : 0);
        const d = Math.abs(ts - arrivalMs);
        if (d < minFrameD) { minFrameD = d; bestFrame = f; }
      }
      if (minFrameD <= 45 * 60 * 1000 && bestFrame?.rvPath) {
        const res = sampleRadarFn(pt.lat, pt.lon, bestFrame.rvPath);
        if (res && res.hasTile) {
          dbz = Number(res.dbz) || 0;
          radarMmH = Number(res.rateMmH) || 0;
        }
      }
    }

    let cape = 0, code = 0, precip = radarMmH, gusts = 0, freeze = 2800;
    if (hTimes.length > 0) {
      const hi = findClosestHourIdx(arrivalMs);
      if (hi >= 0) {
        cape = Number(hCape[hi]) || 0;
        code = Number(hCode[hi]) || 0;
        precip = Math.max(radarMmH, Number(hPrecip[hi]) || 0);
        gusts = Number(hGusts[hi]) || 0;
        if (Number.isFinite(Number(hFreeze[hi]))) freeze = Number(hFreeze[hi]);
      }
    }

    const hail = computeHailRiskScore({
      maxDbz: dbz,
      cape,
      freezingLevelM: freeze,
      weatherCode: code,
      windGustsKmh: gusts,
      rainRateMmH: precip
    });

    const precipScore = precip >= 3.0 ? 55 : (precip >= 0.6 ? 32 : 0);
    const totalScore = Math.max(hail.score, precipScore);

    if (totalScore > worstScore) {
      worstScore = totalScore;
      worstMeta = { pt, arrivalMs, hail, precip, cape, code, gusts, dbz };
    }
  }

  if (!worstMeta || worstScore < 30) {
    return { hasCollision: false, riskLevel: 'green', title: '', detail: '' };
  }

  const dt = new Date(worstMeta.arrivalMs);
  const timeStr = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')} Uhr`;
  const kmStr = `${(worstMeta.pt.distFromStartKm || 0).toFixed(1)} km`;
  const eleStr = `${Math.round(worstMeta.pt.ele || 0).toLocaleString('de-DE')} m`;

  if (worstScore >= 50) {
    const isHail = worstMeta.hail.score >= 70;
    return {
      hasCollision: true,
      riskLevel: 'red',
      score: worstScore,
      title: isHail
        ? `🧊 Routen-Kollision: Hagel-/Schwergewitter um ${timeStr}`
        : `⛈️ Routen-Kollision: Starkregen/Gewitter um ${timeStr}`,
      detail: `Bei aktuellem Tempo erreichst du km ${kmStr} (${eleStr}) genau zur Zellpassage (${worstMeta.hail.factors[0] || `${worstMeta.precip.toFixed(1)} mm/h`}). Empfehlung: Start vorziehen oder rechtzeitig Schutz/Abstieg einplanen.`,
      collisionPoint: worstMeta.pt,
      collisionTimeStr: timeStr,
      hailRisk: worstMeta.hail
    };
  }

  return {
    hasCollision: true,
    riskLevel: 'amber',
    score: worstScore,
    title: `🌧️ Schauer-/Konvektionsfenster auf Route um ${timeStr}`,
    detail: `Bei km ${kmStr} (${eleStr}) ist mit ${worstMeta.precip >= 0.5 ? `${worstMeta.precip.toFixed(1)} mm/h Niederschlag` : `CAPE ${Math.round(worstMeta.cape)} J/kg`} zu rechnen.`,
    collisionPoint: worstMeta.pt,
    collisionTimeStr: timeStr,
    hailRisk: worstMeta.hail
  };
}

/**
 * Prüft für den adaptiven GitLab Gewitter-Boost, ob in den nächsten 12h Konvektion/Hagel droht.
 */
export function recommendStormBoostCron(hourly = {}, currentHourIdx = 0) {
  if (!hourly || !Array.isArray(hourly.time)) {
    return { shouldBoost: false, maxCape: 0, hasStormCode: false, recommendedCron: null };
  }
  const end = Math.min(hourly.time.length, currentHourIdx + 12);
  let maxCape = 0;
  let hasStormCode = false;
  for (let i = Math.max(0, currentHourIdx); i < end; i++) {
    const c = Number(hourly.cape?.[i]) || 0;
    if (c > maxCape) maxCape = c;
    const wc = Number(hourly.weather_code?.[i]) || 0;
    if (wc >= 95) hasStormCode = true;
  }
  const shouldBoost = hasStormCode || maxCape >= 800;
  return {
    shouldBoost,
    maxCape: Math.round(maxCape),
    hasStormCode,
    recommendedCron: shouldBoost ? '*/15 12-21 * * *' : null
  };
}
