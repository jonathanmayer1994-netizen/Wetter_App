/**
 * BEST WEATHER — Regeln für Wettermeldungen
 *
 * Läuft unverändert im Push-Dienst (`services/push-relay/src/worker.mjs`) und in der iOS-App, deshalb
 * ohne Zugriff auf Seite oder Netz. Fehlt ein Wert der Vorhersage, löst die Regel nichts aus.
 */

import { currentValues } from '../conditions.js';
import { buildDailyReport } from '../dailyReportEngine.js';
import { finite } from '../metrics.js';
import { currentHourIndex, describeRainCourse, describeThunderstorm, describeWhen, rainStepsFromModel } from '../nowcastEngine.js';
import { glazeLevel } from '../physics/precipAndComfort.js';
import { describePollenOutlook } from '../pollenEngine.js';
import { locationTimeMs, toLocationClockHM } from '../timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export function isHourInQuietWindow(hour, quietStart = 22, quietEnd = 6) {
  if (quietStart === quietEnd) return false;
  if (quietStart > quietEnd) {
    return hour >= quietStart || hour < quietEnd;
  }
  return hour >= quietStart && hour < quietEnd;
}

/**
 * Datum und Uhrzeit in einer Zeitzone und ob dort gerade Ruhezeit ist.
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
 * Darf der tägliche Bericht jetzt raus? Nie vor der gewählten Zeit; verpasst holt er bis mittags oder vier Stunden lang nach.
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

/** Täglicher Bericht auf Wunsch (Testknopf); null, wenn die Vorhersage für heute fehlt. */
export function buildMorningBriefingPayload(deviceConfig, weather, timeInfo) {
  const report = buildDailyReport(deviceConfig, weather, timeInfo);
  return report && { ...report, isTest: true, tag: `briefing-test-${timeInfo.dateString}-${Date.now()}` };
}

/** Stärkste Gewitterstufe der nächsten drei Stunden und ihr Beginn. */
function upcomingStorm(weather, nowMs) {
  const { hourly, minutely_15: quarter, utc_offset_seconds: offset } = weather;
  const hourEnds = (hourly?.time || []).map((t) => locationTimeMs(t, offset));
  let worst = null;
  const consider = (startMs, values) => {
    if (startMs > nowMs + 3 * HOUR) return;
    const storm = describeThunderstorm(values);
    if (storm.level >= 2 && storm.level > (worst?.level ?? 0)) worst = { ...storm, startMs: Math.max(nowMs, startMs) };
  };
  (quarter?.time || []).forEach((t, i) => {
    const end = locationTimeMs(t, offset);
    if (end <= nowMs) return;
    const amount = quarter.precipitation?.[i];
    const gusts = hourly.wind_gusts_10m?.[hourEnds.findIndex((hourEnd) => hourEnd >= end)];
    consider(end - 15 * MINUTE, { weatherCode: quarter.weather_code?.[i], gusts, rainRate: finite(amount) ? amount * 4 : null });
  });
  // Auch die Stundenwerte beschreiben die Stunde vor ihrem Zeitstempel
  hourEnds.forEach((end, i) => {
    if (end <= nowMs) return;
    consider(end - HOUR, { weatherCode: hourly.weather_code?.[i], gusts: hourly.wind_gusts_10m?.[i], rainRate: hourly.precipitation?.[i] });
  });
  return worst;
}

/**
 * Prüft alle Regeln für ein Gerät. Mit `deferStateCommit` hängt die Änderung des Zustands als `_onSent()`
 * an der Meldung, damit eine Sperrzeit erst nach erfolgreicher Zustellung beginnt.
 */
export function evaluateAlertRules(deviceConfig, weather, deviceState, timeInfo, nowMs = Date.now(), options = {}) {
  const alerts = [];
  const rules = deviceConfig.rules || {};
  const locName = deviceConfig.location?.name || 'Dein Standort';
  const hourly = weather?.hourly || {};
  const offset = weather?.utc_offset_seconds;
  const hour = currentHourIndex(weather, nowMs);
  const current = currentValues(weather, nowMs) || {};
  const clock = (ms) => toLocationClockHM(ms, offset);
  const isCoolingDown = (key, hours) => nowMs - (deviceState[key] || 0) < hours * HOUR;
  const hourEnds = (hourly.time || []).map((t) => locationTimeMs(t, offset));

  const push = (alert, commit) => {
    if (options.deferStateCommit) alert._onSent = commit;
    else commit();
    alerts.push(alert);
  };

  // 1. Täglicher Bericht, einmal je Kalendertag am Ort
  if (rules.briefingAlert && deviceState.lastBriefingDate !== timeInfo.dateString &&
    isInMorningBriefingWindow(rules.briefingTime, timeInfo.hour, timeInfo.minute)) {
    const report = buildDailyReport(deviceConfig, weather, timeInfo);
    if (report) push(report, () => { deviceState.lastBriefingDate = timeInfo.dateString; });
  }

  // 2. Gewitter: „Hagel und Gewitter“ geht vor, damit dieselbe Zelle nicht zweimal gemeldet wird
  let hasStorm = false;
  if ((rules.hailAlert || rules.severeAlert) && hourly.time) {
    const storm = upcomingStorm(weather, nowMs);
    const byHailRule = rules.hailAlert && storm?.level >= (Number(rules.hailThreshold) >= 75 ? 3 : 2);
    if (storm && (byHailRule || rules.severeAlert)) {
      hasStorm = true;
      const isNew = !isCoolingDown('lastStormAt', 1.5) || storm.level > (deviceState.lastStormLevel || 0);
      if (isNew && (!timeInfo.isQuietHours || storm.level >= 3)) {
        const when = storm.startMs - nowMs < 5 * MINUTE ? 'jetzt' : describeWhen(storm.startMs, nowMs, clock);
        push({
          type: byHailRule ? 'hail' : 'severe',
          isEmergency: storm.level >= 3,
          title: `${storm.icon} ${storm.label} laut Vorhersage`,
          body: `${[`${locName}: ${when}`, ...storm.details].join(', ')}. Geh rechtzeitig in ein festes Gebäude oder ins Auto, meide Gipfel, Grate und offenes Gelände.`,
          tag: `storm-${timeInfo.dateString}-${timeInfo.hour}`,
          requireInteraction: storm.level >= 3,
          data: { url: './', tab: 'tab-map', overlay: byHailRule ? 'precip' : 'lightning', type: byHailRule ? 'hail' : 'severe' }
        }, () => {
          deviceState.lastStormAt = nowMs;
          deviceState.lastStormLevel = storm.level;
        });
      }
    }
  }
  if (timeInfo.isQuietHours) return alerts;

  // 3. Böen
  if (rules.windAlert && !hasStorm) {
    const threshold = Number(rules.windThreshold) || 60;
    const gustsAhead = (hourly.wind_gusts_10m || []).filter((v, i) => finite(v) && hourEnds[i] > nowMs && hourEnds[i] <= nowMs + 4 * HOUR);
    const maxGust = Math.round(Math.max(finite(current.wind_gusts_10m) ? current.wind_gusts_10m : 0, ...gustsAhead));
    if (maxGust >= threshold && (!isCoolingDown('lastWindAlertAt', 3) || maxGust >= (deviceState.lastWindMax || 0) + 15)) {
      push({
        type: 'wind',
        title: `💨 Böen bis ${maxGust} km/h`,
        body: `${locName}: laut Vorhersage in den nächsten drei Stunden. Deine Schwelle liegt bei ${threshold} km/h.`,
        tag: `wind-${timeInfo.dateString}-${Math.floor(timeInfo.hour / 3)}`,
        data: { url: './', tab: 'tab-map', overlay: 'wind', type: 'wind' }
      }, () => {
        deviceState.lastWindAlertAt = nowMs;
        deviceState.lastWindMax = maxGust;
      });
    }
  }

  // 4. Glatteis und Frost. Gefrierender Regen wird zwölf Stunden vorher gemeldet, also auch am Abend für die Nacht
  if (rules.frostAlert && hour >= 0) {
    const glaze = hourEnds.map((end, i) => (
      end > nowMs && end <= nowMs + 13 * HOUR ? glazeLevel(hourly.weather_code?.[i], hourly.precipitation?.[i], hourly.snowfall?.[i]) : 0
    ));
    const glazeWorst = Math.max(0, ...glaze);
    const icy = glazeWorst ? glaze.indexOf(glazeWorst) : -1;
    const threshold = Number(rules.frostThreshold ?? 0);
    const temps = (hourly.temperature_2m || []).slice(hour, hour + 7).filter(finite);
    const min = temps.length ? Math.min(...temps) : null;
    const frosty = (hourly.temperature_2m || []).findIndex((t, i) => i >= hour && finite(t) && t <= threshold);
    if (icy >= 0 && (!isCoolingDown('lastIceAlertAt', 12) || glazeWorst > (deviceState.lastIceLevel ?? 2))) {
      const startMs = locationTimeMs(hourly.time[icy], offset) - HOUR;
      const when = startMs <= nowMs ? 'jetzt' : `ab etwa ${clock(startMs)} Uhr`;
      const isSure = glazeWorst === 2;
      push({
        type: 'frost',
        isEmergency: isSure,
        title: `🧊 ${isSure ? 'Glatteis' : 'Glätte'} möglich in ${locName}`,
        body: isSure
          ? `Gefrierender Regen laut Vorhersage ${when}. Straßen und Wege können spiegelglatt werden.`
          : `Etwas gefrierender Sprühregen laut Vorhersage ${when}. Straßen und Wege können stellenweise vereisen.`,
        tag: `ice-${timeInfo.dateString}`,
        requireInteraction: isSure,
        data: { url: './', tab: 'tab-overview', modal: 'today', type: 'frost' }
      }, () => {
        deviceState.lastIceAlertAt = nowMs;
        deviceState.lastIceLevel = glazeWorst;
      });
    } else if (icy < 0 && min !== null && min <= threshold && current.temperature_2m > threshold + 1 && !isCoolingDown('lastFrostAlertAt', 6)) {
      const startMs = locationTimeMs(hourly.time[frosty], offset);
      push({
        type: 'frost',
        title: `❄️ Frost ab etwa ${clock(startMs)} Uhr`,
        body: `${locName}: Die Temperatur fällt auf ${Math.round(min)} °C. Nasse Straßen und Wege können glatt werden.`,
        tag: `frost-${timeInfo.dateString}-${Math.floor(timeInfo.hour / 6)}`,
        data: { url: './', tab: 'tab-overview', modal: 'today', type: 'frost' }
      }, () => { deviceState.lastFrostAlertAt = nowMs; });
    }
  }

  // 5. Regen in der nächsten Stunde, wenn es gerade trocken ist
  if (rules.nowcastRainAlert && !hasStorm && !isCoolingDown('lastRainNowcastAt', 2)) {
    const course = describeRainCourse(rainStepsFromModel(weather, nowMs), nowMs, { weather, clock });
    if (course?.status === 'starts' && course.startMs - nowMs <= HOUR && course.peak >= 0.3) {
      push({
        type: 'nowcast_rain',
        title: `${course.phase === 'snow' || course.phase === 'sleet' ? '🌨️' : '🌧️'} ${course.text}`,
        body: `${locName}: laut Vorhersage bis ${String(Math.round(course.peak * 10) / 10).replace('.', ',')} mm pro Stunde.`,
        tag: `nowcast-rain-${timeInfo.dateString}-${timeInfo.hour}`,
        data: { url: './', tab: 'tab-map', overlay: 'precip', type: 'nowcast_rain' }
      }, () => { deviceState.lastRainNowcastAt = nowMs; });
    }
  }

  // 6. Pollen: einmal am Tag vor der Belastung, ein weiteres Mal nur bei höherer Stufe
  const outlook = deviceConfig.pollenOutlook;
  if (rules.pollenAlert && outlook && outlook.level >= (Number(rules.pollenThreshold) || 2)) {
    const sentLevel = deviceState.lastPollenDate === timeInfo.dateString ? Number(deviceState.lastPollenLevel) || 0 : 0;
    if (outlook.level > sentLevel) {
      push({
        type: 'pollen',
        ...describePollenOutlook(outlook, locName),
        tag: `pollen-${timeInfo.dateString}`,
        data: { url: './', tab: 'tab-mountain', sectionId: 'air-quality-card', type: 'pollen' }
      }, () => {
        deviceState.lastPollenDate = timeInfo.dateString;
        deviceState.lastPollenLevel = outlook.level;
      });
    }
  }

  return alerts;
}
