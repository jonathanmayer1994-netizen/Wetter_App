/**
 * BEST WEATHER — Amtliche Warnungen: Abruf, Zeile in der Hauptkarte, Fenster mit Einzelheiten und Punkte an den Tabs
 */

import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';
import { escapeHtml } from '../core/domUtils.js';
import { resilientFetch } from '../httpClient.js';
import { holdPage } from '../core/holdPage.js';
import { ModalManager } from '../core/modalManager.js';
import { fetchNativeWarningFeed, isNativeIosApp } from '../core/nativeBridge.js';
import { WARNING_LEVELS, isAboveWarningArea, loadOfficialWarnings, warningsForSpan } from '../core/officialWarnings.js';
import { addCalendarDays, shortDate, zonedClockHM, zonedDateKey } from '../core/timeUtils.js';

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
    fetchFeed: isNativeIosApp() ? (country) => remember(feeds, country, () => fetchNativeWarningFeed(country)) : null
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
    // Eine gescheiterte Prüfung wird bei nächster Gelegenheit wiederholt, statt fünf Minuten zu gelten
    if (result.status === 'unavailable') requests.delete(key);
    return result;
  });
}

// --- Texte -------------------------------------------------------------------------------------------------------

/** Zeitzone des Ortes; Warnungen können über eine Zeitumstellung reichen, deshalb reicht der Abstand zu UTC nicht. */
export const placeTimeZone = () => state.weatherData?.timezone;

const clockText = (ms) => zonedClockHM(ms, placeTimeZone());

/** „heute“, „morgen“ oder „Di, 29.12.“ */
function dayText(ms, nowMs = Date.now()) {
  const [key, today] = [ms, nowMs].map((t) => zonedDateKey(t, placeTimeZone()));
  if (key === today) return 'heute';
  return key === addCalendarDays(today, 1) ? 'morgen' : shortDate(key);
}

const momentText = (ms) => (Number.isFinite(ms) ? `${dayText(ms)}, ${clockText(ms)}` : '–');

function spanText({ onsetMs, expiresMs }) {
  const [hasStart, hasEnd] = [Number.isFinite(onsetMs), Number.isFinite(expiresMs)];
  // Am selben Tag genügt beim Ende die Uhrzeit
  if (hasStart && hasEnd) return dayText(onsetMs) === dayText(expiresMs) ? `${momentText(onsetMs)} bis ${clockText(expiresMs)} Uhr` : `${momentText(onsetMs)} Uhr bis ${momentText(expiresMs)} Uhr`;
  return hasStart ? `ab ${momentText(onsetMs)} Uhr` : (hasEnd ? `bis ${momentText(expiresMs)} Uhr` : 'Zeitraum nicht angegeben');
}

const ALPINE_GAP_TEXT = 'Für das Hochgebirge gibt GeoSphere Austria keine Wetterwarnungen heraus, nur für besiedelte Gebiete.';

export function describeWarningStatus(result, elevation = 0) {
  if (!result) return { text: 'Amtliche Warnungen werden geprüft …', tone: 'idle' };
  const count = result.warnings.length;
  const time = Number.isFinite(result.checkedMs) ? clockText(result.checkedMs) : '';
  const top = result.warnings[0];
  if (result.status === 'ok') {
    return count
      ? { text: `${top.event} · Stufe ${WARNING_LEVELS[top.level].name}${count > 1 ? ` · ${count - 1} weitere` : ''}`, tone: `level-${top.level}` }
      : isAboveWarningArea(result, elevation)
        ? { text: 'Hochgebirge: keine amtlichen Wetterwarnungen verfügbar', tone: 'idle' }
        : { text: `Keine amtliche Warnung · ${result.source}, ${time} Uhr`, tone: 'ok' };
  }
  if (result.status === 'unsupported') return { text: `Amtliche Warnungen bei ${result.source} ansehen`, tone: 'idle' };
  return count
    ? { text: `${count} amtliche ${count === 1 ? 'Warnung' : 'Warnungen'} · nicht aktuell geprüft, Stand ${momentText(result.checkedMs)} Uhr`, tone: `level-${top.level}` }
    : { text: 'Amtliche Warnungen konnten nicht geprüft werden', tone: 'error' };
}

// --- Übersicht: Statuszeile, Hinweis und Einzelheiten ------------------------------------------------------------

let current = { key: '', result: null, elevation: 0 };

/** Ergebnis für den gewählten Ort; nach einem Wechsel `null`, bis der neue geprüft ist. */
export function getCurrentWarnings() {
  const { lat, lon } = state.currentLocation || {};
  return current.key === pointKey(lat, lon) ? current.result : null;
}

/** „Deutscher Wetterdienst, geprüft heute, 13:20 Uhr“ */
export function describeWarningSource({ source, status, checkedMs }) {
  return `${source}, ${status === 'ok' ? 'geprüft' : 'nicht aktuell geprüft, Stand'} ${momentText(checkedMs)} Uhr`;
}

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
    holdPage(() => {
      renderStatusRow();
      if (changed && typeof onChange === 'function') onChange(result);
    });
  } catch (err) {
    console.warn('[Warnungen] Prüfung fehlgeschlagen:', err?.message || err);
  }
}

/** Zeile nur zeigen, wenn Warnungen vorliegen (nicht schon im Banner) oder die Prüfung gescheitert ist. */
export function shouldShowWarningRow(result, hasBanner = false) {
  if (!result || hasBanner) return false;
  return result.warnings.length > 0 || result.status === 'unavailable';
}

function renderStatusRow() {
  const row = /** @type {HTMLButtonElement | null} */ (document.getElementById('official-warnings-row'));
  if (!row) return;
  const visible = shouldShowWarningRow(current.result, Boolean(getBannerWarning()));
  row.hidden = !visible;
  if (!visible) {
    row.disabled = true;
    row.onclick = null;
    return;
  }
  const { text, tone } = describeWarningStatus(current.result, current.elevation);
  row.textContent = text;
  row.dataset.tone = tone;
  row.disabled = false;
  row.onclick = () => openWarningsModal(current.result);
}

/** Amtliche Warnung ab Stufe Orange für die nächsten 24 Stunden; gelbe stehen nur in der Zeile der Hauptkarte. */
export function getBannerWarning() {
  const now = Date.now();
  const result = getCurrentWarnings();
  const soon = warningsForSpan(result?.warnings, now, now + 24 * 3600000);
  const top = soon[0];
  if (!top || top.level < 2) return null;
  const others = soon.length - 1;
  return {
    icon: '⚠️',
    isOfficial: true,
    level: top.level,
    badge: `Amtliche Warnung · Stufe ${WARNING_LEVELS[top.level].name}`,
    msg: `${top.event}: ${spanText(top)}${others ? `, dazu ${others} weitere ${others === 1 ? 'Warnung' : 'Warnungen'}` : ''}`,
    actionText: 'Details',
    action: () => openWarningsModal(result)
  };
}

function warningHtml(w) {
  const level = WARNING_LEVELS[w.level];
  const paragraphs = (value) => escapeHtml(value).replace(/\n/g, '<br>');
  const lang = w.lang === 'en' ? ' lang="en"' : '';
  return `
    <article class="ow-item" style="--c:${level.color};--on-c:${level.textColor}">
      <div class="ow-item-head">
        <span class="ow-level">Stufe ${level.name}</span>
        <h3>${escapeHtml(w.event)}</h3>
      </div>
      <p class="ow-span">${escapeHtml(spanText(w))}</p>
      ${w.headline ? `<p${lang}><strong>${escapeHtml(w.headline)}</strong></p>` : ''}
      ${w.description ? `<p${lang}>${paragraphs(w.description)}</p>` : ''}
      ${w.instruction ? `<p${lang}>${paragraphs(w.instruction)}</p>` : ''}
      <p class="ow-source">${escapeHtml(w.agency)}${w.sentMs ? `, herausgegeben ${escapeHtml(momentText(w.sentMs))} Uhr` : ''}
        · <a href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer">Original ansehen\u00a0↗</a></p>
    </article>`;
}

export function openWarningsModal(result) {
  const modal = document.getElementById('official-warnings-modal');
  const body = document.getElementById('ow-body');
  if (!modal || !body || !result) return;
  const alpineGap = isAboveWarningArea(result, current.elevation);
  const intro = {
    ok: alpineGap ? `<p>${ALPINE_GAP_TEXT} Prüfe zusätzlich den Bergwetterbericht.</p>`
      : (result.warnings.length ? '' : '<p>Für diesen Ort ist keine amtliche Wetterwarnung bekannt.</p>'),
    unavailable: `<p>${result.warnings.length ? 'Die Warnungen konnten nicht vollständig aktualisiert werden.' : 'Die Warnungen konnten nicht geprüft werden.'} Das heißt nicht, dass keine Gefahr besteht. Bitte beim Dienst selbst nachsehen.</p>`,
    unsupported: '<p>Für dieses Gebiet kann die App amtliche Warnungen nicht selbst anzeigen. Bitte beim Dienst selbst nachsehen.</p>'
  }[result.status];
  body.innerHTML = `${intro}${result.warnings.map(warningHtml).join('')}
    <p class="ow-source">Quelle: <a href="${escapeHtml(result.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(result.source)}\u00a0↗</a>${result.status === 'unsupported' ? '' : ` · geprüft ${escapeHtml(momentText(result.checkedMs))} Uhr`}</p>
    ${result.notice ? `<p class="ow-notice" lang="en">${escapeHtml(result.notice)}</p>` : ''}`;
  const close = () => {
    modal.style.display = 'none';
    ModalManager.close(modal);
  };
  const closeButton = document.getElementById('ow-close');
  if (closeButton) closeButton.onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
  modal.style.display = 'flex';
  ModalManager.open(modal, { onClose: close });
}

// --- Warnpunkte an den Tabs --------------------------------------------------------------------------------

function setWarningDot(tab, isShown, isOrange) {
  for (const prefix of ['mbn-dot', 'tab-dot']) {
    const dot = document.getElementById(`${prefix}-${tab}`);
    if (!dot) continue;
    dot.hidden = !isShown;
    dot.classList.toggle('dot-orange', isOrange);
  }
}

/** Punkt am Tab: amtliche Lawinenstufe ab 3 am gewählten Berg, Gefahren auf der eigenen Tour (nicht auf Beispielen). */
export function updateNavigationWarningBadges() {
  const avalanche = state.currentLocation.isMountain ? state.microData?.avalanche : null;
  const danger = avalanche?.isOfficialBulletin ? avalanche.dangerLevel : 0;
  setWarningDot('mountain', danger >= 3, danger === 3);
  const { tour, sampleId } = state.sports;
  const hazards = !sampleId && tour?.hasWeather ? tour.hazards : [];
  setWarningDot('sports', hazards.length > 0, hazards.every((h) => h.level !== 'red'));
}
