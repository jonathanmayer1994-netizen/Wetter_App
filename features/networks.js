/**
 * BEST WEATHER — Seite „Datenquellen“
 *
 * Oben steht, woher die gerade angezeigten Werte kommen, darunter alle Quellen aus data/sources.js.
 */

import { describeUsage } from '../core/apiBudget.js';
import { escapeHtml, formatTempDelta } from '../core/domUtils.js';
import { MODEL_NAMES } from '../core/localTemperature.js';
import { isMeasurementFresh } from '../core/measurements.js';
import { state } from '../core/state.js';
import { SOURCE_GROUPS } from '../data/sources.js';
import { getForecastProvider } from './hero.js';

const byId = (id) => document.getElementById(id);
const link = (url, label) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;

const percent = (share) => `${Math.round(share * 100)}\u00a0%`;

/** Woher die Anpassung der Temperatur kommt und welche Modelle am Ort am meisten zählen. */
function describeLocalTemperature(local) {
  if (!local) return '';
  const top = Object.entries(local.shares).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([model, share]) => `${MODEL_NAMES[model] || model} ${percent(share)}`);
  const skill = local.skill ? ` Dort lag der Dienst zuletzt für den nächsten Tag im Mittel ${formatTempDelta(local.skill.service, { decimals: 1, unit: state.unit })} daneben, mit Anpassung ${formatTempDelta(local.skill.app, { decimals: 1, unit: state.unit })}.` : '';
  return ` Die Temperatur ist an Messungen der Station ${local.stationName} angepasst. Für diesen Ort zählt ${percent(local.share)} der gelernten Abweichung, weil die Station ${local.distanceKm.toLocaleString('de-DE')}\u00a0km entfernt ist. Am stärksten gewichtet: ${top.join(', ')}.${skill}`;
}

/** Zähler je Dienst: das Fenster, das der eigenen Grenze am nächsten ist */
function renderUsage() {
  const list = byId('api-usage-list');
  if (!list) return;
  const number = (n) => n.toLocaleString('de-DE');
  list.innerHTML = `<table class="vfy-table"><thead><tr><th scope="col">Dienst</th><th scope="col">In 24 h</th><th scope="col">Grenze</th></tr></thead><tbody>${describeUsage().map(({ name, day, fullest }) => `
    <tr><th scope="row">${escapeHtml(name)}</th><td>${number(day.used)}</td><td>${number(day.own)}${fullest.share >= 0.7 ? `<br><small>${percent(fullest.share)} ${escapeHtml(fullest.label)} verbraucht</small>` : ''}</td></tr>`).join('')}</tbody></table>`;
}

/** Aktuelle Vorhersage und nächste Messstation für den gewählten Ort. */
export function updateGeoRoutingNetworks() {
  const { measurement, weatherData } = state;
  const station = byId('active-routing-badge');
  if (station) {
    station.textContent = isMeasurementFresh(measurement)
      ? `Nächste Messstation: ${measurement.stationName} (${measurement.network})`
      : 'Keine aktuelle Messstation in der Nähe';
  }
  const forecast = byId('sources-current-forecast');
  if (!forecast || !weatherData) return;
  const { name, url, detail, calculated, isFallback } = getForecastProvider(weatherData);
  const text = [detail, isFallback && '(Ersatz, weil Open-Meteo gerade nicht zur Verfügung steht)'].filter(Boolean).join(' ');
  forecast.innerHTML = `Aktuelle Vorhersage: ${link(url, `${name}\u00a0↗`)}${escapeHtml(text ? ` ${text}` : '')}${escapeHtml(calculated.length ? `. Von der App berechnet: ${calculated.join(', ')}` : '')}${isFallback ? '' : `.${escapeHtml(describeLocalTemperature(weatherData._local))}`}`;
}

function sourceHtml({ name, text, credit, license, url, more }) {
  const lang = more?.lang ? ` lang="${more.lang}"` : '';
  return `<li>
    <h4>${url ? link(url, `${name}\u00a0↗`) : escapeHtml(name)}</h4>
    <p>${escapeHtml(text)}</p>
    ${credit ? `<p class="source-credit">${escapeHtml(credit)}${license ? `, ${link(license.url, license.name)}` : ''}</p>` : ''}
    ${more ? `<details${more.file ? ` data-file="${more.file}"` : ''}><summary>${escapeHtml(more.title)}</summary>${more.lines ? `<ul${lang}>${more.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : `<pre class="license-text"${lang}></pre>`}</details>` : ''}
  </li>`;
}

async function loadLicenseText(details) {
  const target = details.querySelector('pre');
  if (!details.open || target.textContent) return;
  try {
    const response = await fetch(details.dataset.file);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    target.textContent = await response.text();
  } catch (err) {
    console.warn('Lizenztexte nicht geladen:', err?.message || err);
    target.textContent = 'Die Lizenztexte sind gerade nicht zu laden. Sie stehen auch bei den verlinkten Projekten.';
  }
}

/** Die Liste ist lang und entsteht erst beim ersten Öffnen. */
export function openSourcesTab() {
  const groups = byId('source-groups');
  if (groups && !groups.childElementCount) {
    byId('sources-nav').innerHTML = SOURCE_GROUPS.map((g) => `<a class="tour-chip sources-nav-btn" href="#sources-${g.id}">${g.icon} ${escapeHtml(g.short)}</a>`).join('');
    groups.innerHTML = SOURCE_GROUPS.map((g) => `
      <section class="source-group" id="sources-${g.id}"><h3>${g.icon} ${escapeHtml(g.title)}</h3><ul>${g.items.map(sourceHtml).join('')}</ul></section>`).join('');
    byId('sources-nav').addEventListener('click', (e) => {
      const target = /** @type {Element} */ (e.target).closest('a');
      if (!target) return;
      e.preventDefault();
      byId(target.getAttribute('href').slice(1))?.scrollIntoView({ behavior: 'instant', block: 'start' });
    });
    groups.querySelectorAll('[data-file]').forEach((details) => details.addEventListener('toggle', () => loadLicenseText(details)));
    byId('networks-back-btn')?.addEventListener('click', () => window.switchTab(state.previousTab || 'tab-overview'));
  }
  updateGeoRoutingNetworks();
  renderUsage();
}
