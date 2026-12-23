/**
 * BEST WEATHER — Shared Pure Alert & Morning Briefing Engine
 * Runs identically in:
 *   - Cloudflare Workers Push-Relay (`services/push-relay/src/worker.mjs`)
 *   - Local CLI Dispatcher (`scripts/weather-push-dispatcher.mjs`)
 *   - Browser/Node Unit Tests
 * Zero Node.js or DOM dependencies.
 */

import { buildDailyReport } from '../dailyReportEngine.js';
import {
  computeHailRiskScore,
  analyzeRainNowcastSeries,
  buildMinutely15Slots,
  recommendStormBoostCron
} from '../nowcastEngine.js';

export function isHourInQuietWindow(hour, quietStart = 22, quietEnd = 6) {
  if (quietStart === quietEnd) return false;
  if (quietStart > quietEnd) {
    return hour >= quietStart || hour < quietEnd;
  }
  return hour >= quietStart && hour < quietEnd;
}

/**
 * Computes local wall-clock date/time and quiet-window flag for an IANA timezone.
 */
export function getLocalTimeInfo(timeZoneName, quietStart = 22, quietEnd = 6, now = new Date()) {
  const tz = timeZoneName || 'Europe/Berlin';
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    const parts = formatter.formatToParts(now);
    const getPart = (type) => parts.find((p) => p.type === type)?.value;
    const year = getPart('year');
    const month = getPart('month');
    const day = getPart('day');
    let hour = parseInt(getPart('hour'), 10);
    if (hour === 24) hour = 0;
    const minute = parseInt(getPart('minute'), 10);
    const dateString = `${year}-${month}-${day}`;
    const formattedTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    return {
      tz,
      hour,
      minute,
      dateString,
      formattedTime,
      isQuietHours: isHourInQuietWindow(hour, quietStart, quietEnd)
    };
  } catch {
    const fallbackHour = (now.getUTCHours() + 1) % 24;
    return {
      tz: 'UTC+1',
      hour: fallbackHour,
      minute: now.getMinutes(),
      dateString: now.toISOString().slice(0, 10),
      formattedTime: `${String(fallbackHour).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
      isQuietHours: isHourInQuietWindow(fallbackHour, quietStart, quietEnd)
    };
  }
}

/**
 * Checks whether local time is inside the daily morning briefing delivery window.
 * Prevents premature 05:00 delivery while offering catch-up until noon (or +4h).
 */
export function isInMorningBriefingWindow(briefingTimeStr, hour, minute = 0) {
  const [rawH, rawM] = String(briefingTimeStr || '07:00').split(':');
  const parsedH = parseInt(rawH, 10);
  const parsedM = parseInt(rawM, 10);
  const targetHour = Number.isFinite(parsedH) ? parsedH : 7;
  const targetMin = Number.isFinite(parsedM) ? parsedM : 0;
  const targetTotalMin = targetHour * 60 + targetMin;
  const currentTotalMin = hour * 60 + (minute || 0);

  const earliestDepositMin = Math.max(0, targetTotalMin - 15);
  const latestDepositMin = Math.min(24 * 60, Math.max(targetTotalMin + 240, 12 * 60));
  return currentTotalMin >= earliestDepositMin && currentTotalMin < latestDepositMin;
}

/**
 * Builds an on-demand morning briefing payload (e.g. for `POST /v1/devices/me/test` with `{ kind: "briefing" }`).
 */
export function buildMorningBriefingPayload(deviceConfig, weather, timeInfo) {
  const resolvedTime = timeInfo || getLocalTimeInfo(deviceConfig?.location?.tz || 'Europe/Berlin');
  const alert = buildDailyReport(deviceConfig, weather, resolvedTime);
  return {
    ...alert,
    isTest: true,
    tag: `briefing-test-${resolvedTime.dateString}-${Date.now()}`
  };
}

/**
 * Evaluates all weather alert rules for ONE device with isolated cooldown state.
 * When `options.deferStateCommit` is true, state mutations are attached as `alert._onSent()`
 * so callers commit cooldowns only after successful push delivery.
 */
export function evaluateAlertRules(deviceConfig, weather, deviceState, timeInfo, nowMs = Date.now(), options = {}) {
  const alerts = [];
  const deferStateCommit = Boolean(options.deferStateCommit);
  const rules = deviceConfig.rules || {};
  const locName = deviceConfig.location?.name || 'Dein Standort';

  const current = weather.current || {};
  const hourly = weather.hourly || {};
  const currentHour = (() => {
    const hPrefix = `${timeInfo.dateString}T${String(timeInfo.hour).padStart(2, '0')}`;
    if (Array.isArray(hourly.time)) {
      const matched = hourly.time.findIndex((t) => String(t).startsWith(hPrefix));
      if (matched >= 0) return matched;
    }
    return timeInfo.hour;
  })();

  // 1. Morning Briefing (once per local calendar date)
  if (rules.briefingAlert) {
    const alreadySentToday = deviceState.lastBriefingDate === timeInfo.dateString;
    if (!alreadySentToday && isInMorningBriefingWindow(rules.briefingTime, timeInfo.hour, timeInfo.minute)) {
      const dailyReportAlert = buildDailyReport(deviceConfig, weather, timeInfo);
      const applyBriefing = () => {
        deviceState.lastBriefingDate = timeInfo.dateString;
        deviceState.lastBriefingAt = nowMs;
        deviceState.lastBriefingCount = 1;
      };
      if (deferStateCommit) dailyReportAlert._onSent = applyBriefing;
      else applyBriefing();
      alerts.push(dailyReportAlert);
    }
  }

  // 2. Multi-Parameter Hail & Lightning Score (suppresses generic severe alert duplicate)
  let hasHailAlert = false;
  if (rules.hailAlert) {
    const m15Slots = buildMinutely15Slots(weather.minutely_15, nowMs, 120, weather.utc_offset_seconds);
    const m15MaxRain = m15Slots.length ? Math.max(0, ...m15Slots.map((s) => s.mmH)) : 0;
    const m15Codes = m15Slots.map((s) => s.weatherCode || 0);
    const firstConvSlot = m15Slots.find((s) => s.weatherCode >= 95 || s.mmH >= 8);
    const etaStr = firstConvSlot
      ? (firstConvSlot.minuteOffset <= 5 ? ' (ab sofort)' : ` (in ca. ${firstConvSlot.minuteOffset} Min.)`)
      : '';

    const nextCapes = (hourly.cape || []).slice(currentHour, currentHour + 3);
    const maxCape = Math.max(0, ...nextCapes.map((v) => Number(v) || 0));
    const rawFreeze = Number(hourly.freezing_level_height?.[currentHour]);
    const curFreeze = Number.isFinite(rawFreeze) ? rawFreeze : 2800;
    const nextGust = Math.max(
      Number(current.wind_gusts_10m) || 0,
      ...(hourly.wind_gusts_10m || []).slice(currentHour, currentHour + 2).map((v) => Number(v) || 0)
    );
    const nextRain = Math.max(
      Number(current.precipitation) || 0,
      m15MaxRain,
      ...(hourly.precipitation || []).slice(currentHour, currentHour + 2).map((v) => Number(v) || 0)
    );
    const nextCodes = [
      current.weather_code,
      ...m15Codes,
      ...(hourly.weather_code || []).slice(currentHour, currentHour + 2)
    ];
    const worstCode = nextCodes.some((c) => c === 99)
      ? 99
      : nextCodes.some((c) => c === 96)
        ? 96
        : nextCodes.some((c) => c === 95)
          ? 95
          : (current.weather_code || 0);

    const hailRisk = computeHailRiskScore({
      cape: maxCape,
      freezingLevelM: curFreeze,
      weatherCode: worstCode,
      windGustsKmh: nextGust,
      rainRateMmH: nextRain
    });

    const hailThreshold = Math.max(50, Number(rules.hailThreshold) || 50);
    const hailCooldown = 90 * 60 * 1000;
    const isHailCooldown = (nowMs - (deviceState.lastHailAlertAt || 0)) < hailCooldown;
    const escalated = hailRisk.score >= ((deviceState.lastHailScore || 0) + 20);
    if (hailRisk.score >= hailThreshold && (!timeInfo.isQuietHours || hailRisk.score >= 75) && (!isHailCooldown || escalated)) {
      const alertObj = {
        type: 'hail',
        isEmergency: hailRisk.score >= 75,
        title: `${hailRisk.emoji} ${hailRisk.label} (${hailRisk.score}/100)`,
        body: `${locName}${etaStr}: ${hailRisk.factors.slice(0, 3).join(' • ')}. Bitte Fahrzeuge & Tour rechtzeitig schützen.`,
        tag: `hail-${timeInfo.dateString}-${currentHour}`,
        requireInteraction: hailRisk.score >= 75,
        data: { url: './', tab: 'tab-map', overlay: 'precip', type: 'hail' }
      };
      const applyHail = () => {
        deviceState.lastHailAlertAt = nowMs;
        deviceState.lastHailScore = hailRisk.score;
      };
      if (deferStateCommit) alertObj._onSent = applyHail;
      else applyHail();
      alerts.push(alertObj);
      hasHailAlert = true;
    }
  }

  // 2b. Severe Thunderstorm Alert (fallback when no hail alert triggered)
  let hasSevereAlert = hasHailAlert;
  if (rules.severeAlert && !hasHailAlert) {
    const curCode = current.weather_code;
    const nextCodes = (hourly.weather_code || []).slice(currentHour, currentHour + 3);
    const isSevere = [95, 96, 99].includes(curCode) || nextCodes.some((c) => [95, 96, 99].includes(c));
    const severeCooldown = 60 * 60 * 1000;
    const isCooldownActive = (nowMs - (deviceState.lastSevereAlertAt || 0)) < severeCooldown;

    if (isSevere && !isCooldownActive) {
      const alertObj = {
        type: 'severe',
        isEmergency: true,
        title: `⚡ Gewitter laut Vorhersage: ${locName}`,
        body: 'In den nächsten Stunden sind Gewitter mit Hagel oder Starkregen möglich. Bitte rechtzeitig Schutz suchen.',
        tag: `severe-${timeInfo.dateString}-${currentHour}`,
        requireInteraction: true,
        data: { url: './', tab: 'tab-map', type: 'severe' }
      };
      const applySevere = () => { deviceState.lastSevereAlertAt = nowMs; };
      if (deferStateCommit) alertObj._onSent = applySevere;
      else applySevere();
      alerts.push(alertObj);
      hasSevereAlert = true;
    }
  }

  // 3. Wind & Gusts Alert (quiet during night)
  if (rules.windAlert && !hasSevereAlert && !timeInfo.isQuietHours) {
    const threshold = rules.windThreshold || 60;
    const nextGusts = (hourly.wind_gusts_10m || []).slice(currentHour, currentHour + 4).map(Number).filter(Number.isFinite);
    const curGust = Number.isFinite(Number(current.wind_gusts_10m)) ? Number(current.wind_gusts_10m) : 0;
    const maxGust = Math.round(Math.max(curGust, ...nextGusts));

    const windCooldown = 3 * 60 * 60 * 1000;
    const isWindCooldownActive = (nowMs - (deviceState.lastWindAlertAt || 0)) < windCooldown;
    const isSignificantIncrease = maxGust >= ((deviceState.lastWindMax || 0) + 15);

    if (maxGust >= threshold && (!isWindCooldownActive || isSignificantIncrease)) {
      const alertObj = {
        type: 'wind',
        title: `💨 Sturmböen laut Vorhersage (${maxGust} km/h)`,
        body: `In ${locName} werden stürmische Böen von bis zu ${maxGust} km/h erwartet (Schwelle: >${threshold} km/h).`,
        tag: `wind-${timeInfo.dateString}-${Math.floor(currentHour / 3)}`,
        data: { url: './', tab: 'tab-map', type: 'wind' }
      };
      const applyWind = () => {
        deviceState.lastWindAlertAt = nowMs;
        deviceState.lastWindMax = maxGust;
      };
      if (deferStateCommit) alertObj._onSent = applyWind;
      else applyWind();
      alerts.push(alertObj);
    }
  }

  // 4. Frost & Black-Ice Alert (quiet during night)
  if (rules.frostAlert && !hasSevereAlert && !timeInfo.isQuietHours) {
    const curTemp = (typeof current.temperature_2m === 'number' && Number.isFinite(current.temperature_2m)) ? current.temperature_2m : null;
    const nextTemps = (hourly.temperature_2m || [])
      .slice(currentHour, currentHour + 6)
      .filter((v) => typeof v === 'number' && Number.isFinite(v));
    const candidates = curTemp !== null ? [curTemp, ...nextTemps] : nextTemps;
    const minUpcomingTemp = candidates.length > 0 ? Math.min(...candidates) : null;

    const frostCooldown = 6 * 60 * 60 * 1000;
    const isFrostCooldownActive = (nowMs - (deviceState.lastFrostAlertAt || 0)) < frostCooldown;

    if (minUpcomingTemp !== null && curTemp !== null && minUpcomingTemp <= (rules.frostThreshold ?? 0) && curTemp > 1 && !isFrostCooldownActive) {
      const alertObj = {
        type: 'frost',
        title: '❄️ Frost und Glätte möglich',
        body: `Temperaturen fallen in Kürze auf ${minUpcomingTemp.toFixed(1)}°C. Glättegefahr auf Straßen und Gehwegen!`,
        tag: `frost-${timeInfo.dateString}-${Math.floor(currentHour / 6)}`,
        data: { url: './', tab: 'tab-overview', type: 'frost' }
      };
      const applyFrost = () => { deviceState.lastFrostAlertAt = nowMs; };
      if (deferStateCommit) alertObj._onSent = applyFrost;
      else applyFrost();
      alerts.push(alertObj);
    }
  }

  // 5. Rain Nowcast Push (15-min resolution)
  if (rules.nowcastRainAlert && !hasSevereAlert && !timeInfo.isQuietHours) {
    let slots = buildMinutely15Slots(weather.minutely_15, nowMs, 90, weather.utc_offset_seconds);
    let threshold = 0.35;
    if (slots.length < 2) {
      slots = [
        { minuteOffset: 0, mmH: Number(current.precipitation) || 0 },
        { minuteOffset: 60, mmH: Number(hourly.precipitation?.[currentHour + 1]) || 0 }
      ];
      threshold = 0.45;
    }
    const rainAnalysis = analyzeRainNowcastSeries(slots, threshold);
    const rainCooldown = 2 * 60 * 60 * 1000;
    const isRainCooldown = (nowMs - (deviceState.lastRainNowcastAt || 0)) < rainCooldown;
    if (rainAnalysis.status === 'incoming' && rainAnalysis.startMin !== null && rainAnalysis.startMin <= 60 && !isRainCooldown) {
      const alertObj = {
        type: 'nowcast_rain',
        title: `🌧️ Regen-Nowcast für ${locName}`,
        body: `${rainAnalysis.summary} — rechtzeitig Regenschutz mitnehmen.`,
        tag: `nowcast-rain-${timeInfo.dateString}-${currentHour}`,
        data: { url: './', tab: 'tab-map', overlay: 'precip', type: 'nowcast_rain' }
      };
      const applyRain = () => { deviceState.lastRainNowcastAt = nowMs; };
      if (deferStateCommit) alertObj._onSent = applyRain;
      else applyRain();
      alerts.push(alertObj);
    }
  }

  deviceState.stormBoostRecommended = Boolean(rules.stormBoostAlert && recommendStormBoostCron(hourly, currentHour).shouldBoost);

  // 6. Personal Allergy & Pollen Alert
  const pollenProf = deviceConfig.pollenProfile || { enabled: true };
  const pollenAn = weather._pollenAnalysis || timeInfo.pollenAnalysis || null;
  const pollenThresh = Number(rules.pollenThreshold) || 2;
  if (rules.pollenAlert && pollenProf.enabled !== false && pollenAn && pollenAn.personalMaxLevel >= pollenThresh && !timeInfo.isQuietHours) {
    const pollenCooldown = 12 * 60 * 60 * 1000;
    if ((nowMs - (deviceState.lastPollenAlertAt || 0)) >= pollenCooldown) {
      const top = pollenAn.selectedItems?.[0] || pollenAn.items?.[0];
      if (top) {
        const pk = pollenAn.peakWindow ? ` (Peak ${pollenAn.peakWindow})` : '';
        const alertObj = {
          type: 'pollen',
          title: `🌿 Pollen-Hinweis für ${locName}`,
          body: `${top.name}: ${top.label} (${top.value} gr/m³)${pk}${pollenAn.cleanWindow ? ` • Ruhiger ${pollenAn.cleanWindow}` : ''}`,
          tag: `pollen-${timeInfo.dateString}`,
          data: { url: './', tab: 'tab-map', overlay: 'pollen', type: 'pollen' }
        };
        const applyPollen = () => { deviceState.lastPollenAlertAt = nowMs; };
        if (deferStateCommit) alertObj._onSent = applyPollen;
        else applyPollen();
        alerts.push(alertObj);
      }
    }
  }

  return alerts;
}
