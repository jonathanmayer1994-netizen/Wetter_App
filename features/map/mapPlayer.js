/**
 * BEST WEATHER — spielt die Zeitleiste der Karte ab
 *
 * Die Wetterzeit läuft im ganzen Zeitraum gleich schnell. Bei „Jetzt“ und am Ende hält das Bild kurz an, und wo noch Werte fehlen, wartet es
 * auf sie, statt darüber hinwegzuspringen. Der Tempo-Knopf ist nur beim Abspielen zu sehen; jedes Abspielen beginnt wieder ruhig.
 */

import { state } from '../../core/state.js';
import { currentRange } from './mapRange.js';

const MINUTE = 60 * 1000;
const HOLD_NOW_MS = 800;
const HOLD_END_MS = 1500;
/** Länger wartet niemand gern; danach läuft die Leiste ohne die fehlenden Werte weiter. */
const MAX_WAIT_MS = 6000;
/** Gut 30 Bilder je Sekunde, mehr schafft ein älteres Handy mit Regen nicht flüssig */
const DRAW_EVERY_MS = 32;
/** Nach einer Pause des Browsers geht es dort weiter, wo das Bild stand. */
const MAX_STEP_MS = 80;
const TEMPOS = [1, 2, 3];

let tempo = TEMPOS[0];

/**
 * Nächster Zeitpunkt beim Abspielen und wie lange das Bild dort steht.
 * @param {number} ms gezeigter Zeitpunkt
 * @param {number} elapsedMs seit dem letzten Bild
 * @param {{ startMs: number, liveMs: number, endMs: number }} bounds
 * @param {import('./mapRange.js').MapRange} range
 * @param {number} [speed] Vielfaches des üblichen Tempos
 */
export function nextPlayTime(ms, elapsedMs, { startMs, liveMs, endMs }, { pace, start }, speed = 1) {
  const holdNowMs = HOLD_NOW_MS / speed;
  if (ms >= endMs) return start === 'past' ? { ms: startMs, holdMs: 0 } : { ms: liveMs, holdMs: holdNowMs };
  const next = ms + (elapsedMs / 1000) * pace * speed * MINUTE;
  if (ms < liveMs && next >= liveMs) return { ms: liveMs, holdMs: holdNowMs };
  return next >= endMs ? { ms: endMs, holdMs: HOLD_END_MS / speed } : { ms: next, holdMs: 0 };
}

function showTempo() {
  const button = document.getElementById('map-tempo-btn');
  if (!button) return;
  button.hidden = !state.map.radarPlaying;
  button.textContent = `${tempo}×`;
  button.classList.toggle('is-fast', tempo > 1);
  button.setAttribute('aria-label', `Tempo ${tempo}-fach, ändern`);
}

/** Nächste Stufe, nach der schnellsten wieder die erste. */
export function nextTempo() {
  tempo = TEMPOS[(TEMPOS.indexOf(tempo) + 1) % TEMPOS.length];
  showTempo();
}

function showPlaying(isPlaying) {
  state.map.radarPlaying = isPlaying;
  showTempo();
  const button = document.getElementById('radar-play-btn');
  if (!button) return;
  button.textContent = isPlaying ? '⏸' : '▶';
  button.setAttribute('aria-label', isPlaying ? 'Zeitverlauf anhalten' : 'Zeitverlauf abspielen');
}

/**
 * @param {number} fromMs
 * @param {{ show: (ms: number) => void, isReady: (ms: number) => boolean }} timeline `isReady` fragt fehlende Werte zugleich an
 * @param {{ keepTempo?: boolean }} [options]
 */
export function startPlayer(fromMs, { show, isReady }, { keepTempo = false } = {}) {
  stopPlayer();
  if (!keepTempo) tempo = TEMPOS[0];
  showPlaying(true);
  let ms = fromMs;
  let last = performance.now();
  let holdUntil = 0;
  let waitingSince = 0;
  const step = (now) => {
    const frames = state.map.unifiedRadarFrames;
    const elapsedMs = now - last;
    if (frames.length < 2 || now < holdUntil || elapsedMs < DRAW_EVERY_MS) {
      if (now < holdUntil) last = now;
      return;
    }
    last = now;
    const bounds = { startMs: frames[0].timestampMs, liveMs: frames[state.map.liveRadarIndex].timestampMs, endMs: frames[frames.length - 1].timestampMs };
    const next = nextPlayTime(ms, Math.min(MAX_STEP_MS, elapsedMs), bounds, currentRange(), tempo);
    if (isReady(next.ms)) waitingSince = 0;
    else {
      waitingSince ||= now;
      if (now - waitingSince < MAX_WAIT_MS) return;
    }
    ms = next.ms;
    holdUntil = now + next.holdMs;
    show(ms);
  };
  const tick = (now) => {
    if (!state.map.radarPlaying) return;
    step(now);
    state.map.radarRafId = requestAnimationFrame(tick);
  };
  state.map.radarRafId = requestAnimationFrame(tick);
}

export function stopPlayer() {
  if (state.map.radarRafId) cancelAnimationFrame(state.map.radarRafId);
  state.map.radarRafId = null;
  if (state.map.radarPlaying) showPlaying(false);
}
