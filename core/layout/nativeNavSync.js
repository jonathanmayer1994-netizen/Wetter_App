/**
 * BEST WEATHER — Native iOS Liquid-Glass TabView Synchronization Bridge
 * Active ONLY inside BestWeather-iOS (when WKWebView provides `bestWeatherNative` handler).
 * The public Web-PWA is 100% untouched.
 */

import { IS_IOS_TARGET } from '../platformFeatures.js';
import { state } from '../state.js';
import { dispatcher, ACTIONS } from '../dispatcher.js';

let _initialized = false;
let _lastPayloadJson = '';

function isWarnDotVisible(id) {
  const el = document.getElementById(id);
  if (!el) return false;
  return el.classList.contains('is-visible') ||
    el.classList.contains('visible') ||
    el.classList.contains('active') ||
    getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity || '1') > 0.05 && el.offsetWidth > 0;
}

function isChromeHidden() {
  const body = document.body;
  const root = document.documentElement;
  if (!body || !root) return false;
  const profile = root.dataset.deviceProfile;
  const tabletopActive = (profile === 'duo-tabletop' || profile === 'duo-tent') && root.dataset.tabletopDismissed !== '1';
  return (
    body.classList.contains('mobile-map-fullscreen-active') ||
    body.classList.contains('sports-map-fullscreen-active') ||
    tabletopActive
  );
}

export function pushNativeNavState() {
  if (!IS_IOS_TARGET || typeof window === 'undefined') return;
  const handler = window.webkit?.messageHandlers?.bestWeatherNative;
  if (!handler || typeof handler.postMessage !== 'function') return;

  const payload = {
    action: 'syncNavState',
    activeTab: state.activeTab || 'tab-overview',
    mountainWarn: isWarnDotVisible('tab-dot-mountain') || isWarnDotVisible('mbn-dot-mountain'),
    sportsWarn: isWarnDotVisible('tab-dot-sports') || isWarnDotVisible('mbn-dot-sports'),
    chromeHidden: isChromeHidden(),
  };
  const json = JSON.stringify(payload);
  if (json === _lastPayloadJson) return;
  _lastPayloadJson = json;
  try {
    handler.postMessage(payload);
  } catch {
    // Ignore transient WKWebView lifecycle teardown errors
  }
}

export function initNativeNavSync() {
  if (_initialized || typeof window === 'undefined') return;
  const handler = window.webkit?.messageHandlers?.bestWeatherNative;
  if (!IS_IOS_TARGET || !handler) return;

  _initialized = true;
  document.documentElement.classList.add('is-ios-native-nav');

  // Keep native SwiftUI TabView selection synced on programmatic switches
  dispatcher.on(ACTIONS.TAB_SWITCH, () => pushNativeNavState());
  dispatcher.on(ACTIONS.WEATHER_UPDATED, () => setTimeout(pushNativeNavState, 50));

  // Track fullscreen map / tabletop / warning-dot changes
  let rafId = 0;
  const schedule = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      pushNativeNavState();
    });
  };

  if (typeof MutationObserver !== 'undefined') {
    const bodyObs = new MutationObserver(schedule);
    bodyObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const rootObs = new MutationObserver(schedule);
    rootObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-device-profile', 'data-tabletop-dismissed'] });
    for (const id of ['tab-dot-mountain', 'mbn-dot-mountain', 'tab-dot-sports', 'mbn-dot-sports']) {
      const dot = document.getElementById(id);
      if (dot) bodyObs.observe(dot, { attributes: true, attributeFilter: ['class', 'style'] });
    }
  }

  pushNativeNavState();
}
