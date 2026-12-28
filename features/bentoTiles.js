/**
 * BEST WEATHER — Kacheln der Übersicht: UV, Wind, Sonne, Niederschlag, Feuchte und Luftdruck
 * Fehlt ein Wert, steht dort ein Strich. Die Detailfenster dazu liegen in bentoSheets.js.
 */

import { state } from '../core/state.js';
import { formatTemp } from '../core/domUtils.js';
import { forecastClock, getClosestHourlyIndex, getTodayDailyIndex, placeOffsetSec } from '../core/forecastIndex.js';
import { sumPast24h } from '../core/forecast.js';
import {
  describeDirection, describeHumidity, describePressureTrend, describeSun, describeUv, finite, formatDuration, formatNumber, formatPressure, sumNextHours
} from '../core/metrics.js';

const byId = (id) => document.getElementById(id);
const setText = (id, value) => { const el = byId(id); if (el) el.textContent = value; };
const setValue = (id, value, unit) => { const el = byId(id); if (el) el.innerHTML = value === '–' ? '–' : `${value} <small>${unit}</small>`; };

/** Stunde mit dem höchsten Wert ab jetzt bis zum Ende des Tages. */
export function peakOfToday(hourly, key, from) {
  const day = String(hourly?.time?.[from] || '').slice(0, 10);
  let best = -1;
  for (let i = from; String(hourly?.time?.[i] || '').startsWith(day) && day; i++) {
    if (finite(hourly[key]?.[i]) && (best < 0 || hourly[key][i] > hourly[key][best])) best = i;
  }
  return best < 0 ? null : { value: hourly[key][best], clock: forecastClock(hourly.time[best]), index: best };
}

function renderUvTile(cur, hourly, now) {
  const uv = describeUv(cur.uv_index);
  setText('uv-index-val', uv ? String(uv.uv) : '–');
  setText('uv-index-desc', uv?.label || 'Keine Angabe');
  const pointer = byId('uv-gauge-pointer');
  if (pointer) {
    pointer.hidden = !uv;
    if (uv) pointer.style.left = `${Math.min(100, (uv.uv / 11) * 100)}%`;
  }
  const peak = peakOfToday(hourly, 'uv_index', now);
  const isRising = peak && uv && Math.round(peak.value) > uv.uv;
  setText('uv-index-hint', isRising ? `Höchster Wert ${Math.round(peak.value)} um ${Number(peak.clock.slice(0, 2))} Uhr` : (uv?.advice.short || ''));
}

function renderWindTile(cur) {
  const direction = describeDirection(cur.wind_direction_10m);
  setValue('wind-speed-val', formatNumber(cur.wind_speed_10m), 'km/h');
  setText('wind-direction-text', direction ? `aus ${direction.name}` : 'Richtung –');
  setText('wind-gusts-text', finite(cur.wind_gusts_10m) ? `Böen ${Math.round(cur.wind_gusts_10m)} km/h` : 'Böen –');
  const arrow = byId('compass-arrow');
  if (arrow) {
    arrow.style.visibility = direction ? 'visible' : 'hidden';
    if (direction) arrow.style.transform = `rotate(${direction.deg}deg)`;
  }
}

function renderSunTile(daily) {
  const offset = placeOffsetSec();
  const today = getTodayDailyIndex(daily).idx;
  const sun = describeSun(daily, today, offset);
  // Vor Sonnenaufgang zählt der Aufgang, nach Sonnenuntergang der von morgen
  const isOver = sun && !sun.isUp && sun.progress >= 1;
  const next = isOver ? describeSun(daily, today + 1, offset) : sun;
  setText('sunset-label', sun?.isUp ? 'Sonnen\u00ADuntergang' : (isOver ? 'Sonnen\u00ADaufgang morgen' : 'Sonnen\u00ADaufgang'));
  setText('sunset-time-val', (sun?.isUp ? sun.sunset : next?.sunrise) || '–');
  setText('sunrise-time-val', (sun?.isUp ? sun.sunrise : sun?.sunset) || '–');
  setText('sun-other-label', sun?.isUp ? 'Aufgang' : 'Untergang');
  setText('daylight-hours-val', sun ? `${formatDuration(sun.daylightHours)} hell` : '');

  const progress = sun?.isUp ? sun.progress : 0;
  byId('sun-arc-progress')?.setAttribute('stroke-dashoffset', String(100 * (1 - progress)));
  const point = byId('sun-arc-point');
  if (!point) return;
  // Lage auf der Kurve des Bogens: M 5 35 Q 50 5 95 35
  point.setAttribute('cx', String(5 + 90 * progress));
  point.setAttribute('cy', String(35 - 60 * progress * (1 - progress)));
  point.style.display = sun?.isUp ? '' : 'none';
}

function renderPrecipTile(weather, now) {
  const { hourly } = weather;
  const next = sumNextHours(hourly.precipitation, now);
  const snow = sumNextHours(hourly.snowfall, now);
  const past = sumPast24h(weather, 'precipitation');
  setValue('precip-total-val', formatNumber(next, next >= 10 ? 0 : 1), 'mm');
  const parts = [];
  if (snow >= 0.5) parts.push(`davon ${formatNumber(snow)} cm Schnee`);
  if (past !== null) parts.push(`letzte 24 h: ${formatNumber(past, past >= 10 ? 0 : 1)} mm`);
  const text = parts.join(' · ');
  setText('precip-forecast-hint', text.charAt(0).toUpperCase() + text.slice(1));
}

function renderHumidityTile(cur, hourly, now) {
  const h = describeHumidity({ temperature: cur.temperature_2m, humidity: cur.relative_humidity_2m, dewPoint: hourly.dew_point_2m?.[now] ?? null });
  setText('humidity-val', h.rh === null ? '–' : `${h.rh} %`);
  setText('dew-point-sub', `Taupunkt ${h.dewPoint === null ? '–' : formatTemp(h.dewPoint, { unit: state.unit })}`);
  setText('condensation-risk-hint', h.text);
}

function renderPressureTile(weather) {
  const cur = weather.current;
  const trend = describePressureTrend(weather);
  setValue('pressure-val', formatPressure(cur.pressure_msl), 'hPa');
  setText('pressure-qfe', finite(cur.surface_pressure) ? `Am Ort ${formatPressure(cur.surface_pressure)} hPa` : '');
  setText('pressure-trend', trend ? `${trend.arrow} ${trend.label} (${trend.delta > 0 ? '+' : ''}${formatNumber(trend.delta, 1)} hPa in 3 h)` : '');
}

export function renderBentoGrid(weather = state.weatherData) {
  if (!weather?.current || !weather.hourly) return;
  const { current, daily, hourly } = weather;
  const now = getClosestHourlyIndex(hourly);
  renderUvTile(current, hourly, now);
  renderWindTile(current);
  renderSunTile(daily);
  renderPrecipTile(weather, now);
  renderHumidityTile(current, hourly, now);
  renderPressureTile(weather);
}
