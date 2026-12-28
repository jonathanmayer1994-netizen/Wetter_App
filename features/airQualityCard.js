/**
 * BEST WEATHER — Karte „Luft und Pollen“
 * Luftqualität und Pollenflug des Copernicus-Atmosphärendienstes. Ohne Daten sagt die Karte das. Ist der Pollenflug
 * in den Einstellungen ausgeschaltet, nennt sie ihn nirgends und heißt nur „Luft“.
 */

import { state } from '../core/state.js';
import { escapeHtml } from '../core/domUtils.js';
import { formatNumber } from '../core/metrics.js';

const POLLUTANTS = [
  { key: 'pm25', name: 'Feinstaub PM2,5' },
  { key: 'pm10', name: 'Feinstaub PM10' },
  { key: 'ozone', name: 'Ozon' },
  { key: 'no2', name: 'Stickstoffdioxid' }
];
const TRENDS = { up: ', steigend', down: ', fallend', flat: '' };

function renderAir({ aqi, pollutants }) {
  if (!aqi) return '<p class="vfy-note">Für diesen Ort gibt es gerade keine Angabe zur Luftqualität.</p>';
  return `
    <p class="air-headline"><i class="level-dot" style="--c:${aqi.color}"></i><strong>Luft: ${escapeHtml(aqi.label)}</strong> <span>${escapeHtml(aqi.advice)}</span></p>
    <dl class="fact-grid">${POLLUTANTS.map((p) => `<div><dt>${p.name}</dt><dd>${formatNumber(pollutants[p.key])} <small>µg/m³</small></dd></div>`).join('')}</dl>`;
}

function renderPollen(pollen) {
  if (!state.pollenProfile.enabled || !pollen) return '';
  if (!pollen.hasData) return '<h3 class="vfy-subtitle">Pollenflug</h3><p class="vfy-note">Für diesen Ort gibt es keine Pollenvorhersage. Sie deckt nur Europa ab.</p>';
  const onlyMine = pollen.profile.allergens.length < 5;
  const items = onlyMine ? pollen.selectedItems : pollen.items;
  const title = `<h3 class="vfy-subtitle">Pollenflug${onlyMine ? ' (deine Allergene)' : ''}</h3>`;
  if (!items.length && pollen.daily4.every((d) => d.maxLevel < 1)) {
    return `${title}<p class="vfy-note">Keine Belastung${pollen.daily4.length > 1 ? `, auch nicht in den nächsten ${pollen.daily4.length} Tagen` : ''}.</p>`;
  }
  const notes = [
    pollen.peakWindow ? `Am stärksten ${pollen.peakWindow}.` : '',
    pollen.cleanWindow ? `Ruhiger ${pollen.cleanWindow}.` : '',
    pollen.isRaining && pollen.daily4[0]?.maxLevel >= 1 ? 'Regen hält den Pollenflug gerade niedrig.' : '',
    pollen.thunderstormAsthma ? 'Bei Gewitter können Pollen platzen und Asthma auslösen: Fenster schließen, drinnen bleiben.' : ''
  ].filter(Boolean).join(' ');
  return `
    ${title}
    ${items.length ? `<ul class="pollen-list">${items.map((p) => `<li><i class="level-dot" style="--c:${p.color}"></i><strong>${escapeHtml(p.name)}</strong> ${escapeHtml(p.label.toLowerCase())}${TRENDS[p.trend]} <small>${p.value} Pollen/m³</small></li>`).join('')}</ul>`
    : `<p class="vfy-note">Jetzt gerade keine Belastung${onlyMine ? ' durch deine Allergene' : ''}.</p>`}
    ${notes ? `<p class="vfy-note">${escapeHtml(notes)}</p>` : ''}
    <ul class="pollen-days">${pollen.daily4.map((d) => `<li><span>${escapeHtml(d.dayShort)}</span><i class="level-dot" style="--c:${d.color}"></i><strong>${escapeHtml(d.label)}</strong><small>${d.maxLevel >= 1 ? escapeHtml(d.topName) : ''}</small></li>`).join('')}</ul>`;
}

export function renderAirQualityCard() {
  const card = document.getElementById('air-quality-card');
  if (!card) return;
  const air = state.airQuality;
  const hasPollen = state.pollenProfile.enabled;
  card.innerHTML = `
    <div class="card-header"><h2 class="card-title"><span class="card-icon" aria-hidden="true">🌿</span><span>${hasPollen ? 'Luft und Pollen' : 'Luft'}</span></h2></div>
    ${air ? `${renderAir(air)}${renderPollen(air.pollen)}` : `<p class="vfy-note">${hasPollen ? 'Luftqualität und Pollen sind' : 'Die Luftqualität ist'} gerade nicht verfügbar.</p>`}
    <p class="sheet-source">Vorhersage: Copernicus-Atmosphärendienst (CAMS). Luftstufen nach dem Europäischen Luftqualitätsindex${hasPollen ? ', Pollenstufen nach MeteoSchweiz' : ''}.</p>`;
}
