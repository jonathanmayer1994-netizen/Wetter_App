/**
 * BEST WEATHER — Kleines Fenster an einem Knopf der Kopfzeile
 *
 * Es öffnet sich direkt unter dem Knopf und zeigt mit einer Spitze auf ihn. Ist der Knopf nicht zu sehen, etwa nach dem Antippen
 * einer Mitteilung, steht es ohne Spitze oben. Fokus, Escape und die feste Seite dahinter übernimmt `ModalManager`.
 */

import { ModalManager } from './modalManager.js';

/** Abstand zwischen Knopf und Fenster und zum Rand des Bildschirms, in px */
const GAP_PX = 10;
const EDGE_PX = 12;

/** @type {{ overlay: HTMLElement, anchor: HTMLElement } | null} */
let current = null;

function place() {
  if (!current) return;
  const { overlay, anchor } = current;
  const button = anchor.getBoundingClientRect();
  const group = (anchor.parentElement || anchor).getBoundingClientRect();
  const isAnchored = anchor.checkVisibility() && button.top >= 0 && button.bottom < window.innerHeight / 2;
  overlay.classList.toggle('is-anchored', isAnchored);
  if (!isAnchored) return;
  const width = overlay.clientWidth;
  overlay.style.setProperty('--popover-top', `${button.bottom + GAP_PX}px`);
  overlay.style.setProperty('--popover-right', `${Math.max(EDGE_PX, width - group.right)}px`);
  overlay.style.setProperty('--popover-tip', `${width - (button.left + button.right) / 2}px`);
}

/** @param {HTMLElement} overlay @param {HTMLElement} anchor */
export function openPopover(overlay, anchor) {
  current = { overlay, anchor };
  overlay.hidden = false;
  ModalManager.open(overlay, { onClose: () => closePopover(overlay) });
  place();
  window.addEventListener('resize', place, { passive: true });
}

/** @param {HTMLElement} overlay */
export function closePopover(overlay) {
  if (current?.overlay === overlay) {
    current = null;
    window.removeEventListener('resize', place);
  }
  overlay.hidden = true;
  ModalManager.close(overlay);
}

/** Verbindet das Kreuz und den Tipp neben das Fenster. */
export function setupPopover(overlay) {
  overlay.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (target === overlay || target.closest('.popover-close')) closePopover(overlay);
  });
}
