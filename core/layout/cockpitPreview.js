/**
 * BEST WEATHER — Glacier Cockpit Design Layer (Default Production UI)
 * Activates the unified Liquid Glass Glacier Cockpit layout, live circular SVG gauges
 * on Wetter Details, and the I2 Duotone Glass icon engine across the entire app.
 */

import { state } from '../state.js';
import { startI2IconEngine } from '../uiIcons.js';
import { closestTimeIndex } from '../timeUtils.js';

function resolveDesignMode() {
  if (typeof window === 'undefined') return 'cockpit';
  const params = new URLSearchParams(window.location.search || '');
  return params.get('design') === 'default' ? 'default' : 'cockpit';
}

function buildGaugeSvg(val, sub, pct, color) {
  const clamped = Math.max(0.05, Math.min(1, Number.isFinite(pct) ? pct : 0.25));
  const arcLen = (100 * clamped).toFixed(1);
  return `
    <svg class="gc-gauge-svg" viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r="20" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="4.5" stroke-dasharray="100 126" transform="rotate(140 28 28)" stroke-linecap="round"/>
      <circle cx="28" cy="28" r="20" fill="none" stroke="${color}" stroke-width="4.5" stroke-dasharray="${arcLen} 126" transform="rotate(140 28 28)" stroke-linecap="round"/>
      <text x="28" y="29" fill="#f8fafc" font-size="11" font-weight="700" text-anchor="middle">${val}</text>
      <text x="28" y="38.5" fill="rgba(255,255,255,0.58)" font-size="6.1" text-anchor="middle">${sub}</text>
    </svg>
  `;
}

export function updateCockpitWidgets() {
  if (document.documentElement.dataset.design !== 'cockpit') return;

  const w = state.weatherData;
  const cur = w?.current;

  const gaugePressure = document.getElementById('gc-gauge-pressure');
  const gaugeWind = document.getElementById('gc-gauge-wind');
  const gaugeUv = document.getElementById('gc-gauge-uv');
  const h = w?.hourly;
  const hourIdx = h?.time?.length ? closestTimeIndex(h.time, w.utc_offset_seconds) : 0;
  if (gaugePressure && gaugeWind && gaugeUv && (cur || h)) {
    const p = Number(cur?.pressure_msl ?? cur?.surface_pressure ?? h?.pressure_msl?.[hourIdx] ?? h?.surface_pressure?.[hourIdx] ?? 1013);
    const wind = Number(cur?.wind_speed_10m ?? h?.wind_speed_10m?.[hourIdx] ?? 0);
    const gusts = Number(cur?.wind_gusts_10m ?? h?.wind_gusts_10m?.[hourIdx] ?? wind);
    const uvIdx = Number(cur?.uv_index ?? h?.uv_index?.[hourIdx] ?? 0);
    const pPct = (p - 980) / 60;
    const wPct = wind / 70;
    const uPct = uvIdx / 11;
    const uvLbl = uvIdx >= 8 ? 'Sehr hoch' : uvIdx >= 6 ? 'Hoch' : uvIdx >= 3 ? 'Mäßig' : 'Niedrig';
    gaugePressure.innerHTML = buildGaugeSvg(Math.round(p), 'hPa', pPct, '#6ee7a0');
    gaugeWind.innerHTML = buildGaugeSvg(Math.round(wind), `Böen ${Math.round(gusts)}`, wPct, '#7dd3fc');
    gaugeUv.innerHTML = buildGaugeSvg(Math.round(uvIdx), uvLbl, uPct, '#fde68a');
  }
}

function mountDetailsGauges() {
  const tab = document.getElementById('tab-mountain');
  if (!tab || tab.querySelector('.gc-gauges-card')) return;

  const card = document.createElement('section');
  card.className = 'gc-gauges-card';
  card.setAttribute('aria-label', 'Aktuelle Werte');
  card.innerHTML = `
    <div class="gc-gauges-head">
      <span>Aktuelle Werte</span>
      <span style="color:#7dd3fc;">Messung &amp; Modell</span>
    </div>
    <div class="gc-gauges-grid">
      <div class="gc-gauge-item">
        <div id="gc-gauge-pressure">${buildGaugeSvg('—', 'hPa', 0.5, '#6ee7a0')}</div>
        <span class="gc-gauge-lbl">Luftdruck</span>
      </div>
      <div class="gc-gauge-item">
        <div id="gc-gauge-wind">${buildGaugeSvg('—', 'km/h', 0.3, '#7dd3fc')}</div>
        <span class="gc-gauge-lbl">Wind</span>
      </div>
      <div class="gc-gauge-item">
        <div id="gc-gauge-uv">${buildGaugeSvg('—', 'UV', 0.15, '#fde68a')}</div>
        <span class="gc-gauge-lbl">UV-Index</span>
      </div>
    </div>
  `;
  tab.insertBefore(card, tab.firstChild);
}

export function initCockpitPreview() {
  const mode = resolveDesignMode();
  if (mode !== 'cockpit') {
    delete document.documentElement.dataset.design;
    return;
  }

  document.documentElement.dataset.design = 'cockpit';
  mountDetailsGauges();
  updateCockpitWidgets();
  startI2IconEngine();

  // Keep live SVG gauges synced as weather data refreshes & on tab switches
  document.addEventListener('click', (e) => {
    if (e.target && e.target.closest?.('.mbn-btn, .tab-btn')) {
      window.setTimeout(updateCockpitWidgets, 60);
    }
  });
  window.setTimeout(updateCockpitWidgets, 400);
  window.setInterval(updateCockpitWidgets, 1200);
}
