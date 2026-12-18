#!/usr/bin/env node
/**
 * BEST WEATHER — Enterprise Multi-Device GitLab CI Push Notification Dispatcher
 * Privacy-First Option 1 Architecture:
 * - Each device is identified EXCLUSIVELY by its locally generated anonymous RFC 4122 UUID v4
 *   in its own conflict-free GitLab CI variable: WEATHER_PUSH_DEV_<UUID_HEX>
 * - ZERO device metadata (no User-Agent, no model, no OS, no hardware fingerprinting)
 * - 100% independent rules, quiet hours, timezone, location, APNs subscription & anti-spam cooldowns per UUID
 * - Deduplicated Open-Meteo weather fetches per unique coordinate
 * - Fault-isolated delivery with automatic 410 Gone subscription expiry handling
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildDailyReport, WMO_DESCRIPTIONS } from '../core/dailyReportEngine.js';
import { computeHailRiskScore, analyzeRainNowcastSeries, buildMinutely15Slots, recommendStormBoostCron } from '../core/nowcastEngine.js';
import { analyzePollenSeries, normalizePollenProfile } from '../core/pollenEngine.js';

// VAPID Keys (Private Key darf niemals im Klartext im Code liegen — aus CI/Environment beziehen)
const DEFAULT_VAPID_PUBLIC_KEY = 'BFXeGAET8G6YxsiL0HvXELcaDIoZyeIgPYokZuqpueq3NFJs8xG7KsyvViif44MAxMkBI_OQ93OXewHGRhMSOmI';
const DEFAULT_VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:push@best-weather.app';
const STATE_FILE_PATH = path.resolve('.dispatcher-state.json');

export const DEVICE_VAR_PREFIX = 'WEATHER_PUSH_DEV_';
const STALE_DEVICE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 Tage

/**
 * Kurze, anonyme Darstellung einer UUID für Logs (z. B. "9a7c4e12")
 */
function shortDeviceId(deviceId) {
  return String(deviceId || 'unknown').slice(0, 8);
}

/**
 * Erstellt einen frischen Cooldown-State für ein einzelnes Gerät
 */
function createEmptyDeviceState(nowMs = Date.now()) {
  return {
    lastSeenAt: nowMs,
    lastBriefingDate: null,
    lastWindAlertAt: 0,
    lastWindMax: 0,
    lastFrostAlertAt: 0,
    lastSevereAlertAt: 0,
    lastHailAlertAt: 0,
    lastHailScore: 0,
    lastRainNowcastAt: 0,
    expired: false,
    expiredAt: null,
    lastConfigUpdatedAt: null
  };
}

/**
 * Lädt die persistierte Multi-Device Dispatcher-State-Datei (Anti-Spam & Cooldowns pro UUID)
 */
export function loadState(stateFilePath = STATE_FILE_PATH, env = process.env) {
  let raw = null;

  if (env.WEATHER_PUSH_STATE) {
    try {
      raw = JSON.parse(env.WEATHER_PUSH_STATE);
    } catch {
      // Ignore env parse failure and fallback to file
    }
  }

  if (!raw && fs.existsSync(stateFilePath)) {
    try {
      const data = fs.readFileSync(stateFilePath, 'utf8');
      raw = JSON.parse(data);
    } catch (err) {
      console.warn('⚠️ State-Datei beschädigt oder unlesbar, erstelle neuen State:', err.message);
    }
  }

  if (!raw || typeof raw !== 'object') {
    return {
      version: '2.31.0',
      lastRunAt: null,
      devices: {}
    };
  }

  // Migration von Legacy-Single-Device-State (v2.30.0) in v2.31.0 Multi-Device-Format
  if (!raw.devices || typeof raw.devices !== 'object') {
    const migrated = {
      version: '2.31.0',
      lastRunAt: raw.lastRunAt || null,
      devices: {}
    };
    if (raw.lastBriefingDate || raw.lastWindAlertAt || raw.lastFrostAlertAt || raw.lastSevereAlertAt) {
      migrated.devices.legacy = {
        ...createEmptyDeviceState(),
        lastBriefingDate: raw.lastBriefingDate || null,
        lastWindAlertAt: raw.lastWindAlertAt || 0,
        lastWindMax: raw.lastWindMax || 0,
        lastFrostAlertAt: raw.lastFrostAlertAt || 0,
        lastSevereAlertAt: raw.lastSevereAlertAt || 0
      };
    }
    return migrated;
  }

  return {
    version: '2.31.0',
    lastRunAt: raw.lastRunAt || null,
    devices: raw.devices
  };
}

/**
 * Holt oder initialisiert den isolierten State für eine bestimmte Geräte-UUID
 */
export function getOrInitDeviceState(globalState, deviceId, configUpdatedAt = null, nowMs = Date.now()) {
  if (!globalState.devices || typeof globalState.devices !== 'object') {
    globalState.devices = {};
  }
  if (!globalState.devices[deviceId]) {
    globalState.devices[deviceId] = createEmptyDeviceState(nowMs);
  }
  const devState = globalState.devices[deviceId];
  devState.lastSeenAt = nowMs;

  // Wenn sich das Gerät nach einem 410 Gone mit einer neuen Subscription/Konfiguration neu synchronisiert hat
  if (devState.expired && configUpdatedAt && configUpdatedAt !== devState.lastConfigUpdatedAt) {
    devState.expired = false;
    devState.expiredAt = null;
  }
  if (configUpdatedAt) {
    devState.lastConfigUpdatedAt = configUpdatedAt;
  }
  return devState;
}

/**
 * Entfernt verwaiste Geräte-States, die seit >30 Tagen nicht mehr vorhanden sind
 */
export function pruneStaleDeviceStates(globalState, activeDeviceIds, nowMs = Date.now()) {
  if (!globalState.devices) return;
  const activeSet = new Set(activeDeviceIds);
  for (const [id, st] of Object.entries(globalState.devices)) {
    if (!activeSet.has(id) && nowMs - (st.lastSeenAt || 0) > STALE_DEVICE_TTL_MS) {
      delete globalState.devices[id];
    }
  }
}

/**
 * Speichert den Multi-Device Dispatcher-State lokal (.dispatcher-state.json Cache)
 */
export function saveState(state, stateFilePath = STATE_FILE_PATH) {
  try {
    state.version = '2.33.0';
    state.lastRunAt = new Date().toISOString();
    fs.writeFileSync(stateFilePath, JSON.stringify(state, null, 2), 'utf8');
    console.log(`💾 Multi-Device Dispatcher-State lokal gecacht (${Object.keys(state.devices || {}).length} Gerät(e)).`);
  } catch (err) {
    console.warn('⚠️ Konnte State nicht auf Dateisystem schreiben:', err.message);
  }
}

/**
 * Persistiert den Multi-Device Cooldown-State atomar in die GitLab CI-Variable WEATHER_PUSH_STATE,
 * sodass Cooldowns & Morgen-Briefings über alle GitLab Shared Runners 100% erhalten bleiben.
 */
export async function persistStateToGitLab(state, env = process.env, fetchImpl = fetch) {
  const apiBase = (env.CI_API_V4_URL || '').trim().replace(/\/+$/, '');
  const projectId = (env.CI_PROJECT_ID || '').trim();
  const token = (env.PUSH_STATE_API_TOKEN || '').trim();

  if (!apiBase || !projectId || !token) {
    return { persisted: false, reason: 'no-api-token' };
  }

  const compactJson = JSON.stringify({
    version: '2.33.0',
    lastRunAt: state.lastRunAt || new Date().toISOString(),
    devices: state.devices || {}
  });

  const encodedProject = encodeURIComponent(projectId);
  const varKey = 'WEATHER_PUSH_STATE';
  const putUrl = `${apiBase}/projects/${encodedProject}/variables/${varKey}`;

  try {
    let res = await fetchImpl(putUrl, {
      method: 'PUT',
      headers: {
        'PRIVATE-TOKEN': token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ value: compactJson })
    });

    if (res.status === 404) {
      const postUrl = `${apiBase}/projects/${encodedProject}/variables`;
      res = await fetchImpl(postUrl, {
        method: 'POST',
        headers: {
          'PRIVATE-TOKEN': token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          key: varKey,
          value: compactJson,
          protected: false,
          masked: false
        })
      });
    }

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.warn(`⚠️ GitLab State-Sync (${res.status}): ${txt || res.statusText}`);
      return { persisted: false, status: res.status };
    }

    console.log('☁️ Multi-Device State atomar in GitLab CI-Variable $WEATHER_PUSH_STATE gesichert.');
    return { persisted: true };
  } catch (err) {
    console.warn('⚠️ GitLab State-Sync fehlgeschlagen (Cache-Fallback aktiv):', err.message);
    return { persisted: false, error: err.message };
  }
}

/**
 * Normalisiert ein geparstes Geräte-Profil (streng ohne Geräteinformationen)
 */
function normalizeDeviceConfig(parsed, fallbackId, sourceKey) {
  if (!parsed || typeof parsed !== 'object') return null;

  const deviceId = (typeof parsed.deviceId === 'string' && parsed.deviceId.trim())
    ? parsed.deviceId.trim().toLowerCase()
    : fallbackId;

  const rules = parsed.rules && typeof parsed.rules === 'object' ? parsed.rules : {};
  const loc = parsed.location && typeof parsed.location === 'object' ? parsed.location : {};

  return {
    schemaVersion: parsed.schemaVersion || 2,
    deviceId,
    sourceKey,
    enabled: parsed.enabled !== false,
    subscription: parsed.subscription && parsed.subscription.endpoint ? parsed.subscription : null,
    rules: {
      windAlert: Boolean(rules.windAlert ?? true),
      windThreshold: Number(rules.windThreshold) || 60,
      frostAlert: Boolean(rules.frostAlert ?? true),
      frostThreshold: rules.frostThreshold !== undefined ? Number(rules.frostThreshold) : 0,
      briefingAlert: Boolean(rules.briefingAlert ?? true),
      briefingTime: rules.briefingTime || '07:00',
      severeAlert: Boolean(rules.severeAlert ?? true),
      nowcastRainAlert: Boolean(rules.nowcastRainAlert ?? true),
      hailAlert: Boolean(rules.hailAlert ?? true),
      hailThreshold: Math.max(50, Number(rules.hailThreshold) || 50),
      stormBoostAlert: Boolean(rules.stormBoostAlert ?? false),
      pollenAlert: Boolean(rules.pollenAlert ?? false),
      pollenThreshold: Math.max(1, Math.min(4, Number(rules.pollenThreshold) || 2)),
      locationMode: rules.locationMode === 'fixed' ? 'fixed' : 'gps',
      quietHoursStart: rules.quietHoursStart !== undefined ? Number(rules.quietHoursStart) : 22,
      quietHoursEnd: rules.quietHoursEnd !== undefined ? Number(rules.quietHoursEnd) : 6,
      bypassQuietHoursOnSevere: rules.bypassQuietHoursOnSevere !== false
    },
    location: {
      name: loc.name || 'Kempten (Allgäu)',
      lat: Number.isFinite(Number(loc.lat)) ? Number(loc.lat) : 47.7267,
      lon: Number.isFinite(Number(loc.lon)) ? Number(loc.lon) : 10.3168,
      elevation: Number.isFinite(Number(loc.elevation)) ? Number(loc.elevation) : 674,
      timezone: loc.timezone || 'Europe/Berlin',
      source: loc.source || 'app',
      updatedAt: loc.updatedAt || null
    },
    pollenProfile: normalizePollenProfile(parsed.pollenProfile),
    vapidPublicKey: parsed.vapidPublicKey || DEFAULT_VAPID_PUBLIC_KEY,
    updatedAt: parsed.updatedAt || null
  };
}

export const DEVICE_LOC_PREFIX = 'WEATHER_PUSH_LOC_';

/**
 * Normalisiert Timestamp-Werte (Epoch ms oder ISO-String) in ms
 */
function parseTimeMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 1e11) return num;
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/**
 * Löst Ortsnamen via Reverse-Geocoding auf (nur wenn Shortcut nur Lat/Lon sendet)
 */
async function reverseGeocodePlace(lat, lon) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${Number(lat).toFixed(3)}&longitude=${Number(lon).toFixed(3)}&localityLanguage=de`,
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (!res.ok) return null;
    const data = await res.json();
    const place = data && (data.locality || data.city || data.principalSubdivision);
    return place ? `Mein Standort (${place})` : null;
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

/**
 * Lädt alle individuellen Geräte-Konfigurationen aus allen WEATHER_PUSH_DEV_* CI-Variablen.
 * Berücksichtigt begleitende WEATHER_PUSH_LOC_<HEX> Standort-Overrides (z. B. iPhone Kurzbefehle).
 * Rückwärtskompatibel mit Legacy $WEATHER_PUSH_CONFIG und lokaler Testdatei config/push-config.json.
 */
export function loadDeviceConfigs(env = process.env, options = {}) {
  const devicesById = new Map();
  const seenEndpoints = new Set();

  // Optional: begleitende WEATHER_PUSH_LOC_<UUID_HEX> Standort-Overrides einsammeln
  const locOverridesByHex = new Map();
  for (const key of Object.keys(env)) {
    if (!key.startsWith(DEVICE_LOC_PREFIX) || !env[key]) continue;
    try {
      const parsedLoc = JSON.parse(env[key]);
      const lat = Number(parsedLoc?.lat);
      const lon = Number(parsedLoc?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const hex = key.slice(DEVICE_LOC_PREFIX.length).replace(/[^0-9a-f]/gi, '').toUpperCase();
      if (hex) {
        locOverridesByHex.set(hex, {
          lat,
          lon,
          name: typeof parsedLoc.name === 'string' && parsedLoc.name.trim() ? parsedLoc.name.trim() : null,
          elevation: Number.isFinite(Number(parsedLoc.elevation)) ? Number(parsedLoc.elevation) : null,
          timezone: typeof parsedLoc.timezone === 'string' && parsedLoc.timezone.trim() ? parsedLoc.timezone.trim() : null,
          updatedAt: parsedLoc.updatedAt || null
        });
      }
    } catch (err) {
      console.warn(`⚠️ Ungültiges JSON in Standort-Variable $${key} übersprungen:`, err.message);
    }
  }

  // 1. Primär (Option 1): Alle individuellen WEATHER_PUSH_DEV_<UUID_HEX> Projektvariablen
  const devKeys = Object.keys(env)
    .filter(k => k.startsWith(DEVICE_VAR_PREFIX) && env[k])
    .sort();

  const endpointToDeviceId = new Map();

  for (const key of devKeys) {
    try {
      const parsed = JSON.parse(env[key]);
      const suffixId = key.slice(DEVICE_VAR_PREFIX.length).toLowerCase() || 'unknown';
      const normalized = normalizeDeviceConfig(parsed, suffixId, key);
      if (!normalized) continue;

      const ep = normalized.subscription?.endpoint;
      if (ep && endpointToDeviceId.has(ep)) {
        const prevId = endpointToDeviceId.get(ep);
        const prev = devicesById.get(prevId);
        // Gleiche Subscription auf mehreren UUID-Variablen (z. B. durch Re-Sync): Behalte ausschließlich die neuere
        if (prev && normalized.updatedAt && (!prev.updatedAt || normalized.updatedAt > prev.updatedAt)) {
          devicesById.delete(prevId);
          devicesById.set(normalized.deviceId, normalized);
          endpointToDeviceId.set(ep, normalized.deviceId);
        }
        continue;
      }

      const existing = devicesById.get(normalized.deviceId);
      if (!existing || (normalized.updatedAt && (!existing.updatedAt || normalized.updatedAt > existing.updatedAt))) {
        devicesById.set(normalized.deviceId, normalized);
        if (ep) endpointToDeviceId.set(ep, normalized.deviceId);
      }
      if (ep) {
        seenEndpoints.add(ep);
      }
    } catch (err) {
      console.warn(`⚠️ Ungültiges JSON in Variable $${key} übersprungen:`, err.message);
    }
  }

  // 2. Rückwärtskompatibilität: Legacy $WEATHER_PUSH_CONFIG (nur falls noch nicht über UUID-Variable vorhanden)
  if (env.WEATHER_PUSH_CONFIG) {
    try {
      const parsed = JSON.parse(env.WEATHER_PUSH_CONFIG);
      const normalized = normalizeDeviceConfig(parsed, 'legacy', 'WEATHER_PUSH_CONFIG');
      if (normalized) {
        const ep = normalized.subscription?.endpoint;
        if (!devicesById.has(normalized.deviceId) && (!ep || (!seenEndpoints.has(ep) && !endpointToDeviceId.has(ep)))) {
          devicesById.set(normalized.deviceId, normalized);
          if (ep) {
            seenEndpoints.add(ep);
            endpointToDeviceId.set(ep, normalized.deviceId);
          }
        }
      }
    } catch (err) {
      console.warn('⚠️ Ungültiges JSON in Legacy $WEATHER_PUSH_CONFIG:', err.message);
    }
  }

  // 3. Lokaler Fallback für Trockentests (wenn keine CI-Variablen gesetzt sind)
  if (devicesById.size === 0 && !options.disableLocalFallback) {
    const localConfigPath = options.localConfigPath || path.resolve('config/push-config.json');
    if (fs.existsSync(localConfigPath)) {
      try {
        const content = fs.readFileSync(localConfigPath, 'utf8');
        const parsed = JSON.parse(content);
        const normalized = normalizeDeviceConfig(parsed, 'local-fallback', localConfigPath);
        if (normalized) {
          devicesById.set(normalized.deviceId, normalized);
        }
      } catch (err) {
        console.warn(`⚠️ Fehler beim Lesen von ${localConfigPath}:`, err.message);
      }
    }
  }

  const result = Array.from(devicesById.values());
  for (const dev of result) {
    const devHex = String(dev.deviceId || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
    const locOverride = locOverridesByHex.get(devHex);
    if (locOverride && dev.rules?.locationMode !== 'fixed') {
      dev._shortcutLocOverride = locOverride;
    }
  }
  return result;
}

/**
 * Prüft ob eine gegebene Stunde in das Ruhezeitfenster [quietStart, quietEnd) fällt
 */
function isHourInQuietWindow(hour, quietStart = 22, quietEnd = 6) {
  if (quietStart === quietEnd) return false;
  if (quietStart > quietEnd) {
    // Über Nacht (z. B. 22:00 bis 06:00)
    return hour >= quietStart || hour < quietEnd;
  }
  return hour >= quietStart && hour < quietEnd;
}

/**
 * Ermittelt die exakte lokale Uhrzeit und Ruhezeit-Informationen für die Zeitzone des Geräts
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
    const getPart = (type) => parts.find(p => p.type === type)?.value;

    const year = getPart('year');
    const month = getPart('month');
    const day = getPart('day');
    let hour = parseInt(getPart('hour'), 10);
    if (hour === 24) hour = 0;
    const minute = parseInt(getPart('minute'), 10);
    const dateString = `${year}-${month}-${day}`;
    const formattedTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

    const isQuietHours = isHourInQuietWindow(hour, quietStart, quietEnd);

    return {
      tz,
      hour,
      minute,
      dateString,
      formattedTime,
      isQuietHours
    };
  } catch (err) {
    console.warn(`Fehler bei Zeitzonenberechnung (${tz}):`, err.message);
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
 * Resilienter HTTP-Client mit Exponential Backoff & Timeout
 */
async function fetchWithRetry(url, options = {}, maxRetries = 3) {
  let attempt = 0;
  let delay = 1000;

  while (attempt < maxRetries) {
    attempt++;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'User-Agent': 'BestWeather-GitLabDispatcher/2.31.0',
          ...(options.headers || {})
        }
      });
      clearTimeout(timeout);

      if (res.ok) {
        return await res.json();
      }

      if (res.status >= 500 || res.status === 429) {
        console.warn(`[HTTP Retry ${attempt}/${maxRetries}] Server antwortete mit Status ${res.status}. Warte ${delay}ms...`);
      } else {
        const httpErr = new Error(`Open-Meteo API Fehler: HTTP ${res.status} ${res.statusText}`);
        httpErr.noRetry = true;
        throw httpErr;
      }
    } catch (err) {
      clearTimeout(timeout);
      if (err.noRetry || attempt >= maxRetries) {
        throw err.noRetry ? err : new Error(`Netzwerkfehler nach ${maxRetries} Versuchen: ${err.message}`);
      }
      console.warn(`[HTTP Retry ${attempt}/${maxRetries}] ${err.message}. Warte ${delay}ms...`);
    }

    await new Promise(r => setTimeout(r, delay));
    delay = delay * 2 + Math.floor(Math.random() * 300);
  }
}

/**
 * Fragt Open-Meteo Wetterdaten für Koordinaten ab
 */
async function fetchWeatherData(lat, lon, preferredTz) {
  const tzParam = encodeURIComponent(preferredTz || 'auto');
  const hourlyParams = 'temperature_2m,precipitation_probability,precipitation,rain,showers,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,cloud_cover,freezing_level_height,sunshine_duration,uv_index,cape';
  const dailyParams = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max,sunrise,sunset,sunshine_duration,uv_index_max,snowfall_sum';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,showers,snowfall,weather_code,wind_speed_10m,wind_gusts_10m&hourly=${hourlyParams}&minutely_15=precipitation,rain,weather_code&forecast_minutely_15=8&daily=${dailyParams}&timezone=${tzParam}&forecast_days=2`;

  return await fetchWithRetry(url);
}

/**
 * Prüft einheitlich, ob die aktuelle Ortszeit im Zustellfenster des Morgenberichts liegt.
 * Verhindert vorzeitigen 05:00-Uhr-Versand im Schlafmodus und bietet großzügiges Catch-Up-Fenster bis mittags.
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
 * Bewertet Wetterkriterien individuell für EIN Gerät mit seinem isolierten State & Cooldowns
 */
export function evaluateAlertRules(deviceConfig, weather, deviceState, timeInfo, nowMs = Date.now(), options = {}) {
  const alerts = [];
  const deferStateCommit = Boolean(options.deferStateCommit);
  const rules = deviceConfig.rules || {};
  const locName = deviceConfig.location?.name || 'Dein Standort';

  const current = weather.current || {};
  const hourly = weather.hourly || {};
  const daily = weather.daily || {};
  const currentHour = (() => {
    const hPrefix = `${timeInfo.dateString}T${String(timeInfo.hour).padStart(2, '0')}`;
    if (Array.isArray(hourly.time)) {
      const matched = hourly.time.findIndex(t => String(t).startsWith(hPrefix));
      if (matched >= 0) return matched;
    }
    return timeInfo.hour;
  })();

  // 1. REGEL: Täglicher Bericht (Morgen-Briefing)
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

  // 2. REGEL: Multi-Parameter Hagel- & Blitz-Score (bevorzugt vor generischem Unwetter-Alert -> keine Doppel-Pushs)
  let hasHailAlert = false;
  if (rules.hailAlert) {
    const m15Slots = buildMinutely15Slots(weather.minutely_15, nowMs, 120, weather.utc_offset_seconds);
    const m15MaxRain = m15Slots.length ? Math.max(0, ...m15Slots.map(s => s.mmH)) : 0;
    const m15Codes = m15Slots.map(s => s.weatherCode || 0);
    const firstConvSlot = m15Slots.find(s => s.weatherCode >= 95 || s.mmH >= 8);
    const etaStr = firstConvSlot
      ? (firstConvSlot.minuteOffset <= 5 ? ' (ab sofort)' : ` (in ca. ${firstConvSlot.minuteOffset} Min.)`)
      : '';

    const nextCapes = (hourly.cape || []).slice(currentHour, currentHour + 3);
    const maxCape = Math.max(0, ...nextCapes.map(v => Number(v) || 0));
    const rawFreeze = Number(hourly.freezing_level_height?.[currentHour]);
    const curFreeze = Number.isFinite(rawFreeze) ? rawFreeze : 2800;
    const nextGust = Math.max(Number(current.wind_gusts_10m) || 0, ...((hourly.wind_gusts_10m || []).slice(currentHour, currentHour + 2).map(v => Number(v) || 0)));
    const nextRain = Math.max(Number(current.precipitation) || 0, m15MaxRain, ...((hourly.precipitation || []).slice(currentHour, currentHour + 2).map(v => Number(v) || 0)));
    const nextCodes = [current.weather_code, ...m15Codes, ...(hourly.weather_code || []).slice(currentHour, currentHour + 2)];
    const worstCode = nextCodes.some(c => c === 99) ? 99 : nextCodes.some(c => c === 96) ? 96 : nextCodes.some(c => c === 95) ? 95 : (current.weather_code || 0);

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

  // 2b. REGEL: Akute Unwetter- / Extremwetterwarnung (Fallback falls kein spezifischer Hagel-Score ausgelöst wurde)
  let hasSevereAlert = hasHailAlert;
  if (rules.severeAlert && !hasHailAlert) {
    const curCode = current.weather_code;
    const nextCodes = (hourly.weather_code || []).slice(currentHour, currentHour + 3);
    const isSevere = [95, 96, 99].includes(curCode) || nextCodes.some(c => [95, 96, 99].includes(c));

    const severeCooldown = 60 * 60 * 1000; // 60 Min.
    const isCooldownActive = (nowMs - (deviceState.lastSevereAlertAt || 0)) < severeCooldown;

    if (isSevere && !isCooldownActive) {
      const alertObj = {
        type: 'severe',
        isEmergency: true,
        title: `⚡ Akute Unwetterwarnung für ${locName}`,
        body: `Gewitter mit potentiellem Hagel oder Starkregen im Anzug! Bitte Schutz suchen.`,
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

  // 3. REGEL: Sturm- & Böenwarnung (individueller Schwellenwert je Gerät, nachts stumm)
  if (rules.windAlert && !hasSevereAlert && !timeInfo.isQuietHours) {
    const threshold = rules.windThreshold || 60;
    const nextGusts = (hourly.wind_gusts_10m || []).slice(currentHour, currentHour + 4).map(Number).filter(Number.isFinite);
    const curGust = Number.isFinite(Number(current.wind_gusts_10m)) ? Number(current.wind_gusts_10m) : 0;
    const maxGust = Math.round(Math.max(curGust, ...nextGusts));

    const windCooldown = 3 * 60 * 60 * 1000; // 3 Stunden
    const isWindCooldownActive = (nowMs - (deviceState.lastWindAlertAt || 0)) < windCooldown;
    const isSignificantIncrease = maxGust >= ((deviceState.lastWindMax || 0) + 15);

    if (maxGust >= threshold && (!isWindCooldownActive || isSignificantIncrease)) {
      const alertObj = {
        type: 'wind',
        title: `💨 Sturm- & Böenwarnung (${maxGust} km/h)`,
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

  // 4. REGEL: Frost- & Glättewarnung (nachts stumm)
  if (rules.frostAlert && !hasSevereAlert && !timeInfo.isQuietHours) {
    const curTemp = (typeof current.temperature_2m === 'number' && Number.isFinite(current.temperature_2m)) ? current.temperature_2m : null;
    const nextTemps = (hourly.temperature_2m || [])
      .slice(currentHour, currentHour + 6)
      .filter(v => typeof v === 'number' && Number.isFinite(v));
    const candidates = curTemp !== null ? [curTemp, ...nextTemps] : nextTemps;
    const minUpcomingTemp = candidates.length > 0 ? Math.min(...candidates) : null;

    const frostCooldown = 6 * 60 * 60 * 1000; // 6 Stunden
    const isFrostCooldownActive = (nowMs - (deviceState.lastFrostAlertAt || 0)) < frostCooldown;

    if (minUpcomingTemp !== null && curTemp !== null && minUpcomingTemp <= (rules.frostThreshold ?? 0) && curTemp > 1 && !isFrostCooldownActive) {
      const alertObj = {
        type: 'frost',
        title: `❄️ Frost- & Glättewarnung`,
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

  // 5. REGEL: Regen-Nowcast-Push (15-Min.-Auflösung relativ zur Echtzeit nowMs)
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

  // Gewitter-Boost Status vormerken
  deviceState.stormBoostRecommended = Boolean(rules.stormBoostAlert && recommendStormBoostCron(hourly, currentHour).shouldBoost);

  // 6. REGEL: Persönlicher Allergie- & Pollen-Push (nur wenn zentrales Pollen-Profil aktiv)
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

/**
 * Sendet Push-Benachrichtigung via VAPID Web Push an die individuelle Geräte-Subscription
 */
async function dispatchPushNotification(subscription, payload, vapidKeys) {
  let webpush;
  try {
    webpush = (await import('web-push')).default;
  } catch {
    // web-push nicht installiert (z.B. im Offline-Dry-Run)
  }

  if (!webpush) {
    if (process.env.ALLOW_MOCK_PUSH === '1') {
      console.log(`[DRY-RUN / MOCK PUSH] Sende an Endpoint: ${subscription.endpoint?.slice(0, 45)}...`);
      return { ok: true, mocked: true };
    }
    throw new Error('web-push Paket fehlt — setze ALLOW_MOCK_PUSH=1 für lokalen Dry-Run.');
  }

  if (!vapidKeys?.privateKey) {
    throw new Error('VAPID_PRIVATE_KEY fehlt in Environment/CI-Variablen — echter Push-Versand abgebrochen.');
  }

  webpush.setVapidDetails(
    VAPID_SUBJECT,
    vapidKeys.publicKey,
    vapidKeys.privateKey
  );

  const isBriefing = payload.type === 'briefing' || payload.tag?.includes('briefing');
  const collapseKey = (isBriefing ? (payload.tag || 'bw-briefing') : (payload.tag ? String(payload.tag) : 'bw-alert')).slice(0, 32);

  // Einheitliche RFC 8030 Web-Push-Header (100% kompatibel mit Apple web.push.apple.com & FCM)
  const pushOptions = {
    TTL: 86400,
    urgency: 'high',
    topic: collapseKey,
    headers: {
      Topic: collapseKey
    }
  };

  const res = await webpush.sendNotification(subscription, JSON.stringify(payload), pushOptions);
  return { ok: true, statusCode: res.statusCode };
}

/**
 * Verarbeitet alle registrierten anonymen UUID-Geräte komplett isoliert voneinander
 * mit Koordinaten-Deduplizierung für Open-Meteo.
 */
export async function processAllDevices(devices, globalState, deps = {}) {
  const weatherFetcher = deps.fetchWeatherData || fetchWeatherData;
  const pushSender = deps.dispatchPushNotification || dispatchPushNotification;
  const geocodePlace = deps.reverseGeocodePlace || reverseGeocodePlace;
  const now = deps.now instanceof Date ? deps.now : new Date();
  const nowMs = now.getTime();

  const weatherCache = new Map();
  const pollenCache = new Map();
  const sentEndpointTags = new Set();
  const orderedDevices = [...devices].sort((a, b) => parseTimeMs(b.updatedAt) - parseTimeMs(a.updatedAt));
  const summary = {
    totalDevices: orderedDevices.length,
    evaluatedDevices: 0,
    alertsTriggered: 0,
    pushesSent: 0,
    pushesFailed: 0,
    skippedDisabled: 0,
    skippedQuietHours: 0,
    skippedExpired: 0,
    weatherFetches: 0
  };

  for (const device of orderedDevices) {
    const idTag = shortDeviceId(device.deviceId);
    const devState = getOrInitDeviceState(globalState, device.deviceId, device.updatedAt, nowMs);

    if (!device.enabled) {
      summary.skippedDisabled++;
      console.log(`⏸️ [UUID ${idTag}…] Deaktiviert — übersprungen.`);
      continue;
    }

    if (devState.expired) {
      summary.skippedExpired++;
      console.log(`⚠️ [UUID ${idTag}…] Subscription abgelaufen (410 Gone) — wartet auf Re-Sync.`);
      continue;
    }

    // Prüfe optionalen Kurzbefehl-Standort-Override (WEATHER_PUSH_LOC_<HEX>) für Modus 'gps' (ohne Input-Mutation)
    let evalLocation = { ...device.location };
    if (device._shortcutLocOverride && device.rules?.locationMode !== 'fixed') {
      const ov = device._shortcutLocOverride;
      const ovMs = parseTimeMs(ov.updatedAt);
      const devSyncMs = Math.max(parseTimeMs(evalLocation.updatedAt), parseTimeMs(device.updatedAt));
      const ovHash = `${ov.lat.toFixed(3)},${ov.lon.toFixed(3)}`;
      const isNewerExplicit = ovMs > 0 && ovMs > devSyncMs;
      const isNewWithoutTs = ovMs === 0 && ovHash !== devState.lastShortcutHash;

      if (isNewerExplicit || isNewWithoutTs) {
        evalLocation = {
          name: ov.name || null,
          lat: ov.lat,
          lon: ov.lon,
          elevation: ov.elevation,
          timezone: ov.timezone || evalLocation.timezone || 'Europe/Berlin',
          source: 'shortcut',
          updatedAt: ovMs || nowMs
        };
        devState.lastShortcutHash = ovHash;
        devState.lastShortcutAt = nowMs;
      }
    }

    const lat = evalLocation.lat;
    const lon = evalLocation.lon;
    let locName = evalLocation.name;
    const preferredTz = evalLocation.timezone || 'Europe/Berlin';
    const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)},${preferredTz}`;

    let weatherData;
    try {
      if (weatherCache.has(cacheKey)) {
        weatherData = weatherCache.get(cacheKey);
      } else {
        console.log(`📍 [Open-Meteo] Lade Wetter für ${locName || `${lat.toFixed(2)}, ${lon.toFixed(2)}`} (${lat.toFixed(2)}, ${lon.toFixed(2)}, ${preferredTz})`);
        weatherData = await weatherFetcher(lat, lon, preferredTz);
        weatherCache.set(cacheKey, weatherData);
        summary.weatherFetches++;
      }
    } catch (err) {
      console.error(`❌ [UUID ${idTag}…] Wetterabruf für ${locName || lat} fehlgeschlagen:`, err.message);
      summary.pushesFailed++;
      continue;
    }

    // Automatische Vervollständigung von Höhe & Ortsname bei Minimal-Overrides (z. B. iPhone Kurzbefehl)
    if (evalLocation.elevation == null && Number.isFinite(Number(weatherData?.elevation))) {
      evalLocation.elevation = Math.round(Number(weatherData.elevation));
    }
    if (!locName) {
      locName = (await geocodePlace(lat, lon)) || 'Mein aktueller Standort';
      evalLocation.name = locName;
    }
    const evalDevice = { ...device, location: evalLocation };

    const stationTz = weatherData.timezone || preferredTz;
    const quietStart = device.rules?.quietHoursStart ?? 22;
    const quietEnd = device.rules?.quietHoursEnd ?? 6;
    const timeInfo = getLocalTimeInfo(stationTz, quietStart, quietEnd, now);

    if (timeInfo.isQuietHours) {
      const curCode = weatherData.current?.weather_code;
      const isExtremeEmergency = curCode === 99 || (weatherData.current?.wind_gusts_10m || 0) >= 105;
      const allowEmergencyBypass = Boolean(device.rules?.bypassQuietHoursOnSevere);

      // Erlaube Vorbereitung des Täglichen Berichts ab 05:00 Uhr morgens für den APNs Store-and-Forward Puffer NUR wenn heute noch nicht gesendet
      const alreadySentToday = devState.lastBriefingDate === timeInfo.dateString;
      const isMorningWindow = isInMorningBriefingWindow(device.rules?.briefingTime, timeInfo.hour, timeInfo.minute);
      const isMorningBriefingDeposit = Boolean(device.rules?.briefingAlert && isMorningWindow && !alreadySentToday);

      if (!(isExtremeEmergency && allowEmergencyBypass) && !isMorningBriefingDeposit) {
        summary.skippedQuietHours++;
        console.log(`🌙 [UUID ${idTag}…] Ruhezeit aktiv (${timeInfo.formattedTime} Uhr ${timeInfo.tz}) — übersprungen.`);
        continue;
      }
      if (isExtremeEmergency && allowEmergencyBypass) {
        console.log(`🚨 [UUID ${idTag}…] EXTREM-UNWETTER! Ruhezeit für Gefahrenalarm umgangen.`);
      } else if (isMorningBriefingDeposit) {
        console.log(`🌅 [UUID ${idTag}…] Einmalige Zustellung Tagesbericht im APNs Puffer (${timeInfo.formattedTime} Uhr).`);
      }
    }

    // Optionaler Pollen-Abruf für registrierte Allergiker (koord.-gecacht, mit Ziel-Zeitzone & Timeout)
    const pollenProf = device.pollenProfile || { enabled: true };
    if (pollenProf.enabled !== false && (device.rules?.pollenAlert || device.rules?.briefingAlert)) {
      try {
        const pollenCacheKey = `${lat.toFixed(2)},${lon.toFixed(2)},${stationTz}`;
        let aqJson = pollenCache.get(pollenCacheKey);
        if (!aqJson) {
          aqJson = await fetchWithRetry(
            `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&hourly=alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,ragweed_pollen&timezone=${encodeURIComponent(stationTz)}&forecast_days=2`,
            {},
            2
          );
          if (aqJson?.hourly) pollenCache.set(pollenCacheKey, aqJson);
        }
        if (aqJson?.hourly) {
          const aqPrefix = `${timeInfo.dateString}T${String(timeInfo.hour).padStart(2, '0')}`;
          const aqCurIdx = Array.isArray(aqJson.hourly.time)
            ? Math.max(0, aqJson.hourly.time.findIndex(t => String(t).startsWith(aqPrefix)))
            : timeInfo.hour;
          weatherData._pollenAnalysis = analyzePollenSeries(aqJson.hourly, {
            nowMs: now.getTime(),
            currentIdx: aqCurIdx,
            profile: pollenProf,
            elevation: evalLocation.elevation || 500,
            weatherHourly: weatherData.hourly
          });
        }
      } catch (_) {}
    }

    summary.evaluatedDevices++;
    const triggeredAlerts = evaluateAlertRules(evalDevice, weatherData, devState, timeInfo, nowMs, { deferStateCommit: true });

    if (triggeredAlerts.length === 0) {
      console.log(`✓ [UUID ${idTag}…] ${locName} (${timeInfo.formattedTime}): Kein Alarm ausgelöst.`);
      continue;
    }

    summary.alertsTriggered += triggeredAlerts.length;

    if (!device.subscription || !device.subscription.endpoint) {
      console.log(`ℹ️ [UUID ${idTag}…] ${triggeredAlerts.length} Alarm(e) ausgelöst, aber keine aktive Push-Subscription hinterlegt.`);
      continue;
    }

    const vapidKeys = {
      publicKey: device.vapidPublicKey || DEFAULT_VAPID_PUBLIC_KEY,
      privateKey: DEFAULT_VAPID_PRIVATE_KEY
    };

    for (const alert of triggeredAlerts) {
      const endpointDedupKey = `${device.subscription.endpoint}|${alert.tag || alert.type}`;
      if (sentEndpointTags.has(endpointDedupKey)) {
        console.log(`⏭️ [UUID ${idTag}…] Duplikat für gleichen Endpoint & Tag (${alert.tag || alert.type}) übersprungen.`);
        continue;
      }
      const { _onSent, ...outboundPayload } = alert;
      try {
        const res = await pushSender(device.subscription, outboundPayload, vapidKeys);
        if (typeof _onSent === 'function') _onSent();
        sentEndpointTags.add(endpointDedupKey);
        devState.consecutiveGoneCount = 0;
        summary.pushesSent++;
        console.log(`✓ [UUID ${idTag}…] Push [${alert.type.toUpperCase()}] versendet (Status: ${res?.statusCode || 'OK'}).`);
      } catch (err) {
        summary.pushesFailed++;
        console.error(`❌ [UUID ${idTag}…] Fehler beim Push-Versand:`, err.message);
        if (err.statusCode === 410 || err.statusCode === 404) {
          devState.consecutiveGoneCount = (devState.consecutiveGoneCount || 0) + 1;
          if (devState.consecutiveGoneCount >= 2) {
            devState.expired = true;
            devState.expiredAt = now.toISOString();
            console.warn(`⚠️ [UUID ${idTag}…] Subscription nach 2× ${err.statusCode} pausiert — wartet auf Re-Sync.`);
          } else {
            console.warn(`⚠️ [UUID ${idTag}…] Einmaliges ${err.statusCode} — erneuter Versuch beim nächsten Lauf.`);
          }
          break;
        }
      }
    }
  }

  pruneStaleDeviceStates(globalState, devices.map(d => d.deviceId), nowMs);
  return summary;
}

/**
 * Sendet einen sofortigen E2E-Test-Push direkt aus GitLab CI an eine einzelne anonyme Geräte-UUID
 * (ausgelöst über Pipeline-Variable PUSH_TEST_DEVICE_ID). Überspringt Ruhezeit & Cooldowns.
 */
export async function dispatchTestPushForDevice(devices, targetDeviceId, deps = {}) {
  const pushSender = deps.dispatchPushNotification || dispatchPushNotification;
  const normalizedTarget = String(targetDeviceId || '').trim().toLowerCase();
  const device = devices.find(d => d.deviceId === normalizedTarget);

  if (!device) {
    console.error(`❌ Test-Push: Keine Geräte-Variable für UUID ${shortDeviceId(normalizedTarget)}… gefunden.`);
    return { ok: false, reason: 'device-not-found' };
  }
  if (!device.subscription || !device.subscription.endpoint) {
    console.error(`❌ Test-Push: Gerät ${shortDeviceId(normalizedTarget)}… hat keine aktive Web-Push-Subscription.`);
    return { ok: false, reason: 'no-subscription' };
  }

  const vapidKeys = {
    publicKey: device.vapidPublicKey || DEFAULT_VAPID_PUBLIC_KEY,
    privateKey: DEFAULT_VAPID_PRIVATE_KEY
  };

  const locName = device.location?.name || 'deinen Standort';
  let payload;
  if (deps.testBriefing || process.env.PUSH_TEST_BRIEFING === '1') {
    const weatherFetcher = deps.fetchWeatherData || fetchWeatherData;
    const preferredTz = device.location?.timezone || 'Europe/Berlin';
    const weatherData = await weatherFetcher(device.location.lat, device.location.lon, preferredTz);
    const timeInfo = getLocalTimeInfo(weatherData.timezone || preferredTz, 22, 6, new Date());
    payload = buildDailyReport(device, weatherData, timeInfo);
    payload.tag = `briefing-test-${Date.now()}`;
  } else {
    payload = {
      type: 'test',
      title: '🔔 Best Weather — GitLab Cloud-Push aktiv!',
      body: `Echter Server-Push direkt aus GitLab CI über Apple APNs für ${locName} (ID ${shortDeviceId(device.deviceId)}…) zugestellt.`,
      tag: `best-weather-e2e-${Date.now()}`,
      data: { url: './', tab: 'tab-overview', type: 'test' }
    };
  }

  const res = await pushSender(device.subscription, payload, vapidKeys);
  console.log(`✅ [E2E TEST] GitLab -> APNs Push an UUID ${shortDeviceId(device.deviceId)}… erfolgreich zugestellt (Status: ${res?.statusCode || 'OK'})!`);
  return { ok: true, deviceId: device.deviceId, statusCode: res?.statusCode || 201 };
}

/**
 * Main CLI Entrypoint
 */
async function main() {
  const startTime = Date.now();
  console.log('=============================================================================');
  console.log('⚡ BEST WEATHER — All-in-GitLab Multi-Device Push Dispatcher (v2.37.4)');
  console.log(`⏰ System-Start (UTC): ${new Date().toISOString()}`);
  console.log('=============================================================================');

  const devices = loadDeviceConfigs(process.env);
  const state = loadState();

  // E2E Test-Push Modus (sofortiger Server -> Apple APNs Test für 1 Gerät)
  if (process.env.PUSH_TEST_DEVICE_ID) {
    console.log(`🧪 E2E Test-Push-Modus aktiv für UUID ${shortDeviceId(process.env.PUSH_TEST_DEVICE_ID)}…`);
    const testRes = await dispatchTestPushForDevice(devices, process.env.PUSH_TEST_DEVICE_ID);
    if (!testRes.ok) {
      process.exit(1);
    }
    console.log(`🏁 E2E Test-Push abgeschlossen in ${Date.now() - startTime}ms.`);
    return;
  }

  if (devices.length === 0) {
    console.log('ℹ️ Keine registrierten Geräte-Variablen ($WEATHER_PUSH_DEV_*) gefunden.');
    console.log('   Öffne die App auf einem Gerät -> 🔔 Einstellungen -> Mit GitLab verbinden & Push aktivieren.');
    saveState(state);
    return;
  }

  console.log(`🔑 ${devices.length} anonyme Geräte-UUID(s) geladen (0 Geräteinformationen gespeichert).`);

  const summary = await processAllDevices(devices, state);
  saveState(state);
  await persistStateToGitLab(state, process.env);

  console.log('-----------------------------------------------------------------------------');
  console.log(`📊 Zusammenfassung: ${summary.totalDevices} Gerät(e) | ${summary.weatherFetches} Open-Meteo Abruf(e) | ${summary.alertsTriggered} Alarm(e) | ${summary.pushesSent} Push(es) gesendet | ${summary.skippedQuietHours} Ruhezeit | ${summary.pushesFailed} Fehler`);
  console.log(`🏁 Dispatcher abgeschlossen in ${Date.now() - startTime}ms.`);

  if (!DEFAULT_VAPID_PRIVATE_KEY && process.env.ALLOW_MOCK_PUSH !== '1') {
    console.error('❌ VAPID_PRIVATE_KEY fehlt (und ALLOW_MOCK_PUSH != 1). Beende mit Exit-Code 1.');
    process.exit(1);
  }
  if (summary.pushesFailed > 0 && summary.pushesSent === 0) {
    console.error(`❌ Alle ${summary.pushesFailed} Push-Versuche fehlgeschlagen. Beende mit Exit-Code 1.`);
    process.exit(1);
  }
}

// Nur automatisch ausführen, wenn direkt per CLI gestartet (ermöglicht saubere Unit-Tests via import)
const isDirectCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectCli) {
  main().catch((err) => {
    console.error('Unerwarteter Fehler im Dispatcher:', err);
    process.exit(1);
  });
}
