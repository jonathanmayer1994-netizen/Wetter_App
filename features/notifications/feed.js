/**
 * BEST WEATHER — Liste der Mitteilungen der letzten 24 Stunden
 */

import { escapeHtml } from '../../core/domUtils.js';
import { ModalManager } from '../../core/modalManager.js';
import {
  clearAllNotifications, describeNotificationType, formatNotifRelativeTime, getNotifications, getUnreadNotificationCount,
  markAllNotificationsAsRead, markNotificationAsRead
} from '../notification-store.js';

const byId = (id) => document.getElementById(id);
const PENDING_NOTIF_CACHE = 'bw-pending-notif-v1';
const PENDING_NOTIF_URL = '/__bw_pending_notif__';
const PENDING_MAX_AGE_MS = 60 * 1000;
/** Mitteilung, die jemand gerade angetippt hat */
let highlightId = null;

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
    openFromNotification({ tab: data.tab, id: data.id || null });
  } catch (_) {
    // Cache API nicht verfügbar oder beschädigter Eintrag
  }
}

async function renderUnreadDot() {
  byId('notif-unread-dot').hidden = !(await getUnreadNotificationCount());
}

function cardHtml({ id, type, title, body, timestamp, read }) {
  const { label, icon, className } = describeNotificationType(type);
  return `<li><button type="button" class="notif-feed-card${read ? '' : ' is-unread'}${id === highlightId ? ' is-highlighted' : ''}" data-notif-id="${escapeHtml(id)}">
    <span class="notif-feed-card-header">
      <span class="notif-feed-badge ${className}"><span aria-hidden="true">${icon}</span> ${label}${read ? '' : '<span class="visually-hidden">, ungelesen</span>'}</span>
      <time class="notif-feed-time" datetime="${new Date(timestamp).toISOString()}">${escapeHtml(formatNotifRelativeTime(timestamp))}</time>
    </span>
    <span class="notif-feed-title">${escapeHtml(title)}</span>
    <span class="notif-feed-body">${escapeHtml(body)}</span>
  </button></li>`;
}

async function renderFeed() {
  const notifications = await getNotifications();
  const list = byId('notif-feed-list');
  list.innerHTML = notifications.map(cardHtml).join('');
  list.hidden = !notifications.length;
  byId('notif-feed-empty').hidden = Boolean(notifications.length);
  byId('notif-feed-toolbar').hidden = !notifications.length;
  list.querySelectorAll('.notif-feed-card').forEach((/** @type {HTMLElement} */ card) => card.addEventListener('click', async () => {
    const { id, data } = notifications.find((n) => n.id === card.dataset.notifId);
    await markNotificationAsRead(id);
    closeFeed();
    if (byId(data?.tab)) window.switchTab(data.tab);
  }));
  await renderUnreadDot();
}

function closeFeed() {
  highlightId = null;
  const dialog = byId('notif-modal-overlay');
  dialog.style.display = 'none';
  ModalManager.close(dialog);
}

/** @param {{ highlight?: string | null }} [options]  Kennung der angetippten Mitteilung */
export function openFeed({ highlight = null } = {}) {
  highlightId = highlight;
  renderFeed();
  const dialog = byId('notif-modal-overlay');
  dialog.style.display = 'flex';
  ModalManager.open(dialog, { onClose: closeFeed });
}

/** Mitteilung angetippt: zugehörigen Bereich zeigen und die Liste öffnen. */
function openFromNotification({ tab, id }) {
  if (tab && byId(tab)) window.switchTab(tab);
  openFeed({ highlight: id });
}

export function setupFeed() {
  const onTap = (id, action) => byId(id).addEventListener('click', action);
  onTap('notif-settings-btn', () => openFeed());
  onTap('settings-open-notif-feed-btn', () => openFeed());
  onTap('notif-modal-close', closeFeed);
  onTap('notif-goto-settings-btn', () => {
    closeFeed();
    window.openSettingsSection('settings-sec-notifications');
  });
  onTap('notif-feed-mark-read-btn', markAllNotificationsAsRead);
  onTap('notif-feed-clear-btn', clearAllNotifications);
  byId('notif-modal-overlay').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeFeed(); });
  window.addEventListener('best-weather:notif-updated', () => renderFeed());

  // Die App wurde durch Antippen einer Mitteilung gestartet
  const params = new URLSearchParams(window.location.search);
  if (params.has('openNotif')) {
    clearPendingOpen();
    openFromNotification({ tab: params.get('tab'), id: params.get('notifId') });
    for (const key of ['openNotif', 'tab', 'overlay', 'notifId']) params.delete(key);
    const rest = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  } else {
    consumePendingOpen();
  }
  navigator.serviceWorker?.addEventListener('message', ({ data }) => {
    if (data?.type === 'NOTIFICATION_OPENED') {
      clearPendingOpen();
      openFromNotification({ tab: data.tab, id: data.notifId });
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) consumePendingOpen();
  });
  window.addEventListener('pageshow', consumePendingOpen);
  window.addEventListener('bw:openNotificationFeed', (/** @type {CustomEvent} */ e) => {
    clearPendingOpen();
    openFromNotification({ tab: e.detail?.tab, id: e.detail?.id ?? null });
  });
  renderUnreadDot();
}
