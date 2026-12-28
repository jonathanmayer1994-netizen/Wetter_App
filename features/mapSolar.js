/**
 * BEST WEATHER — Tag und Nacht auf der Karte
 * Weit herausgezoomt liegt die Nachtseite der Erde im Schatten, nah herangezoomt wird die Karte mit der Dämmerung dunkler.
 */

import { getSolarPosition, getTerminatorPolygon } from '../core/solarEngine.js';
import { state } from '../core/state.js';
import { AlpineStorage } from '../storage.js';

const STORAGE_KEY = 'best_weather_solar_transition';
const NIGHT = '6, 12, 26';
/** So oft wandert die Schattengrenze beim Abspielen weiter. */
const SHADOW_STEP_MS = 2 * 60 * 1000;

const share = (value) => Math.max(0, Math.min(1, value));
const isOn = () => state.map.solarTransitionEnabled !== false;
const hasDarkBase = () => state.map.activeBase === 'osm-dark';

/** Tageslicht von 1 (Sonne mehr als 6° hoch) bis 0 (8° unter dem Horizont). */
function daylight(altitude) {
  const x = share((altitude + 8) / 14);
  return x * x * (3 - 2 * x);
}
/** Morgen- und Abendrot, am stärksten bei Sonnenauf- und -untergang. */
const redness = (altitude) => Math.exp(-0.5 * ((altitude - 0.5) / 3.5) ** 2);

let nightSide = null;
let shade = null;
let shadowMs = 0;
let shownMs = Date.now();
let wasDark = null;
let onDarkChange = () => {};

function altitudeAtCenter(ms) {
  const { lat, lng } = state.map.instance?.getCenter() || { lat: state.currentLocation.lat, lng: state.currentLocation.lon };
  return getSolarPosition(ms, lat, lng).altitude;
}

/** Ob Zeichnungen auf der Karte helle Farben brauchen: dunkler Hintergrund oder Nacht. */
export const isMapCurrentlyDark = (ms = shownMs) => hasDarkBase() || (isOn() && daylight(altitudeAtCenter(ms)) < 0.5);

/** Stellt das Licht der Karte auf einen Zeitpunkt der Zeitleiste ein. */
export function updateMapSolarTransition(ms = shownMs) {
  shownMs = ms;
  const map = state.map.instance;
  if (!map || !shade) return;
  const altitude = altitudeAtCenter(ms);
  const light = isOn() ? daylight(altitude) : 1;
  const zoom = map.getZoom();
  const near = isOn() ? share((zoom - 5) / 2.5) : 1;
  const far = isOn() ? share((8 - zoom) / 2) : 0;

  if (far > 0 && Math.abs(ms - shadowMs) >= SHADOW_STEP_MS) {
    shadowMs = ms;
    nightSide.setLatLngs(getTerminatorPolygon(ms, 4));
  }
  nightSide.setStyle({ fillOpacity: 0.6 * far, opacity: 0.7 * far });

  const dark = `rgba(${NIGHT}, ${((1 - light) * 0.68 * near).toFixed(3)})`;
  const red = isOn() ? redness(altitude) * 0.26 * near : 0;
  shade.style.background = red > 0.03 ? `radial-gradient(ellipse at 50% 50%, rgba(245, 140, 40, ${red.toFixed(3)}) 0%, ${dark} 75%)` : dark;

  const [brightness, contrast] = hasDarkBase()
    ? [0.62 + 0.5 * light * near, 1.14 - 0.09 * light * near]
    : [1 - 0.4 * (1 - light) * near, 1 + 0.15 * (1 - light) * near];
  map.getPane('tilePane').style.filter = `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)})`;

  const isDark = isMapCurrentlyDark(ms);
  if (isDark !== wasDark) onDarkChange();
  wasDark = isDark;
}

/** @param {any} map @param {() => void} onChange wird gerufen, wenn die Karte von hell auf dunkel wechselt oder umgekehrt */
export function initMapSolarTransition(map, onChange) {
  onDarkChange = onChange;
  const pane = map.createPane('solarLightingPane');
  Object.assign(pane.style, { zIndex: '250', pointerEvents: 'none' });
  nightSide = L.polygon([], {
    pane: 'solarLightingPane', color: '#f59e0b', weight: 1.8, opacity: 0, dashArray: '4 3', fillColor: `rgb(${NIGHT})`, fillOpacity: 0,
    smoothFactor: 1.5, interactive: false
  }).addTo(map);
  shade = pane.appendChild(document.createElement('div'));
  shade.style.position = 'absolute';
  const cover = () => {
    const { x, y } = map.getSize();
    Object.assign(shade.style, { width: `${x}px`, height: `${y}px` });
    L.DomUtil.setPosition(shade, map.containerPointToLayerPoint([0, 0]));
  };
  map.on('move resize zoom', cover);
  map.on('moveend', () => updateMapSolarTransition());
  cover();

  const toggle = /** @type {HTMLInputElement | null} */ (document.getElementById('map-solar-toggle-btn'));
  if (toggle) toggle.checked = isOn();
  toggle?.addEventListener('change', () => {
    state.map.solarTransitionEnabled = toggle.checked;
    AlpineStorage.safeSetItem(STORAGE_KEY, toggle.checked);
    updateMapSolarTransition();
    onDarkChange();
  });
}
