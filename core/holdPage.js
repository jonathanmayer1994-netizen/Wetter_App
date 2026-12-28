/**
 * BEST WEATHER — Seite beim Aktualisieren festhalten
 *
 * Wird beim Neuzeichnen etwas oberhalb höher oder niedriger, rutscht der Inhalt unter dem Finger weg; wird die Seite dabei kurz
 * kürzer, springt sie sogar ein Stück nach oben. Darauf, dass der Browser das ausgleicht, ist vor allem in Safari kein Verlass.
 * Fest bleibt, was zuletzt angetippt wurde und noch zu sehen ist, sonst die Bildmitte.
 */

import { drawPendingIcons } from './uiIcons.js';

/** So lange nach dem Zeichnen bleibt der Ausgleich des Browsers aus, sonst verschieben beide. */
const BROWSER_OFF_MS = 100;

/** Das Element und alles darum herum bis zu seiner Karte, von innen nach außen; leer außerhalb der Karten */
function upToCard(element) {
  const card = element instanceof Element ? element.closest('.glass-card') : null;
  const chain = [];
  for (let el = element; card && el; el = el === card ? null : el.parentElement) chain.push(el);
  return chain;
}

/** @type {Element[]} */
let tapped = [];
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', ({ target }) => { tapped = upToCard(target); }, { capture: true, passive: true });
}

const topOf = (el) => el.getBoundingClientRect().top;
const isShown = (el) => el.isConnected && el.getClientRects().length > 0;
const isInView = (el) => isShown(el) && el.getBoundingClientRect().bottom > 0 && topOf(el) < window.innerHeight;

/** Bildmitte; liegt dort gerade die Lücke zwischen zwei Karten, die Stelle knapp darunter */
function middle() {
  const [upper, lower] = [0.5, 0.55].map((share) => upToCard(document.elementFromPoint(window.innerWidth / 2, window.innerHeight * share)));
  return upper.length ? upper : lower;
}

let browserTimer = 0;

function pauseBrowserAnchoring() {
  const { style } = document.documentElement;
  style.setProperty('overflow-anchor', 'none');
  clearTimeout(browserTimer);
  browserTimer = window.setTimeout(() => style.removeProperty('overflow-anchor'), BROWSER_OFF_MS);
}

/** Führt `change` aus, ohne dass sich verschiebt, was gerade zu sehen ist. */
export function holdPage(change) {
  if (window.scrollY <= 0) {
    change();
    return;
  }
  pauseBrowserAnchoring();
  const chain = (tapped.some(isInView) ? tapped : middle()).filter(isShown);
  drawPendingIcons();
  const before = chain.map(topOf);
  change();
  drawPendingIcons();
  // Neu gezeichnete Teile gibt es danach nicht mehr, dann gilt der nächste Bereich darum
  const kept = chain.findIndex(isShown);
  if (kept < 0) return;
  const moved = topOf(chain[kept]) - before[kept];
  if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
}
