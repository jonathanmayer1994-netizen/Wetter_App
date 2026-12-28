/** BEST WEATHER — Bergansicht: Sonne und Wind am Hang */

import { escapeHtml } from '../../core/domUtils.js';
import { forecastClock, placeOffsetSec } from '../../core/forecastIndex.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { slopeIrradiance, sunnySpans } from '../../core/slopeSun.js';
import { state } from '../../core/state.js';
import { addCalendarDays, locationTimeMs, toLocationClockHM, toLocationDateKey } from '../../core/timeUtils.js';
import { CHART_COLORS, renderChart } from '../charts.js';

const byId = (id) => document.getElementById(id);
/** Vergleichshänge haben die Neigung typischer steiler Tourenhänge. */
const TILT = 40;
const DIRECTIONS = [{ id: 'north', name: 'Nord', facing: 0 }, { id: 'east', name: 'Ost', facing: 90 }, { id: 'south', name: 'Süd', facing: 180 }, { id: 'west', name: 'West', facing: 270 }];
/** Ohne Wahl gilt der Hang am Ort, sonst der Südhang. */
let selectedId = '';

function slopes() {
  const terrain = state.microData?.terrain;
  const own = terrain && terrain.tilt >= 10 ? [{ id: 'place', name: 'Am Ort', title: `${terrain.aspectName}, ${terrain.tilt}° steil`, facing: terrain.facing, tilt: terrain.tilt }] : [];
  return [...own, ...DIRECTIONS.map((d) => ({ ...d, title: `${d.name}hang, ${TILT}° steil`, tilt: TILT }))];
}

/** Lage des Hangs zum Wind. */
export function describeSlopeWind(windDirectionDeg, facing) {
  if (!finite(windDirectionDeg)) return null;
  const share = Math.cos(((windDirectionDeg - facing) * Math.PI) / 180);
  if (share > 0.5) return { name: 'Luv', text: 'Der Hang liegt im Wind.' };
  if (share < -0.5) return { name: 'Lee', text: 'Der Hang liegt im Windschatten.' };
  return { name: 'quer', text: 'Der Wind streicht am Hang entlang.' };
}

/** Zeiten mit direkter Sonne heute; sind sie vorbei, die von morgen. */
function sunText(slope, nowMs = Date.now()) {
  const offset = placeOffsetSec();
  const today = toLocationDateKey(nowMs, offset);
  const spansOf = (key) => sunnySpans(locationTimeMs(`${key}T00:00`, offset), state.currentLocation, slope);
  const todays = spansOf(today);
  const isOver = todays.length > 0 && todays[todays.length - 1].endMs <= nowMs;
  const spans = isOver ? spansOf(addCalendarDays(today, 1)) : todays;
  if (!spans.length) return { value: 'keine', sub: 'Die Sonne steht zu tief für diesen Hang' };
  const clock = (ms) => toLocationClockHM(ms, offset);
  return { value: spans.map((s) => `${clock(s.startMs)} bis ${clock(s.endMs)}`).join(' und '), sub: `${isOver ? 'morgen' : 'heute'}, ohne Schatten anderer Berge` };
}

export function renderSlopeCard() {
  const card = byId('slope-card');
  if (!card) return;
  const { weatherData: weather, currentLocation: place, microData: micro } = state;
  const { hourly } = weather;
  const next = hourly.time.findIndex((t) => locationTimeMs(t, weather.utc_offset_seconds) >= Date.now());
  // Der Ersatzdienst liefert keine Strahlung
  card.hidden = next < 0 || !finite(hourly.direct_normal_irradiance?.[next]);
  if (card.hidden) return;

  const list = slopes();
  const slope = list.find((s) => s.id === selectedId) || list.find((s) => s.id === 'place') || list.find((s) => s.id === 'south');
  byId('slope-choices').innerHTML = list.map((s) => `<button type="button" class="met-btn${s === slope ? ' active' : ''}" data-slope="${s.id}" aria-pressed="${s === slope}">${s.name}</button>`).join('');

  const sun = sunText(slope);
  const { windSpeedKmH, windDirectionDeg } = micro.conditions;
  const wind = windSpeedKmH >= 5 ? describeSlopeWind(windDirectionDeg, slope.facing) : null;
  const tiles = [
    ['Einstrahlung jetzt', `${formatNumber(slopeIrradiance(weather, place, slope, next))} W/m²`, `auf ebener Fläche ${formatNumber(hourly.shortwave_radiation[next])} W/m²`],
    ['Direkte Sonne', sun.value, sun.sub],
    ['Lage zum Wind', wind?.name || '–', wind?.text || 'Zurzeit weht kaum Wind.']
  ];
  byId('slope-body').innerHTML = `
    <p class="fact-title">${escapeHtml(slope.title)}</p>
    <dl class="fact-grid">${tiles.map(([label, value, sub]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd><dd class="fact-sub">${escapeHtml(sub)}</dd></div>`).join('')}</dl>`;

  const hours = Array.from({ length: 24 }, (_, i) => next + i).filter((i) => i < hourly.time.length);
  renderChart(byId('slope-chart'), {
    kind: 'lines',
    label: 'Einstrahlung am Hang und auf ebener Fläche in den nächsten 24 Stunden',
    unit: 'W/m²',
    minSpan: 200,
    points: hours.map((i) => {
      const hour = Number(forecastClock(hourly.time[i]).slice(0, 2)) || 24;
      return { name: `${hour - 1} bis ${hour} Uhr`, tick: hour % 6 === 0 ? String(hour) : '' };
    }),
    series: [
      { name: 'Hang', color: CHART_COLORS.orange, values: hours.map((i) => slopeIrradiance(weather, place, slope, i)) },
      { name: 'Ebene', color: CHART_COLORS.blue, values: hours.map((i) => (finite(hourly.shortwave_radiation[i]) ? hourly.shortwave_radiation[i] : null)) }
    ]
  });
}

export function setupSlopeCard() {
  byId('slope-choices')?.addEventListener('click', (e) => {
    const button = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-slope]'));
    if (!button) return;
    selectedId = button.dataset.slope;
    renderSlopeCard();
    /** @type {HTMLElement | null} */ (byId('slope-choices').querySelector(`[data-slope="${selectedId}"]`))?.focus();
  });
}
