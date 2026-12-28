/** BEST WEATHER — Details: Luftdruck, Wind und UV-Index als Messuhren */

import { finite, describeUv, formatNumber, formatPressure } from '../../core/metrics.js';
import { state } from '../../core/state.js';

/** Bogen von 280 Grad; `share` füllt ihn von links. */
function gaugeHtml({ value, unit, share, color }) {
  const length = finite(share) ? Math.max(3, Math.min(100, share * 100)) : 0;
  return `
    <svg class="gc-gauge-svg" viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r="22" stroke-dasharray="100 128.6" pathLength="128.6" transform="rotate(130 28 28)"/>
      ${length ? `<circle style="stroke:${color}" cx="28" cy="28" r="22" stroke-dasharray="${length.toFixed(1)} 128.6" pathLength="128.6" transform="rotate(130 28 28)"/>` : ''}
    </svg>
    <span class="gc-gauge-value"><strong>${value}</strong><small>${unit}</small></span>`;
}

export function renderGauges() {
  const current = state.weatherData.current;
  const { pressure_msl: pressure, wind_speed_10m: wind, wind_gusts_10m: gusts } = current;
  const uv = describeUv(current.uv_index);
  const gauges = {
    pressure: { value: formatPressure(pressure), unit: 'hPa', share: finite(pressure) ? (pressure - 980) / 60 : null, color: 'var(--ic-mint)', sub: 'auf Meereshöhe' },
    wind: { value: formatNumber(wind), unit: 'km/h', share: finite(wind) ? wind / 70 : null, color: 'var(--ic-ice)', sub: finite(gusts) ? `Böen ${formatNumber(gusts)}` : '' },
    uv: { value: uv ? String(uv.uv) : '–', unit: '', share: uv ? uv.uv / 11 : null, color: uv?.color, sub: uv?.label || '' }
  };
  for (const [id, gauge] of Object.entries(gauges)) {
    const dial = document.getElementById(`gc-gauge-${id}`);
    if (dial) dial.innerHTML = gaugeHtml(gauge);
    const sub = document.getElementById(`gc-gauge-${id}-sub`);
    if (sub) sub.textContent = gauge.sub;
  }
}
