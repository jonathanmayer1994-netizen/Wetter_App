/**
 * BEST WEATHER — Pollen-Alarm der iOS-App: plant die Meldungen der nächsten Tage im Voraus.
 *
 * `npm run build:ios` bündelt dieses Modul zusätzlich als `native/pollenAlarm.js`. Swift führt es ohne
 * WebView aus (JavaScriptCore), auch bei der Aktualisierung im Hintergrund. Dadurch gelten überall
 * dieselben Schwellen und Texte wie in der Anzeige und auf dem Push-Relay. Kein DOM, kein Netzwerk.
 */

import { ALL_POLLEN_KEYS, buildPollenOutlook, describePollenOutlook } from './pollenEngine.js';

const FIRST_HOUR = 6;
const LAST_HOUR = 22;
const HOUR_MS = 3600000;

/** Adressen für die Vorhersage. Koordinaten auf rund einen Kilometer gerundet, sonst keine Angaben. */
export function pollenAlarmUrls({ lat, lon }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const query = `latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&timezone=auto&forecast_days=5&hourly=`;
  return {
    air: `https://air-quality-api.open-meteo.com/v1/air-quality?${query}${ALL_POLLEN_KEYS.map((k) => `${k}_pollen`).join(',')}`,
    weather: `https://api.open-meteo.com/v1/forecast?${query}precipitation,weather_code`
  };
}

function localParts(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { dateKey: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** 6 Uhr Ortszeit, auch wenn bis dahin die Uhr umgestellt wird. */
function morningOf(dateKey, timeZone, offsetSeconds) {
  const guess = Date.parse(`${dateKey}T0${FIRST_HOUR}:00:00Z`) - offsetSeconds * 1000;
  return guess + (FIRST_HOUR - localParts(guess, timeZone).hour) * HOUR_MS;
}

/**
 * Höchstens eine Meldung am Tag, um 6 Uhr. Erreicht der Tag erst später die gewählte Stufe oder steigt
 * die Belastung über die schon gemeldete Stufe, kommt sie sofort. Zwischen 22 und 6 Uhr kommt nichts.
 * @param {{ config: any, air: any, weather?: any, previous?: any[], nowMs: number }} input
 *   `previous`: Meldungen der letzten Planung. Was davon fällig war, gilt als zugestellt.
 */
export function planPollenAlarm({ config, air, weather = null, previous = [], nowMs }) {
  const timeZone = air?.timezone || 'Europe/Berlin';
  const now = localParts(nowMs, timeZone);
  const delivered = (previous || []).filter((e) => e.fireAtMs <= nowMs && nowMs - e.fireAtMs < 48 * HOUR_MS);
  const threshold = Number(config.threshold) || 2;
  const days = [...new Set((air?.hourly?.time || []).map((t) => String(t).slice(0, 10)))].filter((d) => d >= now.dateKey);

  const upcoming = [];
  let checkedUntil = null;
  for (const dateKey of days) {
    const isRunning = dateKey === now.dateKey && now.hour >= FIRST_HOUR;
    if (isRunning && now.hour >= LAST_HOUR) continue;
    const outlook = buildPollenOutlook(air.hourly, {
      dateKey,
      fromHour: isRunning ? now.hour : FIRST_HOUR,
      untilHour: LAST_HOUR,
      profile: config.profile,
      elevation: Number(config.elevation) || Number(weather?.elevation) || 500,
      weatherHourly: weather?.hourly || null
    });
    if (!outlook) continue;
    checkedUntil = dateKey;
    const sentLevel = Math.max(0, ...delivered.filter((e) => e.dateKey === dateKey).map((e) => e.level));
    if (outlook.level < threshold || outlook.level <= sentLevel) continue;
    upcoming.push({
      id: `bw_pollen_${dateKey}_${outlook.level}`,
      dateKey,
      level: outlook.level,
      fireAtMs: isRunning ? nowMs : morningOf(dateKey, timeZone, Number(air.utc_offset_seconds) || 0),
      ...describePollenOutlook(outlook, config.locName || 'Dein Standort')
    });
  }
  return { entries: [...delivered, ...upcoming], upcoming, checkedUntil };
}
