/**
 * BEST WEATHER — Tagesverlauf in der Zehn-Tage-Liste
 *
 * Temperatur, Sonnenschein und Niederschlag stehen in drei Reihen über derselben Zeitachse. Finger, Maus und
 * Pfeiltasten zeigen die Werte einer Stunde.
 */

import { state } from '../core/state.js';
import { convertTemp, placeOffsetSec } from '../core/forecastIndex.js';
import { finite, formatNumber } from '../core/metrics.js';
import { describePhase, phaseFromCode } from '../core/physics/precipAndComfort.js';
import { phaseDuring } from '../core/physics/snowAtHeight.js';
import { toLocationClockHM } from '../core/timeUtils.js';

const HOURS = 24;
/** Mindesthöhe der Regenachse in mm, damit kleine Mengen auch klein aussehen. */
const RAIN_AXIS_MM = 2;
/** Kleinste Schrift der App (--text-xs); darunter wird die Wertezeile kürzer statt kleiner. */
const SMALLEST_TEXT_PX = 12;
/** Was dann entfällt, in dieser Reihenfolge: das Wort „Uhr“, das Regenrisiko */
const SHORTENED = ['is-short', 'is-tight'];

const across = (hour) => (Math.max(0, Math.min(HOURS, hour)) / HOURS) * 100;
const degrees = (celsius) => (finite(celsius) ? `${Math.round(convertTemp(celsius))}°` : '–');
const minutesOfSun = (day, h) => (day.sunSec[h] === null ? null : Math.round(day.sunSec[h] / 60));

/** Symbol und Farbe der Niederschlagsart einer Stunde; nennt der Wettercode keine, gilt die, die fallen würde. */
const phaseOfHour = (day, h) => describePhase(phaseFromCode(day.codes[h], { precipMm: day.precip[h], snowCm: day.snow[h] })
  ?? phaseDuring(state.weatherData, day.start + h + 1));

/** Weiche Kurve durch alle bekannten Werte; x in Stunden, y in Prozent von oben. */
function curve(points) {
  let path = `M${points[0].x} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    const c1 = [p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6];
    const c2 = [p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6];
    path += `C${[...c1, ...c2, p2.x, p2.y].map((v) => v.toFixed(2)).join(' ')}`;
  }
  return path;
}

/** `lowest` und `highest` sind die Tageswerte des Modells; sie liegen oft zwischen zwei vollen Stunden. */
function temperatureRow(temps, lowest, highest) {
  const points = temps.map((t, x) => ({ x, t })).filter((p) => finite(p.t));
  const [low, high] = [Math.min(...points.map((p) => p.t)), Math.max(...points.map((p) => p.t))];
  const span = Math.max(2, high - low);
  const drawn = points.map((p) => ({ ...p, y: ((high - p.t) / span) * 100 }));
  const path = curve(drawn);
  const label = (t, kind, value) => {
    const p = drawn.find((q) => q.t === t);
    return `<span class="dc-label is-${kind}" style="left:${Math.max(5, Math.min(95, across(p.x)))}%;top:${p.y.toFixed(1)}%">${degrees(finite(value) ? value : t)}</span>`;
  };
  return `<div class="dc-row dc-temp"><div class="dc-curve">
    <svg class="inline-day-svg" viewBox="0 0 ${HOURS} 100" preserveAspectRatio="none" aria-hidden="true">
      <path class="dc-fill" d="${path}L${drawn[drawn.length - 1].x} 118L${drawn[0].x} 118Z"/><path class="dc-line" d="${path}"/>
    </svg>${label(high, 'max', highest)}${high - low >= 1 ? label(low, 'min', lowest) : ''}</div></div>`;
}

/** Flächen für Nacht und Tag hinter allen Reihen, mit Symbol und Wort am oberen Rand. */
function skyZones(sunrise, sunset) {
  const zone = (kind, icon, name, from, to) => (to > from
    ? `<div class="dc-zone is-${kind}" style="left:${across(from)}%;width:${across(to) - across(from)}%" aria-hidden="true"><span><span>${icon}</span><b>${name}</b></span></div>` : '');
  return zone('night', '🌙', 'Nacht', 0, sunrise) + zone('day', '☀️', 'Tag', sunrise, sunset) + zone('night', '🌙', 'Nacht', sunset, HOURS);
}

/** Balken von Stunde zu Stunde; `values` in Prozent der Reihenhöhe. */
const barRow = (kind, values, colorOf = (/** @type {number} */ _hour) => '') => `<div class="dc-row dc-${kind}">${values.map((v, h) => `<i class="day-${kind}-bar${v > 0 ? ' is-filled' : ''}" data-hour="${h}" style="height:${Math.max(0, Math.min(100, v || 0)).toFixed(0)}%${colorOf(h)}"></i>`).join('')}</div>`;

const readoutText = (day, h) => {
  const sun = minutesOfSun(day, h);
  const [amount, chance] = [day.precip[h], day.pop[h]];
  return {
    time: `${h} bis ${h + 1}`,
    temp: degrees(day.temps[h]),
    sun: sun === null ? '–' : `${sun} min`,
    rain: amount === null ? '–' : `${formatNumber(amount, 1)} mm`,
    chance: amount === null || chance === null ? '' : ` (${Math.round(chance)} %)`,
    rainIcon: amount >= 0.1 || chance >= 10 ? phaseOfHour(day, h).icon : '💧'
  };
};

/**
 * Zeichnet den Tag in `card`.
 * @param {HTMLElement} card
 * @param {{ day: ReturnType<typeof import('../core/dayData.js').getDayHours>, midnightTemp?: number | null, isToday?: boolean, low?: number, high?: number }} data
 *   midnightTemp: Temperatur um 24 Uhr; low und high: tiefste und höchste Temperatur des Tages
 */
export function renderDayChart(card, { day, midnightTemp = null, isToday = false, low = NaN, high = NaN }) {
  const temps = [...day.temps, midnightTemp];
  if (temps.filter(finite).length < 3) {
    card.innerHTML = '<p class="chart-empty">Für diesen Tag liegen keine Stundenwerte vor.</p>';
    return;
  }
  const hasSun = day.sunSec.some((v) => v !== null);
  const rainTop = Math.max(RAIN_AXIS_MM, ...day.precip.filter(finite));
  const hasRain = day.precip.some((v) => v >= 0.1);
  const hasSunTimes = day.sunrise !== null && day.sunset > day.sunrise;
  const [nowH, nowM] = toLocationClockHM(Date.now(), placeOffsetSec()).split(':').map(Number);
  const now = across(nowH + nowM / 60);

  card.innerHTML = `
    <div class="day-chart-hud">
      <span class="dch-idle">Diagramm berühren für genaue Werte</span>
      <span class="dch-active" hidden>
        <strong class="dch-val-time"><span class="dch-val-hours"></span><span class="dch-unit"> Uhr</span></strong><span>🌡️ <span class="dch-val-temp"></span></span>
        <span>☀️ <span class="dch-val-sun"></span></span><span><span class="dch-precip-icon">💧</span> <span class="dch-val-precip"><span class="dch-val-rain"></span><span class="dch-val-chance"></span></span></span>
      </span>
    </div>
    <div class="day-chart${hasSunTimes ? ' has-sky' : ''}">
      <div class="dc-icons" aria-hidden="true"><span class="dc-temp">🌡️</span>${hasSun ? '<span class="dc-sun">☀️</span>' : ''}${hasRain ? '<span class="dc-precip">💧</span>' : ''}</div>
      <div class="day-chart-svg-wrap" role="slider" tabindex="0" aria-label="Tagesverlauf Stunde für Stunde" aria-valuemin="0" aria-valuemax="${HOURS - 1}">
        ${hasSunTimes ? skyZones(day.sunrise, day.sunset) : ''}
        <i class="dc-hour" hidden></i>
        ${isToday ? `<i class="dc-now" style="left:${now}%"><b class="${now < 8 ? 'is-first' : (now > 92 ? 'is-last' : '')}">Jetzt</b></i>` : ''}
        ${temperatureRow(temps, low, high)}
        ${hasSun ? barRow('sun', day.sunSec.map((v) => (v / 3600) * 100)) : ''}
        ${hasRain ? barRow('precip', day.precip.map((v) => (v / rainTop) * 100), (h) => (day.precip[h] > 0 ? `;--c:${phaseOfHour(day, h).color}` : '')) : ''}
      </div>
      <div class="dc-axis" aria-hidden="true">${Array.from({ length: 9 }, (_, i) => i * 3).map((h) => `<span${h % 6 ? ' class="is-minor"' : ''} style="left:${across(h)}%">${h}</span>`).join('')}</div>
    </div>
    ${hasSunTimes ? `<p class="dc-suntimes"><span>🌅 Aufgang ${day.sunriseText}</span><span>🌇 Untergang ${day.sunsetText}</span></p>` : ''}`;
  setupReadout(card, day);
}

/**
 * Hält die Werte einer Stunde in einer Zeile. Maßgeblich ist der längste Text des Tages: Er bestimmt Schriftgröße und Platz jeder
 * Angabe, deshalb springt beim Ziehen nichts.
 */
function fitReadout(row, texts, write) {
  const parts = /** @type {HTMLElement[]} */ ([...row.children]);
  const longest = (key) => texts.reduce((best, r) => (r[key].length > best.length ? r[key] : best), '');
  row.classList.remove(...SHORTENED);
  row.style.fontSize = '';
  parts.forEach((part) => { part.style.minWidth = ''; });
  write({ ...texts[0], ...Object.fromEntries(['time', 'temp', 'sun', 'rain', 'chance'].map((key) => [key, longest(key)])) });

  const isTooWide = () => row.scrollWidth > row.clientWidth;
  const shrink = () => {
    row.style.fontSize = '';
    for (let size = parseFloat(getComputedStyle(row).fontSize); isTooWide() && size > SMALLEST_TEXT_PX;) {
      size = Math.max(SMALLEST_TEXT_PX, size - 0.5);
      row.style.fontSize = `${size}px`;
    }
  };
  shrink();
  for (const step of SHORTENED) {
    if (!isTooWide()) break;
    row.classList.add(step);
    shrink();
  }
  const widths = parts.map((part) => part.getBoundingClientRect().width);
  parts.forEach((part, i) => { part.style.minWidth = `${widths[i]}px`; });
}

function setupReadout(card, day) {
  const plot = /** @type {HTMLElement} */ (card.querySelector('.day-chart-svg-wrap'));
  const [idle, active, band] = ['.dch-idle', '.dch-active', '.dc-hour'].map((s) => /** @type {HTMLElement} */ (card.querySelector(s)));
  const set = (name, value) => { card.querySelector(name).textContent = value; };
  const texts = Array.from({ length: HOURS }, (_, h) => readoutText(day, h));
  let selected = 12;
  let fittedFor = '';

  const describe = (h) => {
    const r = texts[h];
    plot.setAttribute('aria-valuenow', String(h));
    plot.setAttribute('aria-valuetext', `${h} bis ${h + 1} Uhr: ${r.temp}, ${r.sun} Sonne, ${r.rain}${r.chance} Niederschlag`);
    return r;
  };
  const write = (r) => {
    set('.dch-val-hours', r.time);
    set('.dch-val-temp', r.temp);
    set('.dch-val-sun', r.sun);
    set('.dch-precip-icon', r.rainIcon);
    set('.dch-val-rain', r.rain);
    set('.dch-val-chance', r.chance);
  };
  const show = (hour) => {
    selected = Math.max(0, Math.min(HOURS - 1, hour));
    idle.hidden = true;
    active.hidden = band.hidden = false;
    // Neu einpassen, wenn das Gerät gedreht oder die Schriftgröße geändert wurde
    const space = `${active.clientWidth} ${getComputedStyle(document.documentElement).fontSize}`;
    if (space !== fittedFor) fitReadout(active, texts, write);
    fittedFor = space;
    write(describe(selected));
    band.style.left = `${across(selected)}%`;
  };
  const showAt = (/** @type {PointerEvent} */ e) => {
    const box = plot.getBoundingClientRect();
    show(Math.floor(((e.clientX - box.left) / box.width) * HOURS));
  };
  plot.addEventListener('pointerdown', showAt);
  plot.addEventListener('pointermove', showAt);
  // Nach einer Berührung bleibt der Wert stehen, mit der Maus springt die Anzeige zurück
  plot.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return;
    idle.hidden = false;
    active.hidden = band.hidden = true;
  });
  plot.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -HOURS, End: HOURS }[e.key];
    if (!step) return;
    e.preventDefault();
    show(selected + (active.hidden ? 0 : step));
  });
  describe(selected);
}
