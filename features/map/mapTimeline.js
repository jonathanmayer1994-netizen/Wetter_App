/**
 * BEST WEATHER — Zeitleiste der Karte
 *
 * Eine Stunde Rückblick und 3, 12 oder 48 Stunden Vorhersage (mapRange.js); der Regen endet mit dem letzten Lauf von ICON-D2 etwas früher.
 * Die Zeitschritte sind erst 5, dann 15 und 60 Minuten lang, auf der Leiste ist trotzdem jede Stunde gleich breit.
 * Radarbilder gehören zu ihrer Messzeit, Modellwerte zur vollen Stunde; jede Minute rückt die Leiste auf jetzt. Alle Uhrzeiten sind
 * Ortszeiten des gewählten Ortes.
 */

import { formatRate } from '../../core/conditions.js';
import { bindDrag } from '../../core/dragArea.js';
import { closestRadarFrame } from '../../core/dwdRadar.js';
import { convertTemp, placeOffsetSec } from '../../core/forecastIndex.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { addCalendarDays, shortDate, toLocationClockHM, toLocationDateKey } from '../../core/timeUtils.js';
import { setIconText } from '../../core/uiIcons.js';
import { AlpineStorage } from '../../storage.js';
import { updateMapSolarTransition } from '../mapSolar.js';
import { DwdRadarStore } from './dwdRadarStore.js';
import { nextTempo, startPlayer, stopPlayer } from './mapPlayer.js';
import { MAP_RANGES, currentRange } from './mapRange.js';
import { mapBounds, pointWeather } from './mapWeather.js';
import { ModelGrid } from './modelGrid.js';
import { hasRadarAt, loadedRadarFrames, refreshRadar } from './radarLoader.js';
import { RainField } from './rainField.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Älter darf eine Messung für „Jetzt“ nicht sein; bis zur Veröffentlichung vergehen einige Minuten. */
const LIVE_RADAR_MAX_AGE_MS = 20 * MINUTE;
/** Erst laden, wenn die Karte zur Ruhe gekommen ist */
const FOLLOW_DELAY_MS = 500;

/** @typedef {{ minuteOffset: number, timestampMs: number, radarPath: string, kind: 'measured' | 'nowcast' | 'model', isLive: boolean, isFullHour: boolean, measuredAtMs: number | null }} MapFrame */

/** @typedef {(spec: any, options: { isFast?: boolean }) => void} FrameRenderer zeichnet Karte und Anzeigen eines Zeitpunkts */
/** @type {FrameRenderer} */
let renderFrame = () => {};
/** @param {FrameRenderer} fn */
export function setTimelineRenderer(fn) {
  renderFrame = fn;
}

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el && el.textContent !== text) el.textContent = text;
};

// --- Zeitschritte --------------------------------------------------------------------------------------

/**
 * Zeitschritte der Leiste: Rückblick und die nächsten drei Stunden in Minuten ab jetzt, danach volle Stunden.
 * @param {ReturnType<typeof loadedRadarFrames>} radarFrames
 * @param {number} nowMs
 * @param {{ hours?: number, reachMs?: number }} [options] Zeitraum und Ende der Vorhersage, falls sie nicht so weit reicht
 * @returns {MapFrame[]}
 */
export function buildFrames(radarFrames, nowMs, { hours = 48, reachMs = Infinity } = {}) {
  const measured = radarFrames.filter((f) => !f.isNowcast);
  const nowcast = radarFrames.filter((f) => f.isNowcast);
  const frame = (ms, source, kind, extra = {}) => ({
    minuteOffset: Math.round((ms - nowMs) / MINUTE), timestampMs: ms, radarPath: source?.path || '', kind: source ? kind : 'model',
    isLive: false, isFullHour: false, measuredAtMs: kind === 'measured' ? (source?.timeMs ?? null) : null, ...extra
  });
  const frames = [];
  for (const minutes of [-60, -45, -30, -15]) {
    const ms = nowMs + minutes * MINUTE;
    frames.push(frame(ms, closestRadarFrame(measured, ms), 'measured'));
  }
  frames.push(frame(nowMs, closestRadarFrame(measured, nowMs, LIVE_RADAR_MAX_AGE_MS), 'measured', { isLive: true }));
  for (let minutes = 5; minutes <= 180; minutes += minutes < 90 ? 5 : 15) {
    const ms = nowMs + minutes * MINUTE;
    frames.push(frame(ms, closestRadarFrame(nowcast, ms), 'nowcast'));
  }
  const rangeEnd = nowMs + hours * HOUR;
  const last = Math.min(rangeEnd, reachMs);
  for (let ms = Math.ceil((nowMs + 195 * MINUTE) / HOUR) * HOUR; ms <= last; ms += HOUR) frames.push(frame(ms, null, 'model', { isFullHour: true }));
  if (rangeEnd <= reachMs && frames[frames.length - 1].timestampMs < rangeEnd) frames.push(frame(rangeEnd, null, 'model'));
  return frames;
}

/** Stelle eines Zeitpunkts in der Leiste, auch zwischen zwei Schritten. */
export function frameIndexForTime(frames, ms) {
  if (!frames.length || ms <= frames[0].timestampMs) return 0;
  const after = frames.findIndex((f) => f.timestampMs >= ms);
  if (after < 0) return frames.length - 1;
  const [t0, t1] = [frames[after - 1].timestampMs, frames[after].timestampMs];
  return after - 1 + (ms - t0) / (t1 - t0);
}

/** Zeitpunkt an einer beliebigen Stelle der Leiste und die beiden Zeitschritte daneben. */
export function getInterpolatedRadarSpec(floatIdx) {
  const frames = state.map.unifiedRadarFrames;
  if (!frames?.length) return null;
  const position = Math.max(0, Math.min(frames.length - 1, finite(floatIdx) ? floatIdx : 0));
  const index = Math.floor(position);
  const share = position - index;
  const nearestIdx = Math.round(position);
  if (share <= 0.001 || share >= 0.999) {
    const frame = frames[nearestIdx];
    return { floatIdx: position, nearestIdx, frame, frameA: frame, frameB: null, morphAlpha: 0 };
  }
  const [a, b] = [frames[index], frames[index + 1]];
  const near = share < 0.5 ? a : b;
  const minutes = a.minuteOffset + (b.minuteOffset - a.minuteOffset) * share;
  const frame = {
    ...near, minuteOffset: minutes, timestampMs: Math.round(a.timestampMs + (b.timestampMs - a.timestampMs) * share),
    isLive: Math.abs(minutes) < 0.5, isFullHour: false
  };
  return { floatIdx: position, nearestIdx, frame, frameA: a, frameB: b, morphAlpha: share };
}

export const getActiveInterpolatedRadarSpec = () => getInterpolatedRadarSpec(state.map.radarFloatIndex);

/** Tag, Uhrzeit und Abstand zu jetzt in Worten. */
export function describeFrameTime(frame, nowMs = Date.now(), offsetSec = placeOffsetSec()) {
  const dateKey = toLocationDateKey(frame.timestampMs, offsetSec);
  const today = toLocationDateKey(nowMs, offsetSec);
  const names = { [addCalendarDays(today, -1)]: 'Gestern', [today]: 'Heute', [addCalendarDays(today, 1)]: 'Morgen' };
  const day = names[dateKey] || shortDate(dateKey);
  const minutes = Math.round(frame.minuteOffset);
  let relative = 'Jetzt';
  if (minutes < 0) relative = `vor ${-minutes} min`;
  else if (minutes >= 240) relative = `+${Math.round(minutes / 60)} h`;
  else if (minutes >= 60) relative = minutes % 60 ? `+${Math.floor(minutes / 60)} h ${minutes % 60} min` : `+${minutes / 60} h`;
  else if (minutes > 0) relative = `+${minutes} min`;
  return { day, clock: toLocationClockHM(frame.timestampMs, offsetSec), relative, isNow: minutes === 0, dateKey };
}

// --- Radar laden -----------------------------------------------------------------------------------------

let minuteTimer = null;
let isScrubbing = false;

const isRainShown = () => (state.map.activeOverlay || 'precip') === 'precip' && Boolean(state.map.instance);
const currentReach = () => (isRainShown() ? RainField.reachMs(mapBounds()) : Infinity);
let shownReach = Infinity;

/** Passt das Ende der Leiste an, wenn ein neuer Lauf, ein anderer Ausschnitt oder eine andere Ebene weiter oder kürzer reicht. */
export function syncTimelineReach() {
  if (state.map.unifiedRadarFrames.length && currentReach() !== shownReach) realignRadarTimelineTimestamps();
}

/** Rückt die Leiste auf jetzt. Steht sie auf „Jetzt“, bleibt sie dort, sonst auf derselben Uhrzeit. */
export function realignRadarTimelineTimestamps(nowMs = Date.now()) {
  const current = getActiveInterpolatedRadarSpec();
  shownReach = currentReach();
  const frames = buildFrames(loadedRadarFrames(), nowMs, { hours: currentRange().hours, reachMs: shownReach });
  const liveIndex = frames.findIndex((f) => f.isLive);
  state.map.unifiedRadarFrames = frames;
  state.map.liveRadarIndex = liveIndex;
  const wasLive = !current || current.frame.isLive;
  const slider = /** @type {HTMLInputElement | null} */ (byId('radar-time-slider'));
  if (slider) slider.max = String((frames[frames.length - 1].timestampMs - frames[0].timestampMs) / MINUTE);
  positionMapAxisTicks();
  const index = wasLive ? liveIndex : frameIndexForTime(frames, current.frame.timestampMs);
  const shown = getInterpolatedRadarSpec(index);
  if (isRainShown()) for (const frame of [shown.frameA, shown.frameB]) if (frame?.radarPath) DwdRadarStore.decodeNow(frame.radarPath);
  showUnifiedRadarFrame(index);
}

/** Entpackt die Bilder nacheinander, damit das Ziehen der Leiste nicht stockt: zuerst jetzt, dann die Zukunft. */
function preloadRadar() {
  if (state.activeTab !== 'tab-map' || document.hidden) return;
  const live = state.map.liveRadarIndex;
  const frames = state.map.unifiedRadarFrames;
  for (const frame of [...frames.slice(live), ...frames.slice(0, live)]) if (frame.radarPath) DwdRadarStore.request(frame.radarPath);
}

/** Radarbilder kommen alle fünf Minuten; öfter lädt die Karte sie nicht. */
export function ensureFreshMapRadar(force = false) {
  if (!minuteTimer) {
    minuteTimer = setInterval(() => {
      if (state.activeTab === 'tab-map' && !document.hidden && !state.map.radarPlaying && !isScrubbing) ensureFreshMapRadar();
    }, MINUTE);
  }
  realignRadarTimelineTimestamps();
  if (!state.map.instance) return Promise.resolve();
  return refreshRadar(mapBounds(), { force }).then((isNew) => {
    if (!isNew) return;
    realignRadarTimelineTimestamps();
    preloadRadar();
  });
}

let followTimer = null;
/** Nach dem Verschieben der Karte: Ende der Leiste anpassen und, wenn sie über die Radarbilder hinausragt, neue laden. */
export function followMap() {
  syncTimelineReach();
  clearTimeout(followTimer);
  followTimer = setTimeout(() => {
    if (state.activeTab === 'tab-map' && !document.hidden && isRainShown()) ensureFreshMapRadar();
  }, FOLLOW_DELAY_MS);
}

// --- Anzeige ------------------------------------------------------------------------------------------------

const KIND_LABELS = { measured: 'Radarmessung', nowcast: 'Radar-Vorhersage', model: 'Wettermodell' };
const TICK_GAP = 6;

/** Stelle eines Zeitpunkts auf der Leiste, 0 bis 1 */
function shareOf(ms) {
  const frames = state.map.unifiedRadarFrames;
  const startMs = frames[0].timestampMs;
  return Math.max(0, Math.min(1, (ms - startMs) / Math.max(1, frames[frames.length - 1].timestampMs - startMs)));
}
const percent = (/** @type {number} */ share) => `${(share * 100).toFixed(2)}%`;

/** Der Regler zählt Minuten ab dem Anfang der Leiste. */
function positionOf(slider) {
  const frames = state.map.unifiedRadarFrames;
  return frames.length ? frameIndexForTime(frames, frames[0].timestampMs + Number(slider.value) * MINUTE) : 0;
}

/** Ob in der Kartenmitte das Radar misst und geladen ist; nur dann stammen Bild und Leiste von ihm. */
function hasRadarHere() {
  const center = state.map.instance?.getCenter();
  return (state.map.activeOverlay || 'precip') === 'precip' && Boolean(center) && hasRadarAt(center.lat, center.lng);
}

let paintedLine = { frames: null, hasRadar: false };

/** Färbt die Leiste danach, woher das Bild stammt: Messung, Radar-Vorhersage oder Wettermodell. */
function paintLine(hasRadar) {
  const frames = state.map.unifiedRadarFrames;
  if (paintedLine.frames === frames && paintedLine.hasRadar === hasRadar) return;
  paintedLine = { frames, hasRadar };
  const parts = [];
  frames.forEach((frame, i) => {
    const kind = hasRadar ? frame.kind : 'model';
    const last = parts[parts.length - 1];
    if (last?.kind === kind) last.to = i;
    else parts.push({ kind, from: last ? last.to : 0, to: i });
  });
  byId('map-line')?.replaceChildren(...parts.map(({ kind, from, to }) => {
    const part = document.createElement('span');
    part.dataset.kind = kind;
    const [left, right] = [from, to].map((i) => shareOf(frames[i].timestampMs));
    Object.assign(part.style, { left: percent(left), width: percent(right - left) });
    return part;
  }));
}

/** Fehlt der Niederschlag dieses Zeitpunkts nur, weil er noch lädt? */
const isRainPending = ({ frame }) => isRainShown() && (!hasRadarHere() || frame.kind === 'model') && RainField.isPending(frame.timestampMs, mapBounds());

/** Woher der gezeigte Niederschlag stammt; solange die Vorhersage noch lädt, sagt das Feld das. */
export function updateKindChip(spec = getActiveInterpolatedRadarSpec()) {
  const chip = byId('radar-mode-chip');
  if (!chip || !spec) return;
  const kind = hasRadarHere() ? spec.frame.kind : 'model';
  setText('radar-mode-chip', isRainPending(spec) ? 'Wird geladen …' : KIND_LABELS[kind]);
  chip.dataset.kind = kind;
}

function updateTimelineUI(spec, { skipNeedle = false } = {}) {
  const { frame } = spec;
  const time = describeFrameTime(frame);
  const hasRadar = hasRadarHere();
  const kind = hasRadar ? frame.kind : 'model';
  setText('radar-time-display', `${time.day}, ${time.clock} Uhr`);
  setText('map-relative', time.relative);
  updateKindChip(spec);
  paintLine(hasRadar);
  if (!skipNeedle) byId('ms-scrubber-needle')?.style.setProperty('left', percent(shareOf(frame.timestampMs)));
  if (!state.map.radarPlaying) byId('radar-time-slider')?.setAttribute('aria-valuetext', `${time.day}, ${time.clock} Uhr, ${time.relative}, ${KIND_LABELS[kind]}`);
}

/** Beschriftet die Leiste. Was auf schmalen Bildschirmen aneinanderstieße, fällt weg; „Jetzt“ und das Ende gehen vor. */
function positionMapAxisTicks() {
  const frames = state.map.unifiedRadarFrames;
  const box = byId('ms-axis-ticks');
  if (!box || !frames?.length) return;
  const nowMs = frames[state.map.liveRadarIndex].timestampMs;
  const endMs = frames[frames.length - 1].timestampMs;
  const label = (ms) => `+${Math.round((ms - nowMs) / HOUR)} h`;
  const hours = currentRange().ticks.map((h) => nowMs + h * HOUR).filter((ms) => ms < endMs);
  const ticks = [{ ms: nowMs, text: 'Jetzt' }, { ms: endMs, text: label(endMs) }, ...hours.map((ms) => ({ ms, text: label(ms) }))];
  const taken = [];
  box.replaceChildren();
  for (const { ms, text } of ticks) {
    const tick = document.createElement('span');
    tick.textContent = text;
    tick.classList.toggle('is-now', ms === nowMs);
    box.append(tick);
    const width = tick.offsetWidth;
    const left = Math.max(0, Math.min(box.clientWidth - width, shareOf(ms) * box.clientWidth - width / 2));
    // In Prozent, damit die Beschriftung auch dann in der Leiste bleibt, wenn diese eben schmaler wird
    tick.style.left = `clamp(0px, ${percent(shareOf(ms))} - ${width / 2}px, 100% - ${width}px)`;
    if (taken.some(([from, to]) => left < to + TICK_GAP && left + width > from - TICK_GAP)) tick.remove(); else taken.push([left, left + width]);
  }
}

/** Lädt, was einem Zeitpunkt noch fehlt. */
function requestValues(ms, isFast) {
  if (!state.map.instance) return;
  ModelGrid.request(mapBounds(), { ms, delayMs: 120, isFast });
  if (isRainShown()) RainField.request(mapBounds(), ms, 120);
}

/** @param {number} index @param {{ isFast?: boolean, skipNeedle?: boolean, skipSlider?: boolean }} [options] */
export function showUnifiedRadarFrame(index, options = {}) {
  const spec = getInterpolatedRadarSpec(index);
  if (!spec) return;
  state.map.radarFloatIndex = spec.floatIdx;
  state.map.radarIndex = spec.nearestIdx;
  const slider = /** @type {HTMLInputElement | null} */ (byId('radar-time-slider'));
  if (slider && !options.skipSlider) slider.value = String((spec.frame.timestampMs - state.map.unifiedRadarFrames[0].timestampMs) / MINUTE);
  updateTimelineUI(spec, options);
  updateMapSolarTransition(spec.frame.timestampMs);
  refreshScrubberHud(spec);
  requestValues(spec.frame.timestampMs, options.isFast);
  renderFrame(spec, options);
}

// --- Vorschau beim Ziehen -----------------------------------------------------------------------------------

const PHASE_ICONS = { snow: '❄️', sleet: '🌨️', rain: '🌧️', freezing_rain: '🧊' };
export const formatMapTemp = (celsius, digits = 0) => (finite(celsius) ? `${formatNumber(convertTemp(celsius), digits)}°` : '–');
let lastMilestone = null;

const hud = () => byId('radar-floating-scrubber-hud');

/** Aktualisiert die offene Vorschau mit denselben Werten wie Karte und Ortskarte. */
function refreshScrubberHud(spec) {
  const el = hud();
  if (!el?.classList.contains('is-active')) return;
  const time = describeFrameTime(spec.frame);
  const weather = pointWeather(spec);
  setText('rfh-time-label', `${time.day}, ${time.clock}`);
  setText('rfh-rel-badge', time.relative);
  setIconText(byId('rfh-weather-icon'), weather.icon);
  setText('rfh-weather-temp', formatMapTemp(weather.temp));
  const phase = PHASE_ICONS[weather.phase];
  setIconText(byId('rfh-weather-precip'), `${phase ? `${phase} ` : ''}${formatRate(weather.rate)}`);
  setText('rfh-weather-wind', finite(weather.wind) ? `${Math.round(weather.wind)} km/h` : '–');
  placeScrubberHud(spec);
}

function placeScrubberHud({ nearestIdx, frame }) {
  const el = hud();
  const frames = state.map.unifiedRadarFrames;
  if (!el || !frames.length) return;
  byId('ms-scrubber-needle')?.style.setProperty('left', percent(shareOf(frame.timestampMs)));
  const trackWidth = el.parentElement?.clientWidth || 320;
  const middle = shareOf(frame.timestampMs) * trackWidth;
  const left = Math.max(0, Math.min(trackWidth - el.offsetWidth, middle - el.offsetWidth / 2));
  el.style.transform = `translate3d(${left.toFixed(1)}px, 0, 0)`;
  byId('rfh-arrow')?.style.setProperty('left', `${Math.max(14, Math.min(el.offsetWidth - 14, middle - left)).toFixed(1)}px`);

  // Kurzes Tippen an „Jetzt“, nach einem Tag und am Ende
  const minutes = frames[nearestIdx].minuteOffset;
  const milestone = nearestIdx === state.map.liveRadarIndex ? 'now' : [1440, frames.at(-1).minuteOffset].find((m) => Math.abs(minutes - m) < 30) || null;
  if (milestone && milestone !== lastMilestone) navigator.vibrate?.(8);
  lastMilestone = milestone;
}

function showScrubberHud() {
  hud()?.classList.add('is-active');
  byId('ms-scrubber-needle')?.classList.add('is-active');
  const spec = getActiveInterpolatedRadarSpec();
  if (spec) refreshScrubberHud(spec);
}

function hideScrubberHud() {
  hud()?.classList.remove('is-active');
  byId('ms-scrubber-needle')?.classList.remove('is-active');
  lastMilestone = null;
}

// --- Bedienung -------------------------------------------------------------------------------------------------

let areControlsBound = false;
export function setupUnifiedRadarControls() {
  if (areControlsBound) return;
  areControlsBound = true;
  setupSlider();
  setupDock();
  setupRanges();
  byId('radar-play-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleRadarPlay();
  });
  byId('map-tempo-btn')?.addEventListener('click', nextTempo);
  // Die Leiste wird auch schmaler, wenn beim Abspielen der Tempo-Knopf erscheint
  const ticks = byId('ms-axis-ticks');
  if (ticks) new ResizeObserver(positionMapAxisTicks).observe(ticks);
}

function setupSlider() {
  const slider = /** @type {HTMLInputElement | null} */ (byId('radar-time-slider'));
  const track = slider?.closest('.map-track');
  if (!slider || !(track instanceof HTMLElement)) return;
  let pending = 0;
  const draw = () => {
    pending = 0;
    showUnifiedRadarFrame(positionOf(slider), { isFast: isScrubbing, skipNeedle: isScrubbing, skipSlider: true });
  };
  // Pfeiltasten und Vorlesehilfen bedienen den Regler selbst, Finger und Maus die ganze Leiste
  slider.addEventListener('input', () => {
    stopPlayer();
    const spec = getInterpolatedRadarSpec(positionOf(slider));
    if (spec) placeScrubberHud(spec);
    if (!pending) pending = requestAnimationFrame(draw);
  });
  slider.addEventListener('change', () => { if (!isScrubbing) draw(); });
  bindDrag(track, {
    onStart: () => {
      stopPlayer();
      isScrubbing = true;
      showScrubberHud();
    },
    onMove: (share) => {
      slider.value = String(share * Number(slider.max));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    },
    onEnd: () => {
      cancelAnimationFrame(pending);
      isScrubbing = false;
      hideScrubberHud();
      draw();
    }
  });
}

function setupDock() {
  const toggle = byId('radar-player-toggle-btn');
  const dock = byId('radar-floating-controls');
  toggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isCollapsed = dock.classList.toggle('is-collapsed');
    toggle.setAttribute('aria-expanded', String(!isCollapsed));
  });
}

/** Ein Zeitraum gilt für Leiste, Abspielen und Laden. Liegt der gezeigte Zeitpunkt nicht mehr darin, springt die Karte auf jetzt. */
function chooseRange(hours) {
  const wasPlaying = state.map.radarPlaying;
  const shownMs = getActiveInterpolatedRadarSpec()?.frame.timestampMs;
  stopPlayer();
  state.map.rangeHours = hours;
  AlpineStorage.safeSetItem('bw_map_range_hours', hours);
  realignRadarTimelineTimestamps();
  const frames = state.map.unifiedRadarFrames;
  if (shownMs > frames[frames.length - 1].timestampMs) showUnifiedRadarFrame(state.map.liveRadarIndex);
  if (wasPlaying) play({ keepTempo: true });
}

function setupRanges() {
  const box = byId('map-ranges');
  if (!box) return;
  const mark = () => box.querySelectorAll('button').forEach((button) => {
    button.setAttribute('aria-pressed', String(Number(button.dataset.rangeHours) === currentRange().hours));
  });
  mark();
  box.addEventListener('click', (e) => {
    const button = e.target instanceof Element ? /** @type {HTMLElement | null} */ (e.target.closest('[data-range-hours]')) : null;
    const range = MAP_RANGES.find(({ hours }) => hours === Number(button?.dataset.rangeHours));
    if (!range || range === currentRange()) return;
    chooseRange(range.hours);
    mark();
  });
}

const showTime = (ms) => showUnifiedRadarFrame(frameIndexForTime(state.map.unifiedRadarFrames, ms), { isFast: true });

/** Liegen die Werte eines Zeitpunkts vor? Wenn nicht, lädt die Karte sie und sagt es an der Leiste. */
function isReadyToShow(ms) {
  const spec = getInterpolatedRadarSpec(frameIndexForTime(state.map.unifiedRadarFrames, ms));
  if (!spec || !state.map.instance) return true;
  const isReady = isRainShown() ? !isRainPending(spec) : Boolean(ModelGrid.fieldAt(ms, mapBounds()));
  if (!isReady) {
    requestValues(ms, true);
    updateKindChip(spec);
  }
  return isReady;
}

export { stopPlayer as stopRadarAnimation };

function play(options) {
  const spec = getActiveInterpolatedRadarSpec();
  if (spec) startPlayer(spec.frame.timestampMs, { show: showTime, isReady: isReadyToShow }, options);
}

export function toggleRadarPlay() {
  if (state.map.radarPlaying) {
    stopPlayer();
    showUnifiedRadarFrame(state.map.radarFloatIndex);
    return;
  }
  play();
}

export function stepRadar(delta) {
  const count = state.map.unifiedRadarFrames.length;
  if (count) showUnifiedRadarFrame((Math.round(state.map.radarFloatIndex) + delta + count) % count);
}
