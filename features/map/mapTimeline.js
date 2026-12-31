/**
 * BEST WEATHER — Zeitleiste der Karte
 *
 * Eine Stunde Rückblick und bis zu 48 Stunden Vorhersage; der Regen endet mit dem letzten Lauf von ICON-D2 etwas früher.
 * Radarbilder gehören zu ihrer Messzeit, Modellwerte zur vollen Stunde; jede Minute rückt die Leiste auf jetzt. Alle Uhrzeiten sind
 * Ortszeiten des gewählten Ortes.
 */

import { formatRate } from '../../core/conditions.js';
import { bindDrag } from '../../core/dragArea.js';
import { buildRadarUrl, closestRadarFrame, isInRadarCoverage, parseRadarResponse } from '../../core/dwdRadar.js';
import { convertTemp, placeOffsetSec } from '../../core/forecastIndex.js';
import { finite, formatNumber } from '../../core/metrics.js';
import { state } from '../../core/state.js';
import { addCalendarDays, shortDate, toLocationClockHM, toLocationDateKey } from '../../core/timeUtils.js';
import { setIconText } from '../../core/uiIcons.js';
import { resilientFetch } from '../../httpClient.js';
import { AlpineStorage } from '../../storage.js';
import { updateMapSolarTransition } from '../mapSolar.js';
import { DwdRadarStore } from './dwdRadarStore.js';
import { mapBounds, pointWeather } from './mapWeather.js';
import { ModelGrid } from './modelGrid.js';
import { RainField } from './rainField.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Älter darf eine Messung für „Jetzt“ nicht sein; bis zur Veröffentlichung vergehen einige Minuten. */
const LIVE_RADAR_MAX_AGE_MS = 20 * MINUTE;
const RADAR_RETRY_MS = MINUTE;
const LAST_HOUR = 48;
/** Wetterminuten je Sekunde beim Abspielen */
const PLAY_SPEED = 75;
const SPEEDS = [1, 1.5, 2];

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
 * @param {ReturnType<typeof parseRadarResponse>} radarFrames
 * @param {number} nowMs
 * @param {number} [reachMs] Ende der Vorhersage, falls sie keine 48 Stunden reicht
 * @returns {MapFrame[]}
 */
export function buildFrames(radarFrames, nowMs, reachMs = Infinity) {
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
  const last = Math.min(nowMs + LAST_HOUR * HOUR, reachMs);
  for (let ms = Math.ceil((nowMs + 195 * MINUTE) / HOUR) * HOUR; ms <= last; ms += HOUR) frames.push(frame(ms, null, 'model', { isFullHour: true }));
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

/** @type {ReturnType<typeof parseRadarResponse>} */
let radarFrames = [];
let loadedUrl = '';
let triedAt = 0;
let loading = null;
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
  const frames = buildFrames(radarFrames, nowMs, shownReach);
  const liveIndex = frames.findIndex((f) => f.isLive);
  state.map.unifiedRadarFrames = frames;
  state.map.liveRadarIndex = liveIndex;
  const wasLive = !current || current.frame.isLive;
  const slider = /** @type {HTMLInputElement | null} */ (byId('radar-time-slider'));
  if (slider) slider.max = String(frames.length - 1);
  positionMapAxisTicks();
  showUnifiedRadarFrame(wasLive ? liveIndex : frameIndexForTime(frames, current.frame.timestampMs));
}

async function loadRadar(url, force) {
  triedAt = Date.now();
  try {
    radarFrames = parseRadarResponse(await resilientFetch(url, { cacheKey: 'dwd-radar', ttlMs: 4 * MINUTE, timeoutMs: 15000, persist: false, forceRefresh: force || url !== loadedUrl }));
    DwdRadarStore.setFrames(radarFrames);
    loadedUrl = url;
  } catch (err) {
    console.warn('[Karte] DWD-Radar nicht erreichbar:', err?.message || err);
  }
  realignRadarTimelineTimestamps();
  preloadRadar();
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
  const url = buildRadarUrl();
  const isDue = force || (url !== loadedUrl && Date.now() - triedAt >= RADAR_RETRY_MS);
  if (isDue && !loading) loading = loadRadar(url, force).finally(() => { loading = null; });
  return loading || Promise.resolve();
}

// --- Anzeige ------------------------------------------------------------------------------------------------

const KIND_LABELS = { measured: 'Radarmessung', nowcast: 'Radar-Vorhersage', model: 'Wettermodell' };
const TICK_GAP = 6;

const shareOf = (index) => index / Math.max(1, state.map.unifiedRadarFrames.length - 1);
const percent = (index) => `${(shareOf(index) * 100).toFixed(2)}%`;

/** Ob in der Kartenmitte das Radar misst; nur dann stammen Bild und Leiste von ihm. */
function hasRadarHere() {
  const center = state.map.instance?.getCenter();
  return (state.map.activeOverlay || 'precip') === 'precip' && Boolean(center) && isInRadarCoverage(center.lat, center.lng);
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
    Object.assign(part.style, { left: percent(from), width: percent(to - from) });
    return part;
  }));
}

/** Woher der gezeigte Niederschlag stammt; solange die Vorhersage noch lädt, sagt das Feld das. */
export function updateKindChip(spec = getActiveInterpolatedRadarSpec()) {
  const chip = byId('radar-mode-chip');
  if (!chip || !spec) return;
  const kind = hasRadarHere() ? spec.frame.kind : 'model';
  const isPending = kind === 'model' && (state.map.activeOverlay || 'precip') === 'precip' && Boolean(state.map.instance)
    && RainField.isPending(spec.frame.timestampMs, mapBounds());
  setText('radar-mode-chip', isPending ? 'Wird geladen …' : KIND_LABELS[kind]);
  chip.dataset.kind = kind;
}

function updateTimelineUI(spec, { skipNeedle = false } = {}) {
  const { frame, floatIdx } = spec;
  const time = describeFrameTime(frame);
  const hasRadar = hasRadarHere();
  const kind = hasRadar ? frame.kind : 'model';
  setText('radar-time-display', `${time.day}, ${time.clock} Uhr`);
  setText('map-relative', time.relative);
  updateKindChip(spec);
  paintLine(hasRadar);
  if (!skipNeedle) byId('ms-scrubber-needle')?.style.setProperty('left', percent(floatIdx));
  if (!state.map.radarPlaying) byId('radar-time-slider')?.setAttribute('aria-valuetext', `${time.day}, ${time.clock} Uhr, ${time.relative}, ${KIND_LABELS[kind]}`);
}

/** Setzt die Beschriftung an ihre Zeitschritte. Was auf schmalen Bildschirmen aneinanderstieße, fällt weg. */
function positionMapAxisTicks() {
  const frames = state.map.unifiedRadarFrames;
  const box = byId('ms-axis-ticks');
  if (!box || !frames?.length) return;
  const nearestTo = (minutes) => frames.reduce((best, f, i) => (Math.abs(f.minuteOffset - minutes) < Math.abs(frames[best].minuteOffset - minutes) ? i : best), 0);
  const taken = [];
  for (const name of ['now', '48', '24', '3', '12', '1']) {
    const tick = /** @type {HTMLElement | null} */ (box.querySelector(`[data-tick="${name}"]`));
    if (!tick) continue;
    tick.hidden = false;
    if (name === '48') tick.textContent = `+${Math.round(frames.at(-1).minuteOffset / 60)} h`;
    const width = tick.offsetWidth;
    const middle = shareOf(name === 'now' ? state.map.liveRadarIndex : nearestTo(Number(name) * 60)) * box.clientWidth;
    const left = Math.max(0, Math.min(box.clientWidth - width, middle - width / 2));
    tick.style.left = `${left.toFixed(1)}px`;
    tick.hidden = taken.some(([from, to]) => left < to + TICK_GAP && left + width > from - TICK_GAP);
    if (!tick.hidden) taken.push([left, left + width]);
  }
}

/** @param {number} index @param {{ isFast?: boolean, skipNeedle?: boolean, skipSlider?: boolean }} [options] */
export function showUnifiedRadarFrame(index, options = {}) {
  const spec = getInterpolatedRadarSpec(index);
  if (!spec) return;
  state.map.radarFloatIndex = spec.floatIdx;
  state.map.radarIndex = spec.nearestIdx;
  const slider = /** @type {HTMLInputElement | null} */ (byId('radar-time-slider'));
  if (slider && !options.skipSlider) slider.value = String(spec.floatIdx);
  updateTimelineUI(spec, options);
  updateMapSolarTransition(spec.frame.timestampMs);
  refreshScrubberHud(spec);
  if (state.map.instance) {
    ModelGrid.request(mapBounds(), { ms: spec.frame.timestampMs, delayMs: 120, isFast: options.isFast });
    if (isRainShown()) RainField.request(mapBounds(), spec.frame.timestampMs, 120);
  }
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
  placeScrubberHud(spec.floatIdx);
}

function placeScrubberHud(position) {
  const el = hud();
  const frames = state.map.unifiedRadarFrames;
  if (!el || !frames.length) return;
  byId('ms-scrubber-needle')?.style.setProperty('left', percent(position));
  const trackWidth = el.parentElement?.clientWidth || 320;
  const middle = shareOf(position) * trackWidth;
  const left = Math.max(0, Math.min(trackWidth - el.offsetWidth, middle - el.offsetWidth / 2));
  el.style.transform = `translate3d(${left.toFixed(1)}px, 0, 0)`;
  byId('rfh-arrow')?.style.setProperty('left', `${Math.max(14, Math.min(el.offsetWidth - 14, middle - left)).toFixed(1)}px`);

  // Kurzes Tippen an „Jetzt“, nach einem Tag und am Ende
  const nearest = Math.round(position);
  const minutes = frames[nearest].minuteOffset;
  const milestone = nearest === state.map.liveRadarIndex ? 'now' : [1440, frames.at(-1).minuteOffset].find((m) => Math.abs(minutes - m) < 30) || null;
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
  setupPlayer();
  byId('radar-play-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleRadarPlay();
  });
  window.addEventListener('resize', positionMapAxisTicks, { passive: true });
}

function setupSlider() {
  const slider = /** @type {HTMLInputElement | null} */ (byId('radar-time-slider'));
  const track = slider?.closest('.map-track');
  if (!slider || !(track instanceof HTMLElement)) return;
  let pending = 0;
  const draw = () => {
    pending = 0;
    showUnifiedRadarFrame(Number(slider.value), { isFast: isScrubbing, skipNeedle: isScrubbing, skipSlider: true });
  };
  // Pfeiltasten und Vorlesehilfen bedienen den Regler selbst, Finger und Maus die ganze Leiste
  slider.addEventListener('input', () => {
    stopRadarAnimation();
    placeScrubberHud(Number(slider.value));
    if (!pending) pending = requestAnimationFrame(draw);
  });
  slider.addEventListener('change', () => { if (!isScrubbing) draw(); });
  bindDrag(track, {
    onStart: () => {
      stopRadarAnimation();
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

function setupPlayer() {
  const toggle = byId('radar-player-toggle-btn');
  const dock = byId('radar-floating-controls');
  toggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isCollapsed = dock.classList.toggle('is-collapsed');
    toggle.setAttribute('aria-expanded', String(!isCollapsed));
    if (!isCollapsed) positionMapAxisTicks();
  });

  const speedBtn = byId('radar-speed-btn');
  if (!speedBtn) return;
  const showSpeed = (speed) => {
    const label = formatNumber(speed, speed % 1 ? 1 : 0);
    speedBtn.textContent = `${label}×`;
    speedBtn.setAttribute('aria-label', `Tempo: ${label}-fach`);
  };
  showSpeed(state.map.radarPlaybackSpeed);
  speedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const speed = SPEEDS[(SPEEDS.indexOf(state.map.radarPlaybackSpeed) + 1) % SPEEDS.length];
    state.map.radarPlaybackSpeed = speed;
    showSpeed(speed);
    AlpineStorage.safeSetItem('best_weather_radar_speed', speed);
  });
}

function showPlaying(isPlaying) {
  state.map.radarPlaying = isPlaying;
  const button = byId('radar-play-btn');
  if (!button) return;
  button.textContent = isPlaying ? '⏸' : '▶';
  button.setAttribute('aria-label', isPlaying ? 'Zeitverlauf anhalten' : 'Zeitverlauf abspielen');
}

/** Spielt mit gleichbleibender Wetterzeit je Sekunde, obwohl die Zeitschritte 5, 15 und 60 Minuten lang sind. */
function startRadarAnimation() {
  stopRadarAnimation();
  showPlaying(true);
  let last = performance.now();
  let drawnAt = 0;
  const tick = (now) => {
    if (!state.map.radarPlaying) return;
    const frames = state.map.unifiedRadarFrames;
    if (frames.length > 1) {
      const seconds = Math.min(0.08, Math.max(0, (now - last) / 1000));
      const position = state.map.radarFloatIndex;
      const i = Math.min(frames.length - 2, Math.floor(position));
      const minutes = Math.max(5, frames[i + 1].minuteOffset - frames[i].minuteOffset);
      const next = position + (PLAY_SPEED * state.map.radarPlaybackSpeed * seconds) / minutes;
      state.map.radarFloatIndex = next > frames.length - 1 ? 0 : next;
      if (now - drawnAt >= 32) {
        drawnAt = now;
        showUnifiedRadarFrame(state.map.radarFloatIndex, { isFast: true });
      }
    }
    last = now;
    state.map.radarRafId = requestAnimationFrame(tick);
  };
  state.map.radarRafId = requestAnimationFrame(tick);
}

export function stopRadarAnimation() {
  if (state.map.radarRafId) cancelAnimationFrame(state.map.radarRafId);
  state.map.radarRafId = null;
  if (state.map.radarPlaying) showPlaying(false);
}

export function toggleRadarPlay() {
  if (!state.map.radarPlaying) {
    startRadarAnimation();
    return;
  }
  stopRadarAnimation();
  showUnifiedRadarFrame(state.map.radarFloatIndex);
}

export function stepRadar(delta) {
  const count = state.map.unifiedRadarFrames.length;
  if (count) showUnifiedRadarFrame((Math.round(state.map.radarFloatIndex) + delta + count) % count);
}
