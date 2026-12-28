/**
 * BEST WEATHER — Tour: Ampel aus amtlichen Warnungen, Lawinenbericht und Wettermodell
 */

import { escapeHtml } from '../../core/domUtils.js';
import { isAboveWarningArea } from '../../core/officialWarnings.js';
import { assessOutdoorSafety } from '../../core/outdoorSafety.js';
import { getOfficialWarnings } from '../warnings.js';

const byId = (id) => document.getElementById(id);
const COLOR_NAMES = { red: 'Rot', yellow: 'Gelb', green: 'Grün' };

/** Start, höchster Punkt, Ziel und die Stellen dazwischen, ohne Punkte dicht nebeneinander. */
export function routeCheckPoints(timedPoints) {
  const points = (timedPoints || []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
  if (!points.length) return [];
  const peak = points.reduce((a, b) => ((b.ele || 0) > (a.ele || 0) ? b : a));
  const at = (share) => points[Math.round((points.length - 1) * share)];
  const picked = [];
  for (const p of [at(0), peak, at(1), at(0.5), at(0.25), at(0.75)]) {
    if (!picked.some((q) => Math.abs(q.lat - p.lat) < 0.03 && Math.abs(q.lon - p.lon) < 0.04)) picked.push(p);
  }
  return picked;
}

/** Ein Ergebnis für die ganze Strecke; geprüft gilt sie nur, wenn jede Stelle geprüft ist. */
export function mergeWarningResults(results) {
  const failed = results.find((r) => r.status === 'unavailable') || results.find((r) => r.status !== 'ok');
  const seen = new Set();
  const warnings = results.flatMap((r) => r.warnings).filter((w) => {
    const key = `${w.agency}|${w.event}|${w.level}|${w.onsetMs}|${w.expiresMs}`;
    return seen.has(key) ? false : seen.add(key);
  }).sort((a, b) => b.level - a.level);
  const base = failed || results[0];
  return {
    ...base,
    warnings,
    aboveWarningArea: results.some((r) => r.aboveWarningArea),
    source: failed ? base.source : [...new Set(results.map((r) => r.source))].join(', '),
    notice: results.find((r) => r.notice)?.notice || ''
  };
}

let route = { key: '', result: null, tour: null, avalanche: null };

function paint(card) {
  const { tour, avalanche, result } = route;
  const light = assessOutdoorSafety({
    category: tour.sport.category,
    startMs: tour.startMs,
    endMs: tour.endMs,
    official: result,
    avalanche,
    snowOnRoute: tour.snowDepthCm >= 5,
    hazards: tour.hasWeather ? tour.hazards : null,
    modelIncomplete: !tour.isCovered
  });
  // Rot gilt sofort, für alles andere fehlen noch die amtlichen Warnungen
  const isPending = !result && light.color !== 'red';
  card.dataset.color = isPending ? 'grey' : light.color;
  card.style.display = '';
  byId('outdoor-light-title').textContent = isPending ? 'Tour-Check läuft …' : light.title;
  byId('outdoor-light-reason').textContent = isPending ? '' : light.decisive;
  byId('outdoor-light-summary').textContent = isPending ? '' : light.summary;

  const link = (url, name) => (url ? ` <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(name)}\u00a0↗</a>` : '');
  const row = (color, label, text) => `
      <li data-color="${color}"><span class="ol-dot" role="img" aria-label="${label}"></span><span>${text}</span></li>`;
  byId('outdoor-light-list').innerHTML = [
    ...light.reasons.map((r) => row(r.color, COLOR_NAMES[r.color], `<strong>${escapeHtml(r.source)}:</strong> ${escapeHtml(r.title)}${link(r.url, 'Original')}`)),
    ...(result ? light.missing : []).map((m) => row('grey', 'Angabe fehlt', `<strong>Angabe fehlt:</strong> ${escapeHtml(m.title)}.${link(m.url, m.linkName)}`))
  ].join('');
}

/** Prüft die amtlichen Warnungen entlang einer Tour (engines/tour.js) und zeigt die Ampel. */
export async function renderTrafficLight(tour, avalanche) {
  const card = byId('outdoor-light-card');
  const points = routeCheckPoints(tour?.points);
  if (!points.length) {
    card.style.display = 'none';
    return;
  }
  const key = points.map((p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`).join(';');
  if (route.key !== key) route = { key, result: null, tour, avalanche };
  Object.assign(route, { tour, avalanche });
  paint(card);
  const results = await Promise.all(points.map(async (p) => {
    const result = await getOfficialWarnings(p.lat, p.lon);
    return { ...result, aboveWarningArea: isAboveWarningArea(result, p.ele) };
  }));
  if (route.key !== key) return;
  route.result = mergeWarningResults(results);
  paint(card);
}
