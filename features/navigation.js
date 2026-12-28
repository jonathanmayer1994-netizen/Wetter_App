/**
 * BEST WEATHER — Wechsel zwischen den Tabs
 *
 * Jeder Tab merkt sich seine Leseposition und lädt beim Öffnen nach, was nur er braucht.
 */

import { pushNativeNavState } from '../core/layout/nativeNavSync.js';
import { state } from '../core/state.js';
import { openDetailsTab } from './details.js';
import { leaveMap, openMap, openSportsTab } from './lazyTabs.js';
import { openSourcesTab } from './networks.js';
import { openSettingsTab } from './settings.js';

const byId = (id) => document.getElementById(id);
const ON_OPEN = { 'tab-mountain': openDetailsTab, 'tab-sports': openSportsTab, 'tab-map': openMap, 'tab-settings': openSettingsTab, 'tab-networks': openSourcesTab };
const SCROLL_ROWS = '.hourly-scroll-container, .favorites-tabs-strip, .settings-quick-nav, .hour-row';

/** Leseposition je Tab: Höhe der Seite und Stand der waagrechten Listen */
const positions = new Map();
const smooth = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');

const scrollPage = (top, /** @type {ScrollBehavior} */ behavior = 'instant') => window.scrollTo({ top, left: 0, behavior });

function savePosition(tabId) {
  const rows = [...document.querySelectorAll(`#${tabId} :is(${SCROLL_ROWS})`)].filter((el) => el.scrollLeft > 0).map((el) => ({ el, left: el.scrollLeft }));
  positions.set(tabId, { top: window.scrollY, rows });
}

function restorePosition(tabId) {
  const { top = 0, rows = [] } = positions.get(tabId) || {};
  const apply = () => {
    if (state.activeTab !== tabId) return;
    scrollPage(top);
    rows.forEach(({ el, left }) => { el.scrollLeft = left; });
  };
  apply();
  requestAnimationFrame(apply);
}

/** Ein neuer Ort beginnt oben. */
export const forgetScrollPositions = () => positions.clear();

/**
 * @param {string} tabId
 * @param {{ fromTabTap?: boolean, skipScrollRestore?: boolean }} [options]
 */
export function switchTab(tabId, { fromTabTap = false, skipScrollRestore = false } = {}) {
  const previous = state.activeTab;
  if (previous === tabId) {
    // Wie in iOS üblich führt ein zweiter Tipp nach oben
    if (fromTabTap && tabId !== 'tab-map') scrollPage(0, smooth());
    return;
  }
  if (previous === 'tab-map') {
    leaveMap();
  } else {
    savePosition(previous);
    state.previousTab = previous;
  }
  state.activeTab = tabId;
  document.querySelectorAll('.tab-btn, .mbn-btn').forEach((/** @type {HTMLElement} */ button) => {
    const isCurrent = button.dataset.tab === tabId;
    button.classList.toggle('active', isCurrent);
    if (isCurrent) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('.tab-pane').forEach((pane) => pane.classList.toggle('active', pane.id === tabId));
  if (tabId !== 'tab-map' && !skipScrollRestore) restorePosition(tabId);
  ON_OPEN[tabId]?.();
  pushNativeNavState();
}

export function openSettingsSection(sectionId = 'settings-sec-display', { instant = false } = {}) {
  switchTab('tab-settings', { skipScrollRestore: true });
  document.querySelectorAll('.settings-jump-pill').forEach((/** @type {HTMLElement} */ pill) => pill.classList.toggle('is-active', pill.dataset.settingsTarget === sectionId));
  const scroll = () => {
    if (state.activeTab === 'tab-settings') byId(sectionId)?.scrollIntoView({ behavior: instant ? 'instant' : smooth(), block: 'start' });
  };
  requestAnimationFrame(scroll);
  // Direkt nach dem Start verschiebt sich das Layout noch
  if (instant) setTimeout(scroll, 90);
}

export function setupNavigation() {
  document.querySelectorAll('.tab-btn, .mbn-btn').forEach((/** @type {HTMLElement} */ button) => {
    button.addEventListener('click', () => switchTab(button.dataset.tab, { fromTabTap: true }));
  });
  document.querySelectorAll('.settings-jump-pill[data-settings-target]').forEach((/** @type {HTMLElement} */ pill) => {
    pill.addEventListener('click', () => openSettingsSection(pill.dataset.settingsTarget));
  });
  byId('settings-open-networks-btn')?.addEventListener('click', () => switchTab('tab-networks'));
  document.querySelector('.nav-brand')?.addEventListener('click', () => scrollPage(0, smooth()));
}
