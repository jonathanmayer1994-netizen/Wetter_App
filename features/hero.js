/**
 * BEST WEATHER — Kopfbereich der Übersicht
 * Ort, Werte für jetzt, Messwert der nächsten Station, Stand der Daten und der wichtigste Gefahrenhinweis.
 */

import { state } from '../core/state.js';
import { describeNow } from '../core/conditions.js';
import { convertTemp, getClosestHourlyIndex, getRunningHourIndex, getTodayDailyIndex, placeOffsetSec } from '../core/forecastIndex.js';
import { escapeHtml, formatTemp } from '../core/domUtils.js';
import { STALE_NOTICE_MS } from '../core/forecast.js';
import { isMeasurementFresh } from '../core/measurements.js';
import { glazeLevel } from '../core/physics/precipAndComfort.js';
import { radarRateAt } from '../core/rainRadar.js';
import { locationTimeMs, toLocationClockHM, toLocationDateKey } from '../core/timeUtils.js';
import { AlpineStorage } from '../storage.js';
import { updateFavStarUI } from './favorites.js';
import { getBannerWarning, getCurrentWarnings, shouldShowWarningRow } from './warnings.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const byId = (id) => document.getElementById(id);
const setText = (id, value) => { const el = byId(id); if (el) el.textContent = value; };

const ICON_CITY = '<svg class="hero-inline-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V8l6-2v14M10 20V4l6 2v14M16 20v-9l4 1.5V20M2 20h20"/></svg>';
const ICON_MOUNTAIN = '<svg class="hero-inline-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19l6.5-11 4.2 6.2 2.8-4.1L21 19H3z"/></svg>';
const ICON_STATION = '<svg class="hero-inline-svg hero-station-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9.2 9.2 0 0 0 0 13M18.5 5.5a9.2 9.2 0 0 1 0 13"/></svg>';

// --- Stand der Daten --------------------------------------------------------------------------

/** "14:05", an einem anderen Tag "24.12. 14:05"; Uhrzeit am Ort. */
function formatStamp(ms) {
  const offset = placeOffsetSec();
  const clock = toLocationClockHM(ms, offset);
  const day = toLocationDateKey(ms, offset);
  return day === toLocationDateKey(Date.now(), offset) ? clock : `${day.slice(8, 10)}.${day.slice(5, 7)}. ${clock}`;
}

/** Sagt, von wann die angezeigte Vorhersage stammt und ob der Dienst gerade antwortet. */
export function describeFreshness(nowMs = Date.now()) {
  const fetchedAt = state.lastWeatherLoadedAt;
  if (!fetchedAt || !state.weatherData) return '';
  const nearby = state.offlineMeta?.nearby;
  const from = nearby ? `Werte von ${nearby.name}, ${nearby.distanceKm} km entfernt · ` : '';
  if (state.weatherData._stale && !state.isOfflineMode && nowMs - fetchedAt >= STALE_NOTICE_MS) {
    return `${from}Stand ${formatStamp(fetchedAt)} Uhr – Dienst gerade nicht erreichbar`;
  }
  return `${from}Stand ${formatStamp(fetchedAt)} Uhr`;
}

export function updateHeaderOfflineIndicator() {
  const pill = byId('header-offline-pill');
  const isOffline = Boolean(state.isOfflineMode || (typeof navigator !== 'undefined' && navigator.onLine === false));
  byId('brand-text')?.classList.toggle('has-offline', isOffline);
  if (!pill) return;
  pill.style.display = isOffline ? 'inline-flex' : 'none';
  if (!isOffline) return;
  const fetchedAt = state.lastWeatherLoadedAt;
  const isOld = Boolean(fetchedAt) && Date.now() - fetchedAt > AlpineStorage.getOfflineRetentionHours() * 60 * 60 * 1000;
  pill.classList.toggle('is-stale', isOld);
  setText('header-offline-text', fetchedAt ? `Offline${isOld ? ' (veraltet)' : ''} · ${formatStamp(fetchedAt)}` : 'Offline');
}

/** Name und Link des Anbieters der Vorhersage. Open-Meteo verlangt einen Link direkt bei den Wetterdaten. */
export function getForecastProvider(weather) {
  const p = weather?._provider;
  if (p) return { name: p.name, url: p.url, detail: p.detail || '', calculated: p.calculated || [], isFallback: true };
  return { name: 'Open-Meteo', url: 'https://open-meteo.com/', detail: '', calculated: [], isFallback: false };
}

function renderSource(weather) {
  const provider = getForecastProvider(weather);
  document.querySelectorAll('.forecast-credit-link').forEach((link) => {
    link.setAttribute('href', provider.url);
    link.textContent = provider.name;
  });
  const badge = byId('hero-source-badge');
  if (!badge) return;
  badge.setAttribute('href', provider.url);
  const local = weather?._local;
  badge.title = `Vorhersage: ${provider.name}${local ? `, Temperatur angepasst an Messungen in ${local.stationName}` : ''}`;
  badge.innerHTML = `${ICON_STATION}<span>${escapeHtml(local ? `${provider.name}, Temperatur angepasst` : [provider.name, provider.detail].filter(Boolean).join(' · '))}</span>`;
}

export function updateLocationHeaderUI() {
  const loc = state.currentLocation;
  setText('hero-location-name', loc.name);
  const pill = byId('hero-elevation-pill');
  if (pill) pill.innerHTML = `${loc.isMountain ? ICON_MOUNTAIN : ICON_CITY}<span>${finite(loc.elevation) ? `${loc.elevation.toLocaleString('de-DE')} m` : 'Höhe unbekannt'}</span>`;
  updateHeaderOfflineIndicator();
  setText('hero-update-time', describeFreshness());
  byId('hero-update-time')?.classList.toggle('is-stale', Boolean(state.weatherData?._stale));

  updateFavStarUI();
}

// --- Messwert ---------------------------------------------------------------------------------

/** "Gemessen: 5,9 °C · Oberstdorf (806 m), 1,3 km · 16:30 Uhr" */
function renderMeasurementLine() {
  const el = byId('hero-measurement');
  if (!el) return;
  const m = state.measurement;
  el.hidden = !isMeasurementFresh(m);
  if (el.hidden) return;
  const value = m.temperature !== null ? formatTemp(m.temperature, { decimals: 1, unit: state.unit }) : `Wind ${Math.round(m.windKmh)} km/h`;
  const distance = m.distanceKm >= 1 ? `, ${m.distanceKm.toLocaleString('de-DE')}\u00a0km` : '';
  el.innerHTML = `<strong>Gemessen ${escapeHtml(value)}</strong> · ${escapeHtml(`${m.stationName} (${m.stationElevation.toLocaleString('de-DE')}\u00a0m)${distance} · ${toLocationClockHM(m.timeMs, placeOffsetSec())}\u00a0Uhr`)}`;
  el.title = `Messwert: ${m.network}`;
}

// --- Himmel und Farben ---------------------------------------------------------------------------

/** Teilchen hinter der Seite: Regen, Schnee oder Sterne, passend zum Zustand für jetzt. */
function applySky({ icon, phase }) {
  const theme = icon === '⛈️' ? 'thunder' : (phase === 'snow' ? 'snow' : (phase === 'dry' ? (icon === '🌙' ? 'clear-night' : 'calm') : 'rain'));
  state.canvasEngine?.setMode(theme);
}

function updateAlpineSkyIllumination(weather, elevation, nowMs = Date.now()) {
  const glow = byId('ambient-glow');
  if (!glow) return;
  glow.classList.remove('dawn', 'sunrise', 'golden-hour', 'alpenglow', 'dusk', 'night', 'overcast');
  const day = getTodayDailyIndex(weather?.daily, weather?.utc_offset_seconds, nowMs).idx;
  const sunrise = weather?.daily?.sunrise?.[day];
  const sunset = weather?.daily?.sunset?.[day];
  if (!sunrise || !sunset) return;
  const minutesSince = (iso) => (nowMs - locationTimeMs(iso, weather.utc_offset_seconds)) / 60000;
  const rise = minutesSince(sunrise);
  const set = minutesSince(sunset);
  if (rise >= -60 && rise < -10) glow.classList.add('dawn');
  else if (rise >= -10 && rise <= 45) glow.classList.add('sunrise');
  else if (set >= -60 && set < -10) glow.classList.add('golden-hour');
  else if (set >= -10 && set <= 35) glow.classList.add(elevation >= 1200 ? 'alpenglow' : 'golden-hour');
  else if (set > 35 && set <= 90) glow.classList.add('dusk');
  else if (set > 90 || rise < -60) glow.classList.add('night');
  if (weather.current?.cloud_cover >= 75) glow.classList.add('overcast');
}

/** Großes Symbol zum selben Zustand, den auch Text und Kachel „Jetzt“ nennen. */
function heroSymbol({ icon, phase }) {
  const cloud = '<path d="M6.5 14.8h10.4a3.5 3.5 0 0 0 .35-6.98A4.8 4.8 0 0 0 7.1 8.7a3.6 3.6 0 0 0-.6 6.1Z" fill="var(--sky-cloud)"/>';
  const lowCloud = '<path d="M5.8 17.2h10.2a3.3 3.3 0 0 0 .32-6.58A4.6 4.6 0 0 0 6.5 11.4a3.4 3.4 0 0 0-.7 5.8Z" fill="var(--sky-cloud)"/>';
  const sunBehind = '<circle cx="16.2" cy="7.8" r="3.2" fill="var(--sky-sun)"/><path d="M16.2 2.8v1.2M16.2 11.6v1.2M21.2 7.8h-1.2M19.7 4.3l-.9.9" stroke="var(--sky-sun)" stroke-width="1.5" stroke-linecap="round"/>';
  const drops = '<path d="M9 17.5l-1 3M13 17.5l-1 3M17 17.5l-1 3" stroke="var(--sky-water)" stroke-width="1.8" stroke-linecap="round"/>';
  const flake = (x, y) => `<circle cx="${x}" cy="${y}" r="1.25" fill="var(--sky-snow)"/>`;
  const byIcon = {
    '⛈️': `${cloud}<path d="M12.5 13.5l-2.4 4.2h2.2l-1.1 4 3.8-5.1h-2.3l1.3-3.1Z" fill="var(--sky-sun)"/>`,
    '🌫️': `${cloud}<path d="M5 17.8h14M7 20.5h10" stroke="var(--sky-water)" stroke-width="1.6" stroke-linecap="round"/>`,
    '☀️': '<circle cx="12" cy="12" r="4.6" fill="var(--sky-sun)"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4" stroke="var(--sky-sun)" stroke-width="1.7" stroke-linecap="round"/>',
    '🌙': '<path d="M18.5 14.5A6.8 6.8 0 0 1 9.5 5.5a7.2 7.2 0 1 0 9 9Z" fill="var(--sky-moon)"/>',
    '🌙☁️': `<path d="M17.8 9.2a3.6 3.6 0 0 1-4.8-4.8 4 4 0 1 0 4.8 4.8Z" fill="var(--sky-moon)"/>${lowCloud}`,
    '🌤️': `${sunBehind}${lowCloud}`,
    '⛅': `${sunBehind}${lowCloud}`
  };
  const byPhase = {
    freezing_rain: `${cloud}<path d="M8.4 16.9l-.8 2.4M15.8 16.9l-.8 2.4" stroke="var(--sky-water)" stroke-width="1.8" stroke-linecap="round"/><path d="M12.1 16.9l-.6 1.8" stroke="var(--sky-ice)" stroke-width="1.8" stroke-linecap="round"/><path d="M6 21.3h12" stroke="var(--sky-ice)" stroke-width="1.5" stroke-linecap="round" opacity="0.85"/><path d="M12 19.6l1.3 1.3-1.3 1.3-1.3-1.3Z" fill="var(--sky-ice)"/>`,
    snow: `${cloud}${flake(8.5, 18.2)}${flake(12.5, 20)}${flake(16, 18.2)}`,
    sleet: `${cloud}<path d="M9.5 17.5l-1 3" stroke="var(--sky-water)" stroke-width="1.8" stroke-linecap="round"/>${flake(14.5, 19)}`,
    rain: `${icon === '🌦️' ? sunBehind.replace('16.2" cy="7.8', '17" cy="6') : ''}${cloud}${drops}`
  };
  return `<svg width="42" height="42" viewBox="0 0 24 24" fill="none" aria-hidden="true">${byIcon[icon] || byPhase[phase] || cloud}</svg>`;
}

/** Dritte Spalte: Neuschnee der nächsten 24 Stunden, sonst Schneefall- oder Nullgradgrenze. */
function renderSnowCell(hourly, isWet) {
  const cell = byId('hero-snowline-cell');
  const row = byId('hero-snowline-row');
  if (!cell || !row) return;
  const { snowLevelMeters, freezingLevelMeters } = state.microData?.atmosphere || {};
  const start = getClosestHourlyIndex(hourly);
  const snow = (hourly.snowfall || []).slice(start + 1, start + 25).filter(finite).reduce((a, b) => a + b, 0);
  const meters = (v) => `~${(Math.round(v / 10) * 10).toLocaleString('de-DE')} m`;
  let label = '';
  let value = '';
  if (snow >= 1) [label, value] = ['Schnee 24 h', `+${Math.round(snow)} cm`];
  else if (isWet && finite(snowLevelMeters) && (state.currentLocation.isMountain || snowLevelMeters < 3500)) [label, value] = ['Schnee ab', meters(snowLevelMeters)];
  else if (!isWet && state.currentLocation.isMountain && finite(freezingLevelMeters)) [label, value] = ['Nullgrad', meters(freezingLevelMeters)];
  cell.style.display = value ? 'flex' : 'none';
  row.style.display = value ? 'flex' : 'none';
  setText('hero-snowline-lbl', label);
  row.innerHTML = value ? `<span class="hmc-val hmc-ice">${value}</span>` : '';
}

/** Hinweise aus der freien Atmosphäre; sie erklären die Lage und verändern keinen Wert. */
function describeSituation() {
  const micro = state.microData;
  const place = state.currentLocation;
  if (!place.isMountain || !micro) return '';
  if (micro.foehn) return `${micro.foehn.label} · ${micro.foehn.reason}`;
  const inversion = micro.atmosphere?.inversion;
  if (!inversion) return '';
  const isAbove = place.elevation > inversion.topMeters - 100;
  if (inversion.cloudLayer && isAbove) return 'Hochnebel im Tal möglich, der Gipfel liegt darüber';
  return isAbove ? 'Inversion: Im Tal ist es kälter als weiter oben' : '';
}

export function renderHero(weather) {
  const cur = weather.current;
  const { daily, hourly } = weather;
  const now = describeNow(weather, radarRateAt(state.rainRadar, Date.now()));
  applySky(now);
  updateAlpineSkyIllumination(weather, state.currentLocation.elevation);

  const degrees = (value) => (finite(value) ? `${Math.round(convertTemp(value))}°` : '–');
  setText('hero-current-temp', String(Math.round(convertTemp(cur.temperature_2m))));
  setText('hero-temp-apparent', degrees(cur.apparent_temperature));
  const today = getTodayDailyIndex(daily).idx;
  setText('hero-temp-max', degrees(daily.temperature_2m_max?.[today]));
  setText('hero-temp-min', degrees(daily.temperature_2m_min?.[today]));
  setText('hero-condition-text', now.label);
  const symbol = byId('hero-weather-icon');
  if (symbol) symbol.innerHTML = heroSymbol(now);

  const note = byId('hero-note');
  if (note) {
    note.textContent = describeSituation();
    note.hidden = !note.textContent;
  }
  renderSnowCell(hourly, now.isWet);
  renderSource(weather);
  renderMeasurementLine();
}

// --- Wichtigster Gefahrenhinweis --------------------------------------------------------------------

function openMapOverlay(overlay) {
  window.switchTab?.('tab-map');
  const button = document.querySelector(`.map-overlay-btn[data-overlay="${overlay}"]`);
  if (button instanceof HTMLElement) button.click();
}

/** Eigene Hinweise aus der Vorhersage, wichtigster zuerst; nur für jetzt und die nächsten Stunden. */
export function findForecastHazard(cur, daily, hourly, micro, place = state.currentLocation) {
  // Wettercode, Mengen und Böen stehen am Ende der Stunde, die sie beschreiben; die laufende Stunde zählt mit
  const next = getRunningHourIndex(hourly) + 1;
  const ahead = (key, hours) => [cur[key], ...(hourly?.[key] || []).slice(next, next + hours + 1)].filter(finite);
  const codes = ahead('weather_code', 2);
  const glaze = Math.max(0, ...[0, 1, 2, 3, 4, 5, 6].map((h) => glazeLevel(hourly?.weather_code?.[next + h], hourly?.precipitation?.[next + h], hourly?.snowfall?.[next + h])));
  const day = getTodayDailyIndex(daily).idx;
  const openDay = () => window.openDayDetailModal?.(day, daily, hourly);

  if (codes.some((c) => c >= 95)) {
    const hail = codes.some((c) => c === 96 || c === 99);
    return {
      icon: '⚡', badge: hail ? 'Gewitter mit Hagel laut Vorhersage' : 'Gewitter laut Vorhersage',
      msg: 'Das Wettermodell rechnet für die nächsten Stunden mit Gewittern. Grate, Gipfel und offene Flächen meiden.',
      actionText: 'Karte', action: () => openMapOverlay('precip')
    };
  }
  if (glaze === 2) {
    return {
      icon: '🧊', badge: 'Glatteis laut Vorhersage',
      msg: 'Gefrierender Regen in den nächsten Stunden: Straßen, Wege und Stufen können plötzlich spiegelglatt werden. Fahrten und Wege möglichst verschieben.',
      actionText: 'Tagesverlauf', action: openDay
    };
  }
  const gust = Math.round(Math.max(0, ...ahead('wind_gusts_10m', 12)));
  if (gust >= 75) {
    return {
      icon: '🌪️', badge: gust >= 103 ? 'Orkanartige Böen laut Vorhersage' : 'Sturmböen laut Vorhersage',
      msg: `In den nächsten 12 Stunden sind Böen bis ${gust} km/h möglich. Wälder, Grate und Höhenwege meiden.`,
      actionText: 'Windkarte', action: () => openMapOverlay('wind')
    };
  }
  const avalanche = micro?.avalanche;
  if (place?.isMountain && avalanche?.isOfficialBulletin && avalanche.dangerLevel >= 3) {
    return {
      icon: '⚠️', badge: `Amtliche Lawinenwarnstufe ${avalanche.dangerLevel}`,
      msg: `${[avalanche.dangerTitle, avalanche.criticalText].filter(Boolean).join(' ')}. ${avalanche.problems.map((p) => p.name).slice(0, 3).join(', ')}`,
      actionText: 'Lawinenbericht',
      action: () => {
        window.switchTab?.('tab-mountain');
        setTimeout(() => byId('avalanche-danger-card')?.scrollIntoView({ behavior: 'smooth' }), 100);
      }
    };
  }
  const rate = Math.max(0, cur.precip_rate ?? cur.precipitation ?? 0);
  const rainNext24h = (hourly?.precipitation || []).slice(next, next + 24).filter(finite).reduce((a, b) => a + b, 0);
  if (rate >= 10 || rainNext24h >= 35 || codes.some((c) => c === 65 || c === 82)) {
    return {
      icon: '🌧️', badge: 'Starkregen laut Vorhersage',
      msg: rainNext24h >= 1 ? `In den nächsten 24 Stunden fallen etwa ${Math.round(rainNext24h)} mm. Bäche und Unterführungen meiden.` : 'Kräftiger Regen. Bäche und Unterführungen meiden.',
      actionText: 'Karte', action: () => openMapOverlay('precip')
    };
  }
  // Auf Bergen liegt im Winter bei jedem Schneefall Frost; dort zählt nur gefrierender Sprühregen
  const isWet = rate > 0 || (hourly?.precipitation?.[next] ?? 0) > 0;
  const isFrosty = !place?.isMountain && finite(cur.temperature_2m) && cur.temperature_2m <= 0.5 && isWet;
  if (glaze === 1 || isFrosty) {
    return {
      icon: '🧊', badge: 'Glätte möglich laut Vorhersage',
      msg: glaze === 1
        ? 'Etwas gefrierender Sprühregen ist in den nächsten Stunden möglich: Straßen, Stufen und Fels können vereisen.'
        : 'Nässe oder Schnee bei Temperaturen um den Gefrierpunkt: Straßen, Brücken und Wege können glatt sein.',
      actionText: 'Tagesverlauf', action: openDay
    };
  }
  return null;
}

export function updateHeroHazardAlert(cur, daily, hourly, micro) {
  const box = byId('hero-hazard-alert');
  if (!box || !cur) return;
  const hazard = getBannerWarning() || findForecastHazard(cur, daily, hourly, micro);
  box.style.display = hazard ? 'flex' : 'none';
  box.onclick = null;
  // Zeile nur zeigen, wenn Warnungen vorliegen (nicht schon im Banner) oder die Prüfung gescheitert ist
  const row = byId('official-warnings-row');
  if (row) row.hidden = !shouldShowWarningRow(getCurrentWarnings(), Boolean(hazard?.isOfficial));
  if (!hazard) return;
  box.dataset.level = String(hazard.level || 0);
  setText('hha-icon', hazard.icon);
  setText('hha-badge', hazard.badge);
  setText('hha-msg', hazard.msg);
  const button = byId('hha-action-btn');
  const hasAction = Boolean(hazard.action && hazard.actionText);
  if (button) {
    button.style.display = hasAction ? 'inline-flex' : 'none';
    button.textContent = hazard.actionText || '';
    button.onclick = hasAction ? (e) => { e.stopPropagation(); hazard.action(); } : null;
  }
  box.style.cursor = hasAction ? 'pointer' : 'default';
  if (hasAction) box.onclick = () => hazard.action();
}
