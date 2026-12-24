/**
 * BEST WEATHER — Official warnings and outdoor traffic light (UI)
 */

import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';
import { escapeHtml, resilientFetch } from '../httpClient.js';
import { ModalManager } from '../core/modalManager.js';
import { fetchNativeWarningFeed, hasNativeWarningFeed } from '../core/nativeBridge.js';
import { WARNING_LEVELS, isAboveWarningArea, loadOfficialWarnings, warningsForSpan } from '../core/officialWarnings.js';
import { assessOutdoorSafety } from '../core/outdoorSafety.js';

const TTL_MS = 5 * 60000;
const SAVED_KEY = 'bw_official_warnings_v1';
const SAVED_MAX = 8;
const SAVED_MAX_AGE_MS = 24 * 3600000;

/** @type {Map<string, {at:number, promise:Promise<any>}>} */
const requests = new Map();
/** @type {Map<string, {at:number, promise:Promise<string>}>} */
const feeds = new Map();

function remember(map, key, create) {
  const hit = map.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = create();
  map.set(key, { at: Date.now(), promise });
  promise.catch(() => map.delete(key));
  if (map.size > 24) map.delete(map.keys().next().value);
  return promise;
}

const pointKey = (lat, lon) => `${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}`;

async function loadForPoint(lat, lon) {
  const key = pointKey(lat, lon);
  const result = await loadOfficialWarnings(Number(lat), Number(lon), {
    fetchJson: (url) => resilientFetch(url, { timeoutMs: 9000, ttlMs: TTL_MS, persist: false, allowStaleOnError: false }),
    fetchFeed: hasNativeWarningFeed() ? (country) => remember(feeds, country, () => fetchNativeWarningFeed(country)) : null
  });
  const saved = AlpineStorage.safeGetItem(SAVED_KEY, {}) || {};
  if (result.status === 'ok') {
    delete saved[key];
    const entries = [...Object.entries(saved), [key, result]].slice(-SAVED_MAX);
    AlpineStorage.safeSetItem(SAVED_KEY, Object.fromEntries(entries));
    return result;
  }
  const last = saved[key];
  if (result.status === 'unavailable' && !result.warnings.length && last && Date.now() - last.checkedMs < SAVED_MAX_AGE_MS) {
    // Still "unavailable": old warnings are shown with their time, but never count as checked.
    return { ...last, status: 'unavailable', stale: true, warnings: warningsForSpan(last.warnings, Date.now(), Infinity) };
  }
  return result;
}

export function getOfficialWarnings(lat, lon) {
  const key = pointKey(lat, lon);
  return remember(requests, key, async () => {
    const result = await loadForPoint(lat, lon);
    // Retry failed checks on the next occasion instead of keeping them for five minutes.
    if (result.status === 'unavailable') requests.delete(key);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

function formatTime(ms, { withDay = true } = {}) {
  if (!Number.isFinite(ms)) return '';
  const options = { hour: '2-digit', minute: '2-digit', ...(withDay ? { weekday: 'short', day: '2-digit', month: '2-digit' } : {}) };
  const timeZone = state.weatherData?.timezone;
  try {
    return new Intl.DateTimeFormat('de-DE', { ...options, ...(timeZone ? { timeZone } : {}) }).format(new Date(ms));
  } catch (_) {
    return new Intl.DateTimeFormat('de-DE', options).format(new Date(ms));
  }
}

function spanText(w) {
  const from = formatTime(w.onsetMs);
  const to = formatTime(w.expiresMs);
  if (from && to) return `${from} bis ${to} Uhr`;
  return from ? `ab ${from} Uhr` : (to ? `bis ${to} Uhr` : 'Zeitraum nicht angegeben');
}

const ALPINE_GAP_TEXT = 'Für das Hochgebirge gibt GeoSphere Austria keine Wetterwarnungen heraus, nur für besiedelte Gebiete.';

export function describeWarningStatus(result, elevation = 0) {
  if (!result) return { text: 'Amtliche Warnungen werden geprüft …', tone: 'idle' };
  const count = result.warnings.length;
  const time = formatTime(result.checkedMs, { withDay: false });
  if (result.status === 'ok') {
    return count
      ? { text: `${count} amtliche ${count === 1 ? 'Warnung' : 'Warnungen'} · höchste Stufe ${WARNING_LEVELS[result.warnings[0].level].name}`, tone: 'active' }
      : isAboveWarningArea(result, elevation)
        ? { text: 'Hochgebirge: keine amtlichen Wetterwarnungen verfügbar', tone: 'idle' }
        : { text: `Keine amtliche Warnung · ${result.source}, ${time} Uhr`, tone: 'ok' };
  }
  if (result.status === 'unsupported') return { text: `Amtliche Warnungen bei ${result.source} ansehen`, tone: 'idle' };
  return count
    ? { text: `${count} amtliche ${count === 1 ? 'Warnung' : 'Warnungen'} · nicht aktuell geprüft, Stand ${formatTime(result.checkedMs)} Uhr`, tone: 'active' }
    : { text: 'Amtliche Warnungen konnten nicht geprüft werden', tone: 'error' };
}

// ---------------------------------------------------------------------------
// Overview: status row, banner data and details
// ---------------------------------------------------------------------------

let current = { key: '', result: null, elevation: 0 };

export async function refreshOfficialWarnings(loc, onChange) {
  if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lon))) return;
  const key = pointKey(loc.lat, loc.lon);
  if (current.key !== key) current = { key, result: null, elevation: 0 };
  current.elevation = Number(loc.elevation) || 0;
  renderStatusRow();
  try {
    const result = await getOfficialWarnings(loc.lat, loc.lon);
    if (current.key !== key) return;
    const changed = JSON.stringify(current.result) !== JSON.stringify(result);
    current.result = result;
    renderStatusRow();
    if (changed && typeof onChange === 'function') onChange(result);
  } catch (err) {
    console.warn('[Warnungen] Prüfung fehlgeschlagen:', err?.message || err);
  }
}

function renderStatusRow() {
  const row = document.getElementById('official-warnings-row');
  if (!row) return;
  const { text, tone } = describeWarningStatus(current.result, current.elevation);
  row.textContent = text;
  row.dataset.tone = tone;
  row.disabled = !current.result;
  row.onclick = () => openWarningsModal(current.result);
}

/** Top official warning of the next 24 hours for the banner, or null. */
export function getBannerWarning(minLevel) {
  const now = Date.now();
  const top = warningsForSpan(current.result?.warnings, now, now + 24 * 3600000)[0];
  if (!top || top.level < minLevel) return null;
  return {
    icon: '⚠️',
    badge: `Amtliche Warnung · Stufe ${WARNING_LEVELS[top.level].name}`,
    msg: `${top.event}: ${spanText(top)} (${top.agency})`,
    actionText: 'Details ➔',
    action: () => openWarningsModal(current.result)
  };
}

function warningHtml(w) {
  const level = WARNING_LEVELS[w.level];
  const paragraphs = (value) => escapeHtml(value).replace(/\n/g, '<br>');
  const lang = w.lang === 'en' ? ' lang="en"' : '';
  return `
    <article class="ow-item" style="border-left-color:${level.color};">
      <div class="ow-item-head">
        <span class="ow-level" style="background:${level.color};color:${level.textColor};">Stufe ${level.name}</span>
        <h3>${escapeHtml(w.event)}</h3>
      </div>
      <p class="ow-span">${escapeHtml(spanText(w))}</p>
      ${w.headline ? `<p${lang}><strong>${escapeHtml(w.headline)}</strong></p>` : ''}
      ${w.description ? `<p${lang}>${paragraphs(w.description)}</p>` : ''}
      ${w.instruction ? `<p${lang}>${paragraphs(w.instruction)}</p>` : ''}
      <p class="ow-source">${escapeHtml(w.agency)}${w.sentMs ? `, herausgegeben ${escapeHtml(formatTime(w.sentMs))} Uhr` : ''}
        · <a href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer">Original ansehen ↗</a></p>
    </article>`;
}

function openWarningsModal(result) {
  const modal = document.getElementById('official-warnings-modal');
  const body = document.getElementById('ow-body');
  if (!modal || !body || !result) return;
  const alpineGap = isAboveWarningArea(result, current.elevation);
  const intro = {
    ok: alpineGap ? `<p class="ow-empty">${ALPINE_GAP_TEXT} Prüfe zusätzlich den Bergwetterbericht.</p>`
      : (result.warnings.length ? '' : '<p class="ow-empty">Für diesen Ort ist keine amtliche Wetterwarnung bekannt.</p>'),
    unavailable: `<p class="ow-empty">${result.warnings.length ? 'Die Warnungen konnten nicht vollständig aktualisiert werden.' : 'Die Warnungen konnten nicht geprüft werden.'} Das heißt nicht, dass keine Gefahr besteht. Bitte beim Dienst selbst nachsehen.</p>`,
    unsupported: '<p class="ow-empty">Für dieses Gebiet kann die App amtliche Warnungen nicht selbst anzeigen. Bitte beim Dienst selbst nachsehen.</p>'
  }[result.status];
  body.innerHTML = `${intro}${result.warnings.map(warningHtml).join('')}
    <p class="ow-source">Quelle: <a href="${escapeHtml(result.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(result.source)} ↗</a>${result.status === 'unsupported' ? '' : ` · geprüft ${escapeHtml(formatTime(result.checkedMs))} Uhr`}</p>
    ${result.notice ? `<p class="ow-notice" lang="en">${escapeHtml(result.notice)}</p>` : ''}`;
  const close = () => {
    modal.style.display = 'none';
    ModalManager.close(modal);
  };
  const closeButton = document.getElementById('ow-close');
  if (closeButton) closeButton.onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
  modal.style.display = 'flex';
  body.scrollTop = 0;
  ModalManager.open(modal, { onClose: close });
}

// ---------------------------------------------------------------------------
// Tour: traffic light
// ---------------------------------------------------------------------------

/** Start, highest point, finish and the points halfway, without near duplicates. */
export function routeCheckPoints(timedPoints) {
  const pts = (timedPoints || []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
  if (!pts.length) return [];
  const peak = pts.reduce((a, b) => ((b.ele || 0) > (a.ele || 0) ? b : a));
  const at = (share) => pts[Math.round((pts.length - 1) * share)];
  const picked = [];
  for (const p of [at(0), peak, at(1), at(0.5), at(0.25), at(0.75)]) {
    if (!picked.some((q) => Math.abs(q.lat - p.lat) < 0.03 && Math.abs(q.lon - p.lon) < 0.04)) picked.push(p);
  }
  return picked;
}

/** One result for the route: only 'ok' when every point was checked. */
export function mergeWarningResults(results) {
  const failed = results.find((r) => r.status === 'unavailable') || results.find((r) => r.status !== 'ok');
  const seen = new Set();
  const warnings = results.flatMap((r) => r.warnings).filter((w) => {
    const key = `${w.agency}|${w.event}|${w.level}|${w.onsetMs}|${w.expiresMs}`;
    return seen.has(key) ? false : seen.add(key);
  }).sort((a, b) => b.level - a.level);
  const base = failed || results[0];
  return {
    ...base,
    warnings,
    aboveWarningArea: results.some((r) => r.aboveWarningArea),
    source: failed ? base.source : [...new Set(results.map((r) => r.source))].join(', '),
    notice: results.find((r) => r.notice)?.notice || ''
  };
}

let route = { key: '', result: null, timeline: null };

export function renderOutdoorTrafficLight(timeline, forecast) {
  const card = document.getElementById('outdoor-light-card');
  if (!card) return;
  const points = routeCheckPoints(timeline?.timedPoints);
  if (!points.length) {
    card.style.display = 'none';
    return;
  }
  const key = points.map((p) => pointKey(p.lat, p.lon)).join(';');
  if (route.key !== key) route = { key, result: null, timeline };
  route.timeline = timeline;
  paintTrafficLight(card, timeline, forecast);

  Promise.all(points.map(async (p) => {
    const result = await getOfficialWarnings(p.lat, p.lon);
    return { ...result, aboveWarningArea: isAboveWarningArea(result, p.ele) };
  })).then((results) => {
    if (route.key !== key) return;
    route.result = mergeWarningResults(results);
    paintTrafficLight(card, route.timeline, forecast);
  }).catch((err) => console.warn('[Tour-Ampel] Prüfung fehlgeschlagen:', err?.message || err));
}

function paintTrafficLight(card, timeline, forecast) {
  const first = timeline.timedPoints[0];
  const last = timeline.timedPoints[timeline.timedPoints.length - 1];
  const slackMs = timeZoneSlackMs(first.lon);
  const startMs = first.arrivalMs - slackMs;
  const endMs = last.arrivalMs + slackMs;
  const checking = !route.result;
  const light = assessOutdoorSafety({
    category: timeline.category,
    startMs,
    endMs,
    official: route.result,
    avalanche: timeline.avalancheReport,
    steepOverLimit: (timeline.munterAnalysis?.exceedingCount || 0) > 0,
    snowOnRoute: Boolean(timeline.surfaceAnalysis?.snowlineOnRouteM),
    hazards: timeline.hazards,
    modelIncomplete: Boolean(forecast?._isSynthetic) || !forecastCovers(forecast, first.arrivalMs, last.arrivalMs)
  });
  const pending = checking && light.color !== 'red';
  card.dataset.color = pending ? 'grey' : light.color;
  card.style.display = '';
  const set = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  set('outdoor-light-title', pending ? 'Tour-Check läuft …' : light.title);
  set('outdoor-light-reason', pending ? '' : light.decisive);
  set('outdoor-light-summary', pending ? '' : light.summary);
  const list = document.getElementById('outdoor-light-list');
  if (!list) return;
  const link = (url, name) => (url ? ` <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(name)} ↗</a>` : '');
  const colorName = { red: 'Rot', yellow: 'Gelb', green: 'Grün' };
  list.innerHTML = light.reasons.map((r) => `
      <li data-color="${r.color}"><span class="ol-dot" role="img" aria-label="${colorName[r.color]}"></span>
        <span><strong>${escapeHtml(r.source)}:</strong> ${escapeHtml(r.title)}${link(r.url, 'Original')}</span></li>`).join('')
    + (checking ? [] : light.missing).map((m) => `
      <li data-color="grey"><span class="ol-dot" role="img" aria-label="Angabe fehlt"></span>
        <span><strong>Angabe fehlt:</strong> ${escapeHtml(m.title)}.${link(m.url, m.linkName)}</span></li>`).join('');
}

/** The tour simulation treats forecast hours and arrival times as wall clock of the device, so both are compared like that. */
function forecastCovers(hourly, startMs, endMs) {
  const times = hourly?.time;
  if (!Array.isArray(times) || !times.length) return false;
  const hour = 3600000;
  return Date.parse(times[0]) - hour <= startMs && Date.parse(times[times.length - 1]) + hour >= endMs;
}

/** Warnings carry absolute times: for tours in other time zones the checked span is widened by the difference. */
function timeZoneSlackMs(lon) {
  const minutes = Math.abs(Math.round(lon / 15) * 60 + new Date().getTimezoneOffset());
  return minutes > 120 ? minutes * 60000 : 0;
}
