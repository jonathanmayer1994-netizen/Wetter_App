/**
 * BEST WEATHER — Abgleich mit der Tab-Leiste der iOS-App
 *
 * In der iOS-App zeichnet Swift die Leiste am unteren Rand (NativeTabShell.swift). Von hier bekommt sie den offenen Tab,
 * die Warnpunkte, das gewählte Design und ob sie verschwinden soll, weil Karte oder Tischuhr den ganzen Bildschirm brauchen.
 */

import { AlpineStorage } from '../../storage.js';
import { isNativeMacApp } from '../nativeBridge.js';
import { IS_IOS_TARGET } from '../platformFeatures.js';
import { state } from '../state.js';

const MAP_FULLSCREEN = ['mobile-map-fullscreen-active', 'sports-map-fullscreen-active'];
const DOT_IDS = ['tab-dot-mountain', 'tab-dot-sports'];
let lastSent = '';

const nativeHandler = () => (IS_IOS_TARGET ? window.webkit?.messageHandlers?.bestWeatherNative : null);
const hasWarning = (tab) => document.getElementById(`tab-dot-${tab}`)?.hidden === false;

function isBarHidden() {
  const { deviceProfile, tabletopDismissed } = document.documentElement.dataset;
  const showsClock = ['duo-tabletop', 'duo-tent'].includes(deviceProfile) && tabletopDismissed !== '1';
  return showsClock || MAP_FULLSCREEN.some((name) => document.body.classList.contains(name));
}

/** Schickt den Stand an die Leiste, wenn sich etwas geändert hat. */
export function pushNativeNavState() {
  const handler = nativeHandler();
  if (!handler) return;
  const message = {
    action: 'syncNavState',
    activeTab: state.activeTab,
    mountainWarn: hasWarning('mountain'),
    sportsWarn: hasWarning('sports'),
    chromeHidden: isBarHidden(),
    theme: AlpineStorage.safeGetItem('best_weather_theme', 'dark')
  };
  const text = JSON.stringify(message);
  if (text === lastSent) return;
  lastSent = text;
  handler.postMessage(message);
}

export function initNativeNavSync() {
  if (!nativeHandler()) return;
  // Auf dem Mac zeigt die App die integrierte Kopfzeile statt der unteren Kapsel (NativeTabShell.swift)
  if (!isNativeMacApp()) document.documentElement.classList.add('is-ios-native-nav');
  const observer = new MutationObserver(pushNativeNavState);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-device-profile', 'data-tabletop-dismissed'] });
  for (const id of DOT_IDS) observer.observe(document.getElementById(id), { attributes: true, attributeFilter: ['hidden'] });
  window.addEventListener('bw:theme', pushNativeNavState);
  pushNativeNavState();
}
