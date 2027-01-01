/**
 * BEST WEATHER — Zeitraum der Karte: 3, 12 oder 48 Stunden
 *
 * Der gewählte Zeitraum bestimmt alles auf einmal: wie weit die Zeitleiste reicht, wie schnell sie abspielt und wie weit voraus die Karte
 * lädt (rainGrid.js, valuePackSource.js). Wer nur den nächsten Regen wissen will, lädt deshalb nicht die Werte für übermorgen.
 */

import { state } from '../../core/state.js';

const HOUR = 60 * 60 * 1000;
/** Wer höchstens so weit vorausblickt, sieht nur kurz nach: Dann genügen die Werte um den gezeigten Zeitpunkt. */
const GLANCE_MS = HOUR;

/**
 * `pace`: Wetterminuten je Sekunde beim Abspielen. Im kurzen Zeitraum langsam, damit man jedes Radarbild erkennt; im langen zieht eine
 * Front mit 60 km/h rund 75 km je Sekunde, schneller folgt ihr das Auge nicht mehr.
 * `start`: wo das Abspielen nach dem Ende wieder beginnt
 * @typedef {{ hours: number, pace: number, start: 'past' | 'now', ticks: number[] }} MapRange
 * @type {readonly MapRange[]}
 */
export const MAP_RANGES = Object.freeze([
  { hours: 3, pace: 20, start: 'past', ticks: [1, 2] },
  { hours: 12, pace: 45, start: 'now', ticks: [3, 6, 9] },
  { hours: 48, pace: 75, start: 'now', ticks: [12, 24, 36] }
]);

export const currentRange = () => MAP_RANGES.find(({ hours }) => hours === state.map.rangeHours) ?? MAP_RANGES[0];

/** Soll die Karte erst einmal nur laden, was um den gezeigten Zeitpunkt liegt? */
export const isGlance = (ms, nowMs) => !state.map.radarPlaying && ms - nowMs <= GLANCE_MS;
