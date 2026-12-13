/**
 * BEST WEATHER — Networks & Data Transparency Feature Module (Task 1a)
 * Manages meteorological data source cards, dynamic geo-routing badges,
 * and category quick-navigation anchors.
 */

import { state } from '../core/state.js';

/**
 * Updates geo-routing borders and status badge based on current latitude and longitude
 */
export function updateGeoRoutingNetworks() {
  if (!state.currentLocation) return;
  const lat = state.currentLocation.lat;
  const lon = state.currentLocation.lon;

  const netDwd = document.getElementById('net-dwd');
  const netLawis = document.getElementById('net-lawis');
  const netSuedtirol = document.getElementById('net-suedtirol');
  const netSlf = document.getElementById('net-slf');
  const routingBadge = document.getElementById('active-routing-badge');

  [netDwd, netLawis, netSuedtirol, netSlf].forEach(n => {
    if (n) n.style.borderColor = 'rgba(255, 255, 255, 0.08)';
  });

  const activeNet = state.microData?.biasCorrection?.stationNetwork;
  const activeStation = state.microData?.biasCorrection?.stationName;
  const isSyntheticRef = Boolean(state.actualVerification?.groundTruthStation?.isSynthetic);
  const modeLabel = isSyntheticRef ? 'Modell-Fallback' : 'aktiv';

  const country = String(state.currentLocation.country || '').toLowerCase();
  if (activeNet === 'LAWIS') {
    if (netLawis) netLawis.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = `Geo-Routing: LAWIS (${activeStation || 'Alpen-Messnetz'}) ${modeLabel}`;
  } else if (activeNet === 'Südtirol Open Data') {
    if (netSuedtirol) netSuedtirol.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = `Geo-Routing: Open Data Hub Südtirol (${activeStation || 'Dolomiten'}) ${modeLabel}`;
  } else if (activeNet === 'MeteoSwiss') {
    if (netSlf) netSlf.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = `Geo-Routing: ICON-CH / SLF (${activeStation || 'Schweiz'}) ${modeLabel}`;
  } else if (activeNet === 'Météo-France') {
    if (netSlf) netSlf.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = `Geo-Routing: Météo-France (${activeStation || 'Frankreich'}) ${modeLabel}`;
  } else if (activeNet === 'ZAMG') {
    if (netLawis) netLawis.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = `Geo-Routing: ZAMG GeoSphere Austria (${activeStation || 'Österreich'}) ${modeLabel}`;
  } else if (country.includes('schweiz') || country.includes('switzerland') || (lat >= 45.8 && lat <= 47.82 && lon >= 5.95 && lon < 9.55) || (lat >= 46.15 && lat <= 46.9 && lon >= 9.55 && lon <= 10.48)) {
    if (netSlf) netSlf.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = 'Geo-Routing: SLF IMIS Schweiz aktiv';
  } else if (country.includes('ital') || (lat >= 46.2 && lat < 47.06 && lon >= 10.45 && lon <= 12.5)) {
    if (netSuedtirol) netSuedtirol.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = 'Geo-Routing: Open Data Hub Südtirol aktiv';
  } else if (country.includes('österreich') || country.includes('austria') || (lat >= 46.4 && lat <= 48.9 && lon >= 9.55 && lon <= 17.16 && (lat < 47.42 || lon > 11.4))) {
    if (netLawis) netLawis.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = 'Geo-Routing: LAWIS / GeoSphere Austria aktiv';
  } else if (lat >= 47.25 && lat <= 47.75 && lon >= 9.9 && lon <= 13.85) {
    if (netLawis) netLawis.style.borderColor = 'var(--ios-cyan)';
    if (netDwd) netDwd.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = 'Geo-Routing: LAWIS Bayern + DWD aktiv';
  } else {
    if (netDwd) netDwd.style.borderColor = 'var(--ios-cyan)';
    if (routingBadge) routingBadge.innerText = activeStation ? `Geo-Routing: DWD (${activeStation}) aktiv` : 'Geo-Routing: DWD MOSMIX & Open-Meteo aktiv';
  }
}

/**
 * Smooth scrolling and active-highlighting for Tab 5 sources quick navigation
 */
export function setupSourcesQuickNav() {
  document.querySelectorAll('.sources-nav-btn').forEach(btn => {
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = btn.getAttribute('href')?.replace('#', '');
      if (!targetId) return;
      const targetElem = document.getElementById(targetId);
      if (targetElem) {
        document.querySelectorAll('.sources-nav-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        targetElem.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
}
