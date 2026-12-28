/**
 * BEST WEATHER — Amtliche Warnungen in der Zehn-Tage-Liste
 *
 * Eine Zeile am Tag nennt Ereignis, Stufe und Uhrzeit, der aufgeklappte Tag zeigt den Ablauf. Tage ohne Warnung bleiben leer:
 * Die Dienste warnen nur wenige Tage voraus, ein leerer Tag heißt also nicht, dass es keine Warnung geben wird.
 */

import { escapeHtml } from '../core/domUtils.js';
import { WARNING_LEVELS } from '../core/officialWarnings.js';
import { buildWarningSteps, describeWarningOnDay, findWarningsOfDay, pickShortWarningText } from '../core/warningDays.js';
import { describeWarningSource, getCurrentWarnings, openWarningsModal, placeTimeZone } from './warnings.js';

const levelColor = (level) => (level ? `var(--level-${level})` : 'var(--line-strong)');
const levelName = (warning) => WARNING_LEVELS[warning.level].name;

/** Dreieck in der Farbe der Stufe; das gelbe Zeichen aus core/uiIcons.js sähe bei jeder Stufe gleich aus. */
const warningSign = (level) => `<svg class="warning-sign" viewBox="0 0 24 24" style="--c:${levelColor(level)}" aria-hidden="true">
  <path class="ws-shape" d="M12 3 22.2 20.6H1.8Z"/><path class="ws-mark" d="M12 9v5.4M12 17.8v.1"/></svg>`;

/** Zweite und weitere Warnungen: eine mit Namen, mehrere als Zahl */
function describeOthers(warnings) {
  if (warnings.length < 2) return '';
  return warnings.length > 2 ? `, dazu ${warnings.length - 1} weitere Warnungen` : `, dazu ${warnings[1].event} (${levelName(warnings[1])})`;
}

/**
 * Text für die Zeile eines Tages, `null` ohne Warnung.
 * @param {string} dateKey
 * @param {any} [result] Antwort von loadOfficialWarnings
 */
export function describeDayWarnings(dateKey, result = getCurrentWarnings()) {
  const warnings = findWarningsOfDay(result?.warnings, dateKey, { timeZone: placeTimeZone() });
  if (!warnings.length) return null;
  const [top] = warnings;
  const span = describeWarningOnDay(top, dateKey, placeTimeZone());
  const others = describeOthers(warnings);
  return { warnings, top, span, others, spoken: `Amtliche Warnung: ${top.event}, Stufe ${levelName(top)}, ${span}${others}` };
}

function stepHtml({ time, warning, until, ended, level, nextLevel }) {
  const marker = `<span class="wt-marker${warning ? '' : ' is-end'}" style="--c:${levelColor(level)};--next:${levelColor(nextLevel)}" aria-hidden="true"></span>`;
  if (!warning) return `<li><span class="wt-time">${time}</span>${marker}<div class="wt-text"><p>Ende der Warnung: ${escapeHtml(ended.join(', '))}</p></div></li>`;
  const { color, textColor } = WARNING_LEVELS[warning.level];
  const text = pickShortWarningText(warning);
  return `<li><span class="wt-time">${time}</span>${marker}<div class="wt-text">
    <p class="wt-title"><strong>${escapeHtml(warning.event)}</strong> <span class="ow-level" style="--c:${color};--on-c:${textColor}">${levelName(warning)}</span> <span>${until}</span></p>
    ${text ? `<p${warning.lang === 'en' ? ' lang="en"' : ''}>${escapeHtml(text)}</p>` : ''}</div></li>`;
}

/** Zeile unter der Wetterlage */
export function renderDayWarningLine(slot, info) {
  slot.hidden = !info;
  slot.innerHTML = info
    ? `${warningSign(info.top.level)}<span><strong>${escapeHtml(info.top.event)}</strong> · ${levelName(info.top)} · <span class="dw-span">${info.span}</span><span class="dw-others">${escapeHtml(info.others)}</span></span>` : '';
}

/** Ablauf im aufgeklappten Tag */
export function renderDayWarningSteps(slot, info, dateKey) {
  const result = getCurrentWarnings();
  slot.hidden = !info || !result;
  if (slot.hidden) {
    slot.replaceChildren();
    return;
  }
  slot.innerHTML = `<ol class="warning-timeline">${buildWarningSteps(info.warnings, dateKey, placeTimeZone()).map(stepHtml).join('')}</ol>
    <div class="dw-source"><span>${escapeHtml(describeWarningSource(result))}</span><button type="button" class="dw-link">Amtlicher Text ›</button></div>`;
  slot.querySelector('.dw-link').addEventListener('click', () => openWarningsModal(result));
}
