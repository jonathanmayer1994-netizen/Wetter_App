/**
 * BEST WEATHER — Gemeinsamer Stand der Mitteilungen
 *
 * Regeln und Ort für Mitteilungen, dazu im Web die Anmeldung beim Push-Dienst. Alles bleibt auf dem Gerät gespeichert.
 */

import { state } from '../../core/state.js';
import { isNativeIosApp } from '../../core/nativeBridge.js';
import { isPushRelayEnabled } from '../../core/pushRelayClient.js';
import { AlpineStorage } from '../../storage.js';

const KEYS = { config: 'bw_push_config', relay: 'bw_push_relay_meta', subscription: 'bw_push_subscription', mode: 'bw_push_location_mode', place: 'bw_push_fixed_location' };

const DEFAULT_CONFIG = {
  enabled: false,
  windAlert: true,
  windThreshold: 60,
  frostAlert: true,
  frostThreshold: 0,
  briefingAlert: true,
  briefingTime: '07:00',
  /** Jedes Gewitter laut Vorhersage, in der iOS-App auch amtliche Warnungen ab Orange */
  severeAlert: true,
  /** Nur starke Gewitter: Hagel, Böen ab 65 km/h oder Starkregen */
  hailAlert: true,
  hailThreshold: 75,
  nowcastRainAlert: true,
  pollenAlert: false,
  pollenThreshold: 2,
  pollenConsentAt: null,
  quietStart: 22,
  quietEnd: 6,
  /** 'gps': eigener Standort, 'fixed': fest gewählter Ort */
  locationMode: 'gps',
  fixedLocation: null,
  lastSyncedLocKey: null,
  lastSyncedGps: null
};

const DEFAULT_RELAY = {
  connected: false,
  lastSyncAt: 0,
  lastError: null,
  fingerprint: '',
  /** Änderung oder Löschung, die der Push-Dienst noch nicht bekommen hat */
  pendingSync: false,
  pendingDelete: false,
  features: [],
  /** Bis hierhin stehen Meldungen des Pollenalarms schon in der Liste */
  pollenFeedUntil: 0
};

export const push = {
  config: { ...DEFAULT_CONFIG },
  relay: { ...DEFAULT_RELAY },
  /** Anmeldung des Browsers für Web-Push */
  subscription: null,
  /** Erlaubnis in iOS: 'granted', 'denied' oder 'default' */
  nativePermission: 'default',
  /** Zählt jede Änderung, damit eine laufende Übertragung merkt, dass sie einen alten Stand sendet */
  revision: 0
};

const asObject = (value) => (value && typeof value === 'object' ? value : {});
const hasPosition = (place) => Number.isFinite(place?.lat) && Number.isFinite(place?.lon);

export function loadPushState() {
  push.config = { ...DEFAULT_CONFIG, ...asObject(AlpineStorage.safeGetItem(KEYS.config, null)) };
  push.config.hailThreshold = DEFAULT_CONFIG.hailThreshold; // war früher wählbar
  const mode = AlpineStorage.safeGetItem(KEYS.mode, null);
  if (mode === 'fixed' || mode === 'gps') push.config.locationMode = mode;
  const place = AlpineStorage.safeGetItem(KEYS.place, null);
  if (hasPosition(place)) push.config.fixedLocation = place;
  push.relay = { ...DEFAULT_RELAY, ...asObject(AlpineStorage.safeGetItem(KEYS.relay, null)) };
  if (!isNativeIosApp() && !push.config.pollenConsentAt) push.config.pollenAlert = false;
  push.subscription = AlpineStorage.safeGetItem(KEYS.subscription, null);
}

export function savePushState() {
  AlpineStorage.safeSetItem(KEYS.config, push.config);
  AlpineStorage.safeSetItem(KEYS.mode, push.config.locationMode);
  if (push.config.fixedLocation) AlpineStorage.safeSetItem(KEYS.place, push.config.fixedLocation);
  AlpineStorage.safeSetItem(KEYS.relay, push.relay);
  if (push.subscription) AlpineStorage.safeSetItem(KEYS.subscription, push.subscription);
  else AlpineStorage.safeRemoveItem(KEYS.subscription);
}

/** Ort, für den Mitteilungen gelten. Ohne eigenen Standort ist das der gerade geöffnete Ort. */
export function pushLocation() {
  const current = state.currentLocation;
  const describe = (place, source) => ({
    name: place.name || 'Dein Standort', lat: place.lat, lon: place.lon, elevation: Number.isFinite(place.elevation) ? place.elevation : null,
    source, updatedAt: place.updatedAt || Date.now()
  });
  if (push.config.locationMode === 'fixed') return describe(hasPosition(push.config.fixedLocation) ? push.config.fixedLocation : current, 'fixed');
  const located = [current?.isGps ? current : null, AlpineStorage.safeGetItem('best_weather_last_gps', null)].filter(hasPosition);
  const newest = located.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  return newest ? describe(newest, 'gps') : describe(current, 'fallback');
}

/** Im Web werden die Allergene an den Push-Dienst übertragen, dafür ist eine Einwilligung nötig. */
export const isPollenAlarmActive = () => Boolean(push.config.pollenAlert && state.pollenProfile.enabled && (isNativeIosApp() || push.config.pollenConsentAt));

/** Kommen Mitteilungen auch an, wenn die App geschlossen ist? */
export const isDeliveryReady = () => isNativeIosApp() || (push.relay.connected && isPushRelayEnabled());
