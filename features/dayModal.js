/**
 * BEST WEATHER — Tagesansicht
 *
 * Fenster mit allen Werten eines Vorhersagetages. Die Nacht reicht von 21 Uhr bis 6 Uhr des nächsten
 * Tages. Fehlt ein Wert, steht dort ein Strich.
 */

import { state } from '../core/state.js';
import { snowLineWhenWet } from '../core/alpinePhysics.js';
import { describeConditions, formatRate } from '../core/conditions.js';
import { describeDay, getDayHours, getDaySunshine, glazeByHour } from '../core/dayData.js';
import { escapeHtml, formatTemp } from '../core/domUtils.js';
import { convertTemp, parseLocalDateKey, placeOffsetSec } from '../core/forecastIndex.js';
import {
  describeBeaufort, describeDirection, describeMoon, describeSun, describeUv, finite, formatDuration, formatNumber, formatPressure, getCivilTwilight,
  meanDirection, placeWithHeight
} from '../core/metrics.js';
import { ModalManager } from '../core/modalManager.js';
import { describePhase, glazeLevel, phaseFromSnowShare, snowShareOf } from '../core/physics/precipAndComfort.js';
import { locationTimeMs, toLocationClockHM, toLocationDateKey } from '../core/timeUtils.js';

const byId = (id) => document.getElementById(id);
const known = (values) => values.filter(finite);
const max = (values) => (known(values).length ? Math.max(...known(values)) : null);
const min = (values) => (known(values).length ? Math.min(...known(values)) : null);
const sum = (values) => (known(values).length ? known(values).reduce((a, b) => a + b, 0) : null);
const mean = (values) => (known(values).length ? sum(values) / known(values).length : null);
const degrees = (celsius) => (finite(celsius) ? `${Math.round(convertTemp(celsius))}°` : '–');
const meters = (v) => formatNumber(finite(v) ? Math.round(v / 50) * 50 : null);
const amount = (mm) => (mm >= 10 ? formatNumber(mm) : formatNumber(mm, 1));

/** Spanne in einer Zeile, gleiche Enden nur einmal. */
function range(values, format, unit = '') {
  const [low, high] = [min(values), max(values)];
  if (low === null) return '–';
  const [a, b] = [format(low), format(high)];
  return `${a === b ? a : `${a} bis ${b}`}${unit}`;
}

/** Reihe eines Abschnitts [from, to) in Stunden ab 0 Uhr des Tages, auch über Mitternacht hinaus. */
const slice = (hourly, key, start, from, to) => Array.from({ length: to - from }, (_, i) => hourly[key]?.[start + from + i] ?? null).map((v) => (finite(v) ? v : null));
/** Mengen, Böen und Wettercode stempelt Open-Meteo mit dem Ende der Stunde. */
const sliceDuring = (hourly, key, start, from, to) => slice(hourly, key, start, from + 1, to + 1);

// --- Bausteine --------------------------------------------------------------------------------------

const fact = (label, value, sub) => `<div><dt>${label}</dt><dd>${value}</dd>${sub ? `<dd class="fact-sub">${sub}</dd>` : ''}</div>`;
const section = (title, content, hint = '') => `
  <section class="modal-section"><h3 class="modal-section-title">${title}${hint ? ` <small>${hint}</small>` : ''}</h3>${content}</section>`;

/** Wann es an diesem Tag nass ist: „nachts und vormittags“. */
function describeRainTiming(day) {
  const parts = [['nachts', 0, 6], ['vormittags', 6, 12], ['nachmittags', 12, 18], ['abends', 18, 24]]
    .filter(([, from, to]) => day.precip.slice(Number(from), Number(to)).some((v) => v >= 0.2)).map(([name]) => String(name));
  if (!parts.length) return '';
  if (parts.length === 4) return 'über den ganzen Tag verteilt';
  return parts.length === 1 ? `vor allem ${parts[0]}` : `${parts.slice(0, -1).join(', ')} und ${parts[parts.length - 1]}`;
}

function renderTiles(daily, day, dayIndex) {
  const rain = daily.precipitation_sum?.[dayIndex] ?? sum(day.precip);
  const pop = daily.precipitation_probability_max?.[dayIndex] ?? max(day.pop);
  const snow = daily.snowfall_sum?.[dayIndex] ?? sum(day.snow);
  const sunshine = getDaySunshine(daily, day, dayIndex);
  const uv = describeUv(daily.uv_index_max?.[dayIndex]);
  const wind = daily.wind_speed_10m_max?.[dayIndex] ?? max(day.wind);
  const gusts = daily.wind_gusts_10m_max?.[dayIndex] ?? max(day.gusts);
  const force = describeBeaufort(wind);
  const timing = describeRainTiming(day);
  return `<dl class="fact-grid is-large">
    ${fact('🌡️ Temperatur', range([daily.temperature_2m_min?.[dayIndex], daily.temperature_2m_max?.[dayIndex], ...day.temps], degrees), `Gefühlt ${range(day.apparent, degrees)}`)}
    ${fact('🌧️ Niederschlag', finite(rain) ? `${amount(rain)} <small>mm</small>` : '–', [snow >= 0.5 ? `${formatNumber(snow)} cm Neuschnee` : '', timing, finite(pop) ? `Wahrschein\u00adlichkeit ${Math.round(pop)} %` : ''].filter(Boolean).join(' · '))}
    ${fact('💨 Wind', `${formatNumber(wind)} <small>km/h</small>`, `Böen bis ${formatNumber(gusts)} km/h${force ? ` · ${force.label}` : ''}`)}
    ${fact('🌅 Sonne', sunshine.hours === null ? '–' : `${sunshine.hours < 0.05 ? 0 : formatNumber(sunshine.hours, 1)} <small>h</small>`, sunshine.ratio === null ? '' : (sunshine.hours < 0.05 ? 'kein Sonnenschein' : `${Math.round(sunshine.ratio * 100)} % der möglichen Zeit`))}
    ${fact('☀️ UV-Index', uv ? String(uv.uv) : '–', uv ? `${uv.label}. ${uv.advice.short}` : 'Keine Angabe')}
    ${fact('💧 Luftfeuchte', range(day.humidity, (v) => formatNumber(v), ' %'), '')}
  </dl>`;
}

function renderHours(daily, hourly, day) {
  const items = day.temps.map((temp, h) => {
    if (temp === null) return '';
    const conditions = describeConditions({
      code: day.codes[h], rate: day.precip[h], snowCm: day.snow[h], cloudCover: day.clouds[h],
      sunMinutes: day.sunSec[h] === null ? null : day.sunSec[h] / 60, isDay: day.isDay[h]
    });
    const isWet = conditions.isWet && finite(day.precip[h]) && day.precip[h] > 0;
    let metric = '';
    if (isWet) metric = `<strong style="color:${describePhase(conditions.phase).color}">${formatRate(day.precip[h], { withUnit: false })} mm</strong>`;
    else if (day.pop[h] > 15) metric = `💧 ${Math.round(day.pop[h])} %`;
    else if (conditions.sunMin >= 15) metric = `☀️ ${conditions.sunMin} min`;
    return `<div class="hourly-item">
      <span class="hourly-time"><span class="ht-label">${h} Uhr</span></span>
      <span class="hourly-icon" role="img" aria-label="${escapeHtml(conditions.label)}">${conditions.icon}</span>
      <span class="hourly-temp">${degrees(temp)}</span>
      <span class="hourly-felt">gefühlt ${degrees(day.apparent[h])}</span>
      <span class="hourly-pop">${metric}</span>
      <span class="hourly-wind">💨 ${formatNumber(day.wind[h])} (${formatNumber(day.gusts[h])})</span>
    </div>`;
  }).join('');
  return section('Stunde für Stunde', items
    ? `<div class="hourly-scroll-container" role="region" tabindex="0" aria-label="Stunden des Tages, seitlich scrollbar">${items}</div>`
    : '<p class="chart-empty">Für diesen Tag liegen keine Stundenwerte vor.</p>', 'Wind und (Böen) in km/h');
}

const DAY_PARTS = [
  { name: 'Morgens', hint: '6 bis 11 Uhr', from: 6, to: 11 },
  { name: 'Mittags', hint: '11 bis 16 Uhr', from: 11, to: 16 },
  { name: 'Abends', hint: '16 bis 21 Uhr', from: 16, to: 21 },
  { name: 'Nachts', hint: '21 bis 6 Uhr', from: 21, to: 30 }
];

function renderDayPart(hourly, start, part) {
  const pick = (key) => slice(hourly, key, start, part.from, part.to);
  const during = (key) => sliceDuring(hourly, key, start, part.from, part.to);
  const temps = pick('temperature_2m');
  const name = `<h4>${part.name} <small>${part.hint}</small></h4>`;
  if (!known(temps).length) return `<li>${name}<p>Keine Angabe</p></li>`;
  const [amounts, snowAmounts, hourCodes] = ['precipitation', 'snowfall', 'weather_code'].map(during);
  const rain = sum(amounts);
  const snow = sum(snowAmounts);
  const hours = part.to - part.from;
  const codes = known(hourCodes);
  const isNight = part.from >= 21;
  const wetHours = known(amounts).filter((v) => v >= 0.1).length;
  // Gewitter und Glatteis bestimmen den Abschnitt, sonst der häufigste Zustand
  const severe = codes.find((c) => c >= 95) ?? hourCodes.find((c, i) => glazeLevel(c, amounts[i], snowAmounts[i]) === 2);
  const count = (c) => codes.filter((x) => x === c).length;
  const common = [...codes].sort((a, b) => count(b) - count(a) || b - a)[0] ?? null;
  const wetCode = codes.filter((c) => c >= 51).sort((a, b) => count(b) - count(a))[0];
  const conditions = describeConditions({
    code: severe ?? (wetHours ? (wetCode ?? common) : common),
    rate: wetHours ? Math.max(0.1, rain / wetHours) : 0,
    snowCm: snow === null ? null : snow / Math.max(1, wetHours),
    cloudCover: mean(pick('cloud_cover')),
    sunMinutes: isNight ? 0 : (sum(during('sunshine_duration')) ?? 0) / 60 / hours,
    isDay: !isNight
  });
  const amountText = rain >= 0.1 ? `${amount(rain)} mm${snow >= 0.5 ? `, ${formatNumber(snow)} cm Schnee` : ''}` : 'trocken';
  const pop = max(during('precipitation_probability'));
  return `<li>${name}
    <span class="day-part-icon" aria-hidden="true">${conditions.icon}</span>
    <strong>${range(temps, degrees)}</strong>
    <p>${escapeHtml(conditions.label)}<br>${amountText}${pop > 15 ? ` · ${Math.round(pop)} %` : ''}<br>Böen bis ${formatNumber(max(during('wind_gusts_10m')))} km/h</p></li>`;
}

function renderAir(hourly, day) {
  const pick = (key) => slice(hourly, key, day.start, 0, 24);
  const direction = describeDirection(meanDirection(day.wind.map((_, h) => pick('wind_direction_10m')[h])));
  const visibility = pick('visibility');
  const snowLine = snowLineWhenWet(hourly, day.start, day.start + 24);
  const km = (m) => (m >= 20000 ? 'über 20' : formatNumber(m / 1000, m < 5000 ? 1 : 0));
  const worst = min(visibility);
  return section('Höhe, Sicht und Luftdruck', `<dl class="fact-grid is-wide">
    ${fact('❄️ Nullgradgrenze', range(day.freezing, meters, ' m'), snowLine ? `Schnee ab ${range([snowLine.min, snowLine.max], meters, ' m')}` : 'Schnee fällt meist noch 200 bis 400 m tiefer')}
    ${fact('👁️ Sicht', worst === null ? '–' : `${km(worst)} km`, worst === null ? 'Keine Angabe' : `geringster Wert · Wolken im Mittel ${formatNumber(mean(day.clouds))} %`)}
    ${fact('⏲️ Luftdruck', range(pick('pressure_msl'), (v) => formatPressure(v), ' hPa'), `auf Meereshöhe · am Ort ${range(pick('surface_pressure'), (v) => formatPressure(v), ' hPa')}`)}
    ${fact('🧭 Windrichtung', direction ? `aus ${direction.name}` : 'wechselnd', direction ? 'vorherrschend' : 'keine vorherrschende Richtung')}
  </dl>`);
}

function renderSky(daily, dayIndex, dateKey) {
  const place = state.currentLocation;
  const offset = placeOffsetSec();
  const sun = describeSun(daily, dayIndex, offset);
  const twilight = getCivilTwilight(dateKey, place.lat, place.lon, offset);
  const moon = describeMoon(locationTimeMs(`${dateKey}T22:00`, offset));
  return section('Sonne und Mond', `<dl class="fact-grid is-wide">
    ${fact('🌅 Aufgang', sun?.sunrise || '–', twilight.dawn === '–' ? '' : `hell ab ${twilight.dawn}`)}
    ${fact('🌇 Untergang', sun?.sunset || '–', twilight.dusk === '–' ? '' : `dunkel ab ${twilight.dusk}`)}
    ${fact('⏳ Tageslicht', formatDuration(sun?.daylightHours), '')}
    ${fact(`${moon.icon} Mond`, escapeHtml(moon.name), `${moon.illumination} % beleuchtet`)}
  </dl>`);
}

/**
 * Hinweise für Tour, Rad und Kleidung zwischen 6 und 20 Uhr, heute nur für die Zeit, die noch kommt. Sie nennen Gefahren und
 * Werte, geben aber keine Tour frei.
 * @returns {{ hike: string, bike: string, clothes: string } | null} null, wenn der Tag vorbei ist
 */
export function describeOutdoorDay(daily, hourly, dayIndex, nowMs = Date.now()) {
  const day = getDayHours(daily, hourly, dayIndex);
  const isLeft = (h) => !(locationTimeMs(hourly.time[day.start + h + 1], placeOffsetSec()) <= nowMs);
  const left = day.temps.map((_, h) => h).filter(isLeft);
  const hours = left.filter((h) => h >= 6 && h < 20);
  if (!hours.length) return null;
  const isRunning = left.length < 24;
  const during = (series, list = hours) => list.map((h) => series[h]);
  const glazes = glazeByHour(day);
  const glaze = Math.max(...during(glazes, left));
  const storm = hours.find((h) => day.codes[h] >= 95);
  const gust = max(during(day.gusts));
  const rain = sum(during(day.precip));
  const snow = sum(during(day.snow)) ?? 0;
  const phase = phaseFromSnowShare(snowShareOf(snow, rain) ?? 0);
  const isSnow = phase === 'snow';
  const firstRain = hours.find((h) => day.precip[h] >= 0.3);
  const freezing = min(during(day.freezing));
  const [apparentLow, apparentHigh] = [min(during(day.apparent)), max(during(day.apparent))];
  const uv = describeUv(max(during(hourly.uv_index ? slice(hourly, 'uv_index', day.start, 0, 24) : [])));
  const place = state.currentLocation;
  if (rain === null || gust === null) return { hike: 'Für diesen Tag fehlen Stundenwerte.', bike: 'Für diesen Tag fehlen Stundenwerte.', clothes: 'Für diesen Tag fehlen Stundenwerte.' };

  const hike = [];
  if (storm !== undefined) {
    hike.push(isRunning && storm === hours[0]
      ? 'Das Modell rechnet jetzt mit Gewittern. Grate und Gipfel sofort verlassen.'
      : `Ab etwa ${storm} Uhr rechnet das Modell mit Gewittern. Vorher wieder unten sein, Grate und Gipfel meiden.`);
  }
  if (glaze) hike.push(glaze === 2 ? 'Gefrierender Regen: Wege und Stufen können spiegelglatt sein.' : 'Etwas gefrierender Sprühregen ist möglich, Fels und Stufen können vereisen.');
  if (gust >= 50) hike.push(`Böen bis ${Math.round(gust)} km/h, auf Graten mehr.`);
  if (storm === undefined && rain >= 0.5) {
    const noun = { snow: 'Schneefall', sleet: 'Regen und Schnee', rain: 'Regen' }[phase];
    if (firstRain === undefined) hike.push(`Zeitweise etwas ${noun}.`);
    else hike.push(`${noun} ${isRunning && firstRain === hours[0] ? 'schon jetzt' : `ab etwa ${firstRain} Uhr`}, Wege können rutschig sein.`);
  }
  if (place.isMountain && finite(freezing) && freezing < place.elevation) hike.push('Am Gipfel gibt es Frost, nasse Stellen können vereisen.');
  if (!hike.length) hike.push('Die Vorhersage nennt keine besonderen Gefahren durch das Wetter. Verhältnisse vor Ort und amtliche Warnungen prüfen.');

  const time = isRunning ? 'bis 20 Uhr' : 'zwischen 6 und 20 Uhr';
  const bike = [];
  const coldest = min(during(day.temps, left));
  if (glaze || (finite(coldest) && coldest <= 0 && sum(during(day.precip, left)) >= 0.3)) bike.push('Glätte ist möglich, vor allem auf Brücken und im Schatten.');
  if (rain >= 0.5) bike.push(isSnow ? `Schnee auf den Straßen: ${formatNumber(snow, 1)} cm Neuschnee ${time}.` : `Nasse Straßen: ${amount(rain)} mm ${time}.`);
  if (gust >= 40) bike.push(`Böen bis ${Math.round(gust)} km/h, Vorsicht bei Seitenwind.`);
  if (!bike.length) bike.push(`${time[0].toUpperCase()}${time.slice(1)} trocken und ohne starke Böen.`);

  const feltRange = `gefühlt ${formatTemp(apparentLow, { unit: state.unit })} bis ${formatTemp(apparentHigh, { unit: state.unit })}`;
  const clothes = [];
  if (!finite(apparentLow) || !finite(apparentHigh)) clothes.push('Keine Angabe zur gefühlten Temperatur.');
  else if (apparentHigh <= 0) clothes.push(`Winterlich warm anziehen, mit Mütze und Handschuhen (${feltRange}).`);
  else if (apparentHigh <= 10) clothes.push(`Warme Jacke und eine Schicht zum Ausziehen (${feltRange}).`);
  else if (apparentHigh <= 20) clothes.push(`Mehrere dünne Schichten (${feltRange}).`);
  else clothes.push(`Leichte Kleidung${apparentLow < 12 ? ', für kühle Stunden eine Jacke' : ''} (${feltRange}).`);
  if (rain >= 0.5) clothes.push('Regenschutz einpacken.');
  if (uv?.protection) clothes.push('Sonnenschutz nicht vergessen.');
  return { hike: hike.join(' '), bike: bike.join(' '), clothes: clothes.join(' ') };
}

function renderAdvice(daily, hourly, dayIndex) {
  const advice = describeOutdoorDay(daily, hourly, dayIndex);
  if (!advice) return '';
  const row = (icon, title, value) => `<li><span aria-hidden="true">${icon}</span><div><strong>${title}</strong><p>${escapeHtml(value)}</p></div></li>`;
  return section('Unterwegs an diesem Tag', `<ul class="day-advice">${row('🥾', 'Wandern', advice.hike)}${row('🚴', 'Radfahren und Laufen', advice.bike)}${row('🧥', 'Kleidung', advice.clothes)}</ul>`);
}

// --- Fenster ----------------------------------------------------------------------------------------------

function closeDayDetailModal() {
  const modal = byId('day-detail-modal');
  if (!modal) return;
  modal.style.display = 'none';
  ModalManager.close(modal);
}

function setupModal(modal) {
  if (modal.dataset.ready) return;
  modal.dataset.ready = 'true';
  byId('close-modal-btn')?.addEventListener('click', closeDayDetailModal);
  byId('day-modal-close-action')?.addEventListener('click', closeDayDetailModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeDayDetailModal(); });
}

export function openDayDetailModal(dayIndex, daily = state.weatherData?.daily, hourly = state.weatherData?.hourly) {
  const modal = byId('day-detail-modal');
  const dateKey = String(daily?.time?.[dayIndex] || '').slice(0, 10);
  if (!modal || !dateKey || !hourly?.time) return;
  setupModal(modal);
  const place = state.currentLocation;
  const day = getDayHours(daily, hourly, dayIndex);
  const summary = describeDay(daily, hourly, dayIndex);
  const isToday = dateKey === toLocationDateKey(Date.now(), placeOffsetSec());
  const date = parseLocalDateKey(dateKey).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });

  byId('modal-location-badge').textContent = `${place.isMountain ? '🏔️' : '📍'} ${placeWithHeight(place)}`;
  byId('modal-day-name').textContent = isToday ? `Heute, ${date}` : date;
  byId('modal-day-condition').textContent = `${summary.icon} ${summary.label}. ${summary.synopNote}`;
  byId('day-modal-body').innerHTML = [
    renderTiles(daily, day, dayIndex),
    renderHours(daily, hourly, day),
    section('Tagesabschnitte', `<ul class="day-parts">${DAY_PARTS.map((part) => renderDayPart(hourly, day.start, part)).join('')}</ul>`),
    renderAir(hourly, day),
    renderSky(daily, dayIndex, dateKey),
    renderAdvice(daily, hourly, dayIndex)
  ].join('');

  modal.style.display = 'flex';
  if (isToday) {
    const items = modal.querySelectorAll('.hourly-item');
    const current = /** @type {HTMLElement | undefined} */ (items[Number(toLocationClockHM(Date.now(), placeOffsetSec()).slice(0, 2))]);
    if (current) current.parentElement.scrollLeft = current.offsetLeft - current.parentElement.offsetLeft - 16;
  }
  ModalManager.open(modal, { onClose: closeDayDetailModal, initialFocus: byId('close-modal-btn') });
}
