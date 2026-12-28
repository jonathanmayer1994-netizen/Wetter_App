/** BEST WEATHER — Bergansicht: Lage am Gipfel */

import { describeNow } from '../../core/conditions.js';
import { escapeHtml, formatTemp, softHyphens } from '../../core/domUtils.js';
import { forecastClock, getRunningHourIndex } from '../../core/forecastIndex.js';
import { describeDirection, finite, formatNumber } from '../../core/metrics.js';
import { findThunderstorms } from '../../core/nowcastEngine.js';
import { radarRateAt } from '../../core/rainRadar.js';
import { state } from '../../core/state.js';

/**
 * Ab dieser Luftfeuchte steckt ein Gipfel meist in Wolken: Im Vergleich mit gemessenen Sichtweiten an acht Bergstationen
 * traf das in 86 von 100 angezeigten Stunden zu (Dezember 2026).
 */
const CLOUD_FROM_RH = 97;
const LOOK_AHEAD_H = 12;

/**
 * Wolken am Gipfel jetzt und wann sich das ändert.
 * @returns {{ isInCloud: boolean, changeIndex: number } | null} changeIndex: Stunde des Wechsels oder -1
 */
export function describeSummitCloud(hourly, from) {
  const inCloud = (i) => (finite(hourly?.relative_humidity_2m?.[i]) ? hourly.relative_humidity_2m[i] >= CLOUD_FROM_RH : null);
  const now = inCloud(from);
  if (now === null) return null;
  for (let i = from + 1; i <= from + LOOK_AHEAD_H; i++) {
    // Erst zwei gleiche Stunden in Folge gelten als Wechsel
    if (inCloud(i) === !now && inCloud(i + 1) === !now) return { isInCloud: now, changeIndex: i };
  }
  return { isInCloud: now, changeIndex: -1 };
}

function cloudText(hourly, from) {
  const cloud = describeSummitCloud(hourly, from);
  if (!cloud) return '';
  const when = cloud.changeIndex < 0 ? '' : ` ab ${Number(forecastClock(hourly.time[cloud.changeIndex]).slice(0, 2))} Uhr`;
  if (cloud.isInCloud) return when ? `wohl in Wolken,${when} eher frei` : 'wohl in Wolken';
  return when ? `Gipfel frei,${when} wohl in Wolken` : 'Gipfel wohl frei';
}

/** Hinweis auf Gewitter mit der Uhrzeit, zu der man zurück sein sollte. */
export function stormText(hourly, from) {
  const storm = findThunderstorms(hourly, from, LOOK_AHEAD_H);
  if (!storm) return '';
  const hourOf = (i) => Number(forecastClock(hourly.time[i]).slice(0, 2));
  const kind = storm.peak.level === 1 ? 'Gewitter möglich' : `${storm.peak.label} laut Vorhersage`;
  if (storm.start <= from + 1) return `${kind}: Verlasse Gipfel und Grate jetzt.`;
  return `${kind} ab ${hourOf(storm.start)} Uhr. Sei spätestens um ${hourOf(storm.start - 1)} Uhr zurück an der Hütte oder im Tal.`;
}

function notes({ conditions, atmosphere, foehn }, hourly, from, place) {
  const { inversion } = atmosphere;
  const storm = stormText(hourly, from);
  const freeAir = conditions.freeAirWindKmH;
  return [
    storm && ['⛈️', storm],
    foehn && ['💨', `${foehn.label}: ${foehn.reason}.`],
    finite(freeAir) && freeAir >= (conditions.windSpeedKmH ?? 0) + 15 && ['🌬️', `In freier Luft auf Gipfelhöhe weht es mit ${freeAir} km/h. Auf Graten ist mit ähnlichem Wind zu rechnen.`],
    inversion && ['🌡️', `Inversion: Auf ${formatNumber(inversion.topMeters)} m ist es wärmer als auf ${formatNumber(inversion.baseMeters)} m.${inversion.cloudLayer && place.elevation > inversion.topMeters - 100 ? ' Darunter liegt wahrscheinlich Hochnebel.' : ''}`]
  ].filter(Boolean);
}

export function renderSummitCard() {
  const slot = document.getElementById('summit-body');
  if (!slot) return;
  const { currentLocation: place, weatherData: weather, microData: micro } = state;
  const { conditions: c, atmosphere: a } = micro;
  const from = getRunningHourIndex(weather.hourly);
  const temp = (v) => (finite(v) ? formatTemp(v, { unit: state.unit }) : '–');
  const metres = (v) => (finite(v) ? `${formatNumber(Math.round(v / 10) * 10)} m` : '–');
  const direction = describeDirection(c.windDirectionDeg);
  const now = describeNow(weather, radarRateAt(state.rainRadar, Date.now()));
  const tiles = [
    ['Temperatur', temp(c.temperature), `gefühlt ${temp(c.feltTemp)}`],
    ['Wind', `${formatNumber(c.windSpeedKmH)} km/h`, `Böen ${formatNumber(c.windGustsKmH)}${direction ? ` aus ${direction.name}` : ''}`],
    now.isWet && finite(a.snowLevelMeters)
      ? ['Schneefallgrenze', metres(a.snowLevelMeters), `Nullgradgrenze ${metres(a.freezingLevelMeters)}`]
      : ['Nullgradgrenze', metres(a.freezingLevelMeters), ''],
    ['Himmel', softHyphens(now.label), cloudText(weather.hourly, from)]
  ];
  const title = document.getElementById('summit-title');
  if (title) title.textContent = `${place.name}${finite(place.elevation) ? ` · ${formatNumber(place.elevation)} m` : ''}`;
  slot.innerHTML = `
    <dl class="fact-grid is-large">${tiles.map(([label, value, sub]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd>${sub ? `<dd class="fact-sub">${escapeHtml(sub)}</dd>` : ''}</div>`).join('')}</dl>
    ${notes(micro, weather.hourly, from, place).map(([icon, text]) => `<p class="situation-note"><span aria-hidden="true">${icon}</span><span>${escapeHtml(text)}</span></p>`).join('')}`;
}
