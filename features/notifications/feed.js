/**
 * BEST WEATHER — Mitteilungszentrale der letzten 24 Stunden
 *
 * Zwei-Schritt-Ablauf:
 * 1. Tipp auf eine System-Mitteilung (iOS, macOS, PWA) öffnet immer zuerst diese Zentrale —
 *    ohne den aktuellen Tab im Hintergrund umzuschalten. Die angetippte Meldung wird sofort
 *    als gelesen markiert und hervorgehoben.
 * 2. Tipp auf eine Karte in der Zentrale wechselt bei Bedarf zum Ort der Meldung und öffnet
 *    genau das Detailziel (Warnfenster, passende Karten-Ebene, Tagesverlauf oder Luft & Pollen).
 */

import { calculateHaversineDistanceKm, escapeHtml } from '../../core/domUtils.js';
import { getTodayDailyIndex } from '../../core/forecastIndex.js';
import { showNotice } from '../../core/notice.js';
import { resolveNotificationTarget, roundNotificationPlace } from '../../core/notificationTarget.js';
import { closePopover, openPopover, setupPopover } from '../../core/popover.js';
import { state } from '../../core/state.js';
import { setMapOverlay } from '../lazyTabs.js';
import {
  clearAllNotifications, describeNotificationType, formatNotifRelativeTime, getNotifications, getUnreadNotificationCount,
  markAllNotificationsAsRead, markNotificationAsRead, saveNotification
} from '../notification-store.js';
import { getCurrentWarnings, openWarningsModal } from '../warnings.js';

const byId = (id) => document.getElementById(id);
const PENDING_NOTIF_CACHE = 'bw-pending-notif-v1';
const PENDING_NOTIF_URL = '/__bw_pending_notif__';
const PENDING_MAX_AGE_MS = 60 * 1000;
const SAME_PLACE_KM = 2;

/** Mitteilung, die jemand gerade über eine System-Mitteilung geöffnet hat */
let highlightId = null;
/** Verhindert doppeltes Öffnen bei kurz aufeinanderfolgenden Focus-/PageShow-/Bridge-Ereignissen */
let lastOpened = { key: '', at: 0 };

async function clearPendingOpen() {
  try {
    const cache = await window.caches?.open(PENDING_NOTIF_CACHE);
    await cache?.delete(PENDING_NOTIF_URL);
  } catch (_) {
    // Cache API nicht verfügbar
  }
}

async function consumePendingOpen() {
  try {
    const cache = await window.caches?.open(PENDING_NOTIF_CACHE);
    const res = await cache?.match(PENDING_NOTIF_URL);
    if (!res) return;
    await cache.delete(PENDING_NOTIF_URL);
    const data = await res.json();
    if (!data || Date.now() - Number(data.ts || 0) > PENDING_MAX_AGE_MS) return;
    await openFromNotification({
      id: data.id || null,
      type: data.type || null,
      title: data.title || null,
      body: data.body || null,
      tab: data.tab || null,
      overlay: data.overlay || null
    });
  } catch (_) {
    // Cache API nicht verfügbar oder beschädigter Eintrag
  }
}

async function renderUnreadDot() {
  const dot = byId('notif-unread-dot');
  if (dot) dot.hidden = !(await getUnreadNotificationCount());
}

function cardHtml({ id, type, title, body, data, timestamp, read }) {
  const { label, icon, className } = describeNotificationType(type);
  const target = resolveNotificationTarget(type, data);
  const placeName = data?.place?.name ? String(data.place.name) : '';
  return `<li><button type="button" class="notif-feed-card${read ? '' : ' is-unread'}${id === highlightId ? ' is-highlighted' : ''}" data-notif-id="${escapeHtml(id)}">
    <span class="notif-feed-card-header">
      <span class="notif-feed-badge ${className}"><span aria-hidden="true">${icon}</span> ${label}${read ? '' : '<span class="visually-hidden">, ungelesen</span>'}</span>
      <time class="notif-feed-time" datetime="${new Date(timestamp).toISOString()}">${escapeHtml(formatNotifRelativeTime(timestamp))}</time>
    </span>
    <span class="notif-feed-title">${escapeHtml(title)}</span>
    <span class="notif-feed-body">${escapeHtml(body)}</span>
    <span class="notif-feed-card-footer">
      <span class="notif-feed-place">${escapeHtml(placeName)}</span>
      <span class="notif-feed-cta">${escapeHtml(target.label)} <span aria-hidden="true">›</span></span>
    </span>
  </button></li>`;
}

function focusTargetSection(sectionId) {
  const target = byId(sectionId);
  if (!target) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() => {
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    target.classList.remove('is-target-highlight');
    void target.offsetWidth;
    target.classList.add('is-target-highlight');
    setTimeout(() => target.classList.remove('is-target-highlight'), 2200);
  });
}

async function switchToPlaceIfNeeded(rawPlace) {
  const place = roundNotificationPlace(rawPlace);
  if (!place || typeof window.loadLocation !== 'function') return;
  const current = state.currentLocation;
  const isDifferent = !Number.isFinite(current?.lat) || !Number.isFinite(current?.lon)
    || calculateHaversineDistanceKm(current.lat, current.lon, place.lat, place.lon) > SAME_PLACE_KM;
  if (!isDifferent) return;
  await window.loadLocation(place);
  showNotice(`Gewechselt zu ${place.name}`);
}

/** Öffnet genau die Ansicht, die diese Meldung am besten erklärt. */
export async function openNotificationDestination(entry) {
  if (!entry) return;
  const target = resolveNotificationTarget(entry.type, entry.data);
  if (entry.data?.place) await switchToPlaceIfNeeded(entry.data.place);

  if (target.modal === 'warnings') {
    const result = getCurrentWarnings();
    if (result?.warnings?.length) {
      openWarningsModal(result);
    } else {
      window.switchTab?.('tab-overview');
      showNotice(result?.status === 'ok'
        ? 'Diese amtliche Warnung ist inzwischen abgelaufen.'
        : 'Amtliche Warnungen konnten gerade nicht geladen werden.');
    }
    return;
  }

  if (target.modal === 'today') {
    window.switchTab?.('tab-overview');
    const today = getTodayDailyIndex(state.weatherData?.daily);
    if (today?.idx >= 0 && typeof window.openDayDetailModal === 'function') {
      window.openDayDetailModal(today.idx);
    }
    return;
  }

  if (target.tab === 'tab-map') {
    if (target.overlay) setMapOverlay(target.overlay);
    window.switchTab?.('tab-map');
    return;
  }

  if (target.tab && byId(target.tab)) {
    window.switchTab?.(target.tab);
    if (target.sectionId) focusTargetSection(target.sectionId);
  }
}

async function renderFeed() {
  const notifications = await getNotifications();
  const list = byId('notif-feed-list');
  if (!list) return;
  list.innerHTML = notifications.map(cardHtml).join('');
  list.hidden = !notifications.length;
  byId('notif-feed-empty').hidden = Boolean(notifications.length);
  byId('notif-feed-toolbar').hidden = !notifications.length;
  list.querySelectorAll('.notif-feed-card').forEach((/** @type {HTMLElement} */ card) => card.addEventListener('click', async () => {
    const entry = notifications.find((n) => n.id === card.dataset.notifId);
    if (!entry) return;
    await markNotificationAsRead(entry.id);
    closeFeed();
    await openNotificationDestination(entry);
  }));
  await renderUnreadDot();
}

function closeFeed() {
  closePopover(byId('notif-modal-overlay'));
}

/** @param {{ highlight?: string | null }} [options]  Kennung der angetippten Mitteilung */
export function openFeed({ highlight = null } = {}) {
  highlightId = highlight;
  renderFeed();
  openPopover(byId('notif-modal-overlay'), byId('notif-settings-btn'));
}

/**
 * Tipp auf eine System-Mitteilung:
 * Immer direkt die Mitteilungszentrale öffnen, keinen Tab im Hintergrund wechseln und den Eintrag sofort als gelesen markieren.
 */
async function openFromNotification({ id = null, type = null, title = null, body = null, tab = null, overlay = null, timestamp = null } = {}) {
  const key = `${id || ''}|${type || ''}|${title || ''}`;
  const now = Date.now();
  if (lastOpened.key === key && now - lastOpened.at < 3000) return;
  lastOpened = { key, at: now };

  const safeId = id || (type ? `bw-open-${type}-${now}` : null);
  const resolved = resolveNotificationTarget(type || '', { tab, overlay });

  // Lokal geplante iOS-Mitteilungen (z. B. tägliche Erinnerung) stehen sonst u. U. noch nicht im 24h-Feed
  if (safeId && (title || body)) {
    await saveNotification({
      id: safeId,
      type: type || 'briefing',
      title: title || 'Best Weather',
      body: body || '',
      tag: safeId,
      timestamp: Number.isFinite(Number(timestamp)) && Number(timestamp) > 0 ? Number(timestamp) : now,
      read: true,
      data: { ...resolved, timestamp: now }
    });
  } else if (safeId) {
    await markNotificationAsRead(safeId);
  }

  openFeed({ highlight: safeId });
}

export function setupFeed() {
  const onTap = (id, action) => byId(id)?.addEventListener('click', action);
  onTap('notif-settings-btn', () => openFeed());
  onTap('settings-open-notif-feed-btn', () => openFeed());
  setupPopover(byId('notif-modal-overlay'));
  onTap('notif-goto-settings-btn', () => {
    closeFeed();
    window.openSettingsSection('settings-sec-notifications');
  });
  onTap('notif-feed-mark-read-btn', markAllNotificationsAsRead);
  onTap('notif-feed-clear-btn', clearAllNotifications);
  window.addEventListener('best-weather:notif-updated', () => renderFeed());

  // Die App wurde durch Antippen einer Mitteilung gestartet
  const params = new URLSearchParams(window.location.search);
  if (params.has('openNotif')) {
    clearPendingOpen();
    openFromNotification({
      id: params.get('notifId'),
      type: params.get('type'),
      tab: params.get('tab'),
      overlay: params.get('overlay')
    });
    for (const key of ['openNotif', 'tab', 'overlay', 'notifId', 'type']) params.delete(key);
    const rest = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  } else {
    consumePendingOpen();
  }
  navigator.serviceWorker?.addEventListener('message', ({ data }) => {
    if (data?.type === 'NOTIFICATION_OPENED') {
      clearPendingOpen();
      openFromNotification({
        id: data.notifId || null,
        type: data.notifType || null,
        tab: data.tab || null,
        overlay: data.overlay || null
      });
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) consumePendingOpen();
  });
  // Auf macOS kann ein bereits sichtbares Fenster im Hintergrund liegen (`visibilitychange` feuert dann nicht)
  window.addEventListener('focus', consumePendingOpen);
  window.addEventListener('pageshow', consumePendingOpen);
  window.addEventListener('bw:openNotificationFeed', (/** @type {CustomEvent} */ e) => {
    clearPendingOpen();
    const d = e.detail || {};
    openFromNotification({
      id: d.id ?? null,
      type: d.type ?? null,
      title: d.title ?? null,
      body: d.body ?? null,
      tab: d.tab ?? null,
      overlay: d.overlay ?? null,
      timestamp: d.timestampMs ?? null
    });
  });
  renderUnreadDot();
}
