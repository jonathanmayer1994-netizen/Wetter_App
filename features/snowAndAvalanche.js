/**
 * BEST WEATHER — Lawinenbericht und Schnee, gemeinsam für Berg- und Touren-Tab
 *
 * Alle Angaben zur Lawinengefahr stehen so im amtlichen Bericht. Die App ergänzt und schätzt nichts.
 */

import { escapeHtml } from '../core/domUtils.js';
import { finite, formatNumber } from '../core/metrics.js';
import { describeValidity } from '../engines/avalanche.js';
import { getEawsScaleMeta } from '../engines/avalancheMeta.js';

const ASPECTS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
const ASPECT_NAMES = { N: 'Nord', NO: 'Nordost', O: 'Ost', SO: 'Südost', S: 'Süd', SW: 'Südwest', W: 'West', NW: 'Nordwest' };
const PERIODS = { earlier: 'Vormittag', later: 'Nachmittag', all_day: '' };

export function levelBadge(level, { isSmall = false } = {}) {
  const meta = getEawsScaleMeta(level);
  return `<span class="danger-badge${isSmall ? ' is-small' : ''}" style="background:${meta.color};color:${meta.textColor}"><strong>${meta.level ?? '–'}</strong>${isSmall ? '' : ` ${escapeHtml(meta.label)}`}</span>`;
}

/** Windrose mit den im Bericht genannten Hangrichtungen; die Richtungen stehen immer auch als Text daneben. */
function roseSvg(aspects) {
  const point = (deg, r) => `${(50 + r * Math.sin((deg * Math.PI) / 180)).toFixed(1)} ${(50 - r * Math.cos((deg * Math.PI) / 180)).toFixed(1)}`;
  return `<svg class="danger-rose" viewBox="0 0 100 100" aria-hidden="true">${ASPECTS.map((a, i) => {
    const deg = i * 45;
    return `<path class="${aspects.includes(a) ? 'is-named' : ''}" d="M50 50L${point(deg - 22.5, 48)}A48 48 0 0 1 ${point(deg + 22.5, 48)}Z"/>`;
  }).join('')}<text x="50" y="16">N</text><text x="50" y="94">S</text></svg>`;
}

function aspectText(aspects) {
  if (aspects.length === ASPECTS.length) return 'alle Hangrichtungen';
  return aspects.map((a) => ASPECT_NAMES[a]).join(', ');
}

const paragraphs = (text) => escapeHtml(text).replace(/\n/g, '<br>');

function problemHtml(p, lang) {
  const facts = [aspectText(p.aspects), p.elevationText, p.frequency, p.stability, p.size].filter(Boolean).join(' · ');
  return `
    <li class="danger-problem">
      ${p.aspects.length ? roseSvg(p.aspects) : ''}
      <div><strong>${p.icon} ${escapeHtml(p.name)}</strong>${facts ? `<p>${escapeHtml(facts)}</p>` : ''}${p.text ? `<p${lang}>${paragraphs(p.text)}</p>` : ''}</div>
    </li>`;
}

/** Stufen nach Höhe und Tageszeit, wie sie im Bericht stehen. */
function ratingsHtml(ratings) {
  if (ratings.length < 2) return '';
  return `<ul class="danger-ratings">${ratings.map((r) => `<li>${levelBadge(r.level, { isSmall: true })} ${escapeHtml([PERIODS[r.period], r.text].filter(Boolean).join(', ') || 'ganzes Gebiet')}</li>`).join('')}</ul>`;
}

/**
 * Amtlicher Lawinenbericht als HTML; ohne Bericht der Verweis auf den zuständigen Dienst.
 * @param {ReturnType<typeof import('../engines/avalanche.js').buildAvalancheReport>} report
 */
export function avalancheReportHtml(report, utcOffsetSeconds = 0) {
  const { serviceLink } = report;
  const link = (url, name) => `<a class="source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(name)}\u00a0↗</a>`;
  if (!report.isOfficialBulletin) {
    return `<p class="danger-none">${escapeHtml(describeValidity(report))}</p><p>${link(serviceLink.url, `Bericht bei ${serviceLink.name} ansehen`)}</p>`;
  }
  const lang = report.lang === 'de' ? '' : ` lang="${escapeHtml(report.lang)}"`;
  return `
    <div class="danger-head">${levelBadge(report.dangerLevel)}<div>
      ${report.criticalText ? `<strong>Gefahr vor allem ${escapeHtml(report.criticalText)}</strong>` : ''}
      ${report.tendency ? `<span>Tendenz für die nächsten Tage: ${escapeHtml(report.tendency)}</span>` : ''}
    </div></div>
    ${ratingsHtml(report.ratings)}
    ${report.headline ? `<p class="danger-headline"${lang}>${paragraphs(report.headline)}</p>` : ''}
    ${report.problems.length ? `<ul class="danger-problems">${report.problems.map((p) => problemHtml(p, lang)).join('')}</ul>` : ''}
    ${report.activityText || report.snowpackText ? `<details class="danger-more"><summary>Ganzer Berichtstext</summary>
      ${report.activityText ? `<h4>Beurteilung der Gefahr</h4><p${lang}>${paragraphs(report.activityText)}</p>` : ''}
      ${report.snowpackText ? `<h4>Schneedecke</h4><p${lang}>${paragraphs(report.snowpackText)}</p>` : ''}</details>` : ''}
    <p class="source-note">${escapeHtml(describeValidity(report, utcOffsetSeconds))} ${link(report.officialLink || serviceLink.url, 'Original ansehen')}</p>`;
}

const cm = (v) => (finite(v) ? `${formatNumber(v)} cm` : '–');

function stationHtml(s) {
  const change = finite(s.fresh24Cm) ? `Neuschnee in 24 Stunden ${cm(s.fresh24Cm)}`
    : (finite(s.change24Cm) ? `Schneehöhe in 24 Stunden ${s.change24Cm > 0 ? '+' : ''}${cm(s.change24Cm)}` : '');
  return `<li><strong>${cm(s.depthCm)}</strong><span>${escapeHtml(s.name)}, ${formatNumber(s.elevation)} m, ${formatNumber(s.distanceKm)} km entfernt${change ? `<br>${escapeHtml(change)}` : ''}<br><small>Messung: ${escapeHtml(s.network)}</small></span></li>`;
}

/** Gemessene Schneehöhen in der Nähe; ohne Station ein Satz statt einer Schätzung. */
export function snowStationsHtml(stations) {
  return stations.length
    ? `<ul class="snow-stations">${stations.map(stationHtml).join('')}</ul>`
    : '<p class="vfy-note">In der Nähe misst keine Station die Schneehöhe.</p>';
}
