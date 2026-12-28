/**
 * BEST WEATHER — Seite „Datenquellen“
 *
 * Oben steht, woher die gerade angezeigten Werte kommen, darunter alle Quellen aus data/sources.js.
 */

import { escapeHtml } from '../core/domUtils.js';
import { isMeasurementFresh } from '../core/measurements.js';
import { state } from '../core/state.js';
import { SOURCE_GROUPS } from '../data/sources.js';
import { getForecastProvider } from './hero.js';

const byId = (id) => document.getElementById(id);
const link = (url, label) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;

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
  const text = [detail, isFallback && '(Ersatz, weil Open-Meteo gerade nicht erreichbar ist)'].filter(Boolean).join(' ');
  forecast.innerHTML = `Aktuelle Vorhersage: ${link(url, `${name}\u00a0↗`)}${escapeHtml(text ? ` ${text}` : '')}${escapeHtml(calculated.length ? `. Von der App berechnet: ${calculated.join(', ')}` : '')}`;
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
}
