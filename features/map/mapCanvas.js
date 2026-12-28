/**
 * BEST WEATHER — Zeichenfläche der Karte
 * Eine Leinwand in der Ebene der Karte; welche Fläche darauf erscheint, bestimmt die gewählte Wetterebene.
 */

import { state } from '../../core/state.js';
import { isMapCurrentlyDark } from '../mapSolar.js';
import { drawClouds, drawPollen, drawPressure, drawStormEnergy, drawTemperature } from './fieldLayers.js';
import { createMercatorViewport, latLonToViewportPx } from './mapMercator.js';
import { mapBounds, modelField, precipMoments } from './mapWeather.js';
import { PollenGrid, pollenAt } from './pollenGrid.js';
import { drawPrecipitation } from './precipLayer.js';
import { drawWindArrows, isWindRunning, startWind, stopWind, updateWind } from './windLayer.js';

export const WeatherCanvasEngine = {
  activeOverlay: 'precip',
  /** Ausschnitt und Farbschema der laufenden Windbewegung */
  windView: '',

  /** Legt die Leinwand genau über den sichtbaren Ausschnitt. */
  ensureCanvas() {
    const canvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById('wind-flow-canvas'));
    const map = state.map.instance;
    if (!canvas || !map) return null;
    const pane = map.getPanes().overlayPane;
    if (canvas.parentElement !== pane) pane.appendChild(canvas);
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));

    const { x: width, y: height } = map.getSize();
    if (width < 1 || height < 1) return null;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.display = 'block';
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      Object.assign(canvas, { width: Math.round(width * scale), height: Math.round(height * scale) });
      Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const center = map.getCenter();
    return { ctx, vp: createMercatorViewport(center.lat, center.lng, map.getZoom(), width, height) };
  },

  stopAnimation({ hideCanvas = false } = {}) {
    stopWind();
    const canvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById('wind-flow-canvas'));
    if (!canvas) return;
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    if (hideCanvas) canvas.style.display = 'none';
  },

  /**
   * @param {NonNullable<ReturnType<typeof import('./mapTimeline.js').getInterpolatedRadarSpec>>} spec
   * @param {string} overlay
   * @param {{ isFast?: boolean }} [options] isFast: grobes Bild beim Ziehen und Abspielen
   */
  render(spec, overlay, { isFast = false } = {}) {
    const surface = this.ensureCanvas();
    if (!surface) return;
    const { ctx, vp } = surface;
    const ms = spec.frame.timestampMs;
    const isDark = isMapCurrentlyDark(ms);
    this.activeOverlay = overlay;

    if (overlay === 'wind') {
      const view = [vp.originX, vp.originY, vp.zoom, vp.width, vp.height, isDark].join();
      // Ändert sich nur der Zeitpunkt, laufen die Striche weiter
      if (isWindRunning() && view === this.windView) updateWind(vp, modelField(ms));
      else startWind(ctx, vp, modelField(ms), isDark, () => this.activeOverlay === 'wind' && state.activeTab === 'tab-map' && !document.hidden);
      this.windView = view;
      return;
    }
    stopWind();

    if (overlay === 'precip') {
      const { precipPhaseEnabled, showStratusOverlay } = state.map;
      drawPrecipitation(ctx, vp, { ...precipMoments(spec), isDark, showPhase: precipPhaseEnabled !== false, showFog: showStratusOverlay !== false, isFast });
      return;
    }
    ctx.clearRect(0, 0, vp.width, vp.height);
    const field = modelField(ms);
    if (overlay === 'pollen') {
      this.renderPollen(ctx, vp, ms, field, isFast);
      return;
    }
    if (!field) return;
    const options = { field, isDark, isFast };
    if (overlay === 'temp') drawTemperature(ctx, vp, options);
    else if (overlay === 'clouds') drawClouds(ctx, vp, options);
    else if (overlay === 'pressure') drawPressure(ctx, vp, options, (lat, lon) => latLonToViewportPx(vp, lat, lon));
    else if (overlay === 'lightning') drawStormEnergy(ctx, vp, options);
  },

  /** Pollenbelastung und, wo Pollen fliegen, der Wind dazu. */
  renderPollen(ctx, vp, ms, field, isFast) {
    if (!state.pollenProfile.enabled) return;
    const pollenField = PollenGrid.fieldAt(ms, mapBounds());
    if (!pollenField) return;
    const mode = state.map.pollenFilter || 'personal';
    const profile = state.pollenProfile;
    drawPollen(ctx, vp, { pollenField, mode, profile, isFast });
    if (isFast) return;
    const hasPollen = (lat, lon) => (pollenAt(pollenField, lat, lon, mode, profile)?.[0]?.level ?? 0) >= 1;
    drawWindArrows(ctx, vp, field, { spacing: 72, colorOf: (_speed, lat, lon) => (hasPollen(lat, lon) ? 'rgba(255, 255, 255, 0.7)' : null) });
  }
};
