/**
 * BEST WEATHER — Navigationsleiste am unteren Rand halten
 *
 * iOS verschiebt fixierte Elemente unabhängig vom Seiteninhalt. Wird die Seite sprunghaft kürzer, schließt
 * die Tastatur oder kommt die App aus dem Hintergrund zurück, kann die Leiste an ihrer alten Stelle
 * hängen bleiben und mitten im Bild schweben (WebKit 297779). Eine kleinste Lageänderung zwingt iOS,
 * die Position neu zu berechnen. Sie dauert ein Bild lang und beträgt einen Gerätepixel.
 */

const NUDGE = '0.34px';
const SETTLE_MS = 260;

function isEditing() {
  const el = document.activeElement;
  return Boolean(el && (el.matches('input, textarea, select') || /** @type {HTMLElement} */ (el).isContentEditable));
}

/** Nach dem Schließen der Tastatur bleibt der sichtbare Ausschnitt auf iOS manchmal versetzt. */
function releaseViewportOffset() {
  const vv = window.visualViewport;
  if (!vv || isEditing() || Math.abs(vv.scale - 1) > 0.01 || vv.offsetTop <= 1) return;
  const y = window.scrollY;
  window.scrollTo({ top: y > 0 ? y - 1 : 1, left: 0, behavior: 'instant' });
  window.scrollTo({ top: y, left: 0, behavior: 'instant' });
}

export function initDockAnchor() {
  const dock = document.getElementById('mobile-bottom-nav');
  if (!dock) return;

  let rafId = 0;
  let settleTimer;

  const reanchor = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      releaseViewportOffset();
      dock.style.setProperty('--dock-nudge', NUDGE);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        dock.style.removeProperty('--dock-nudge');
      });
    });
  };

  // Sofort und noch einmal, wenn Tastatur- oder Scroll-Bewegung zur Ruhe gekommen ist
  const reanchorAndSettle = () => {
    reanchor();
    clearTimeout(settleTimer);
    settleTimer = setTimeout(reanchor, SETTLE_MS);
  };

  // Ältere Browser melden das Ende des Scrollens nicht
  if (window.onscrollend !== undefined) {
    window.addEventListener('scrollend', reanchor, { passive: true });
  } else {
    let scrollTimer;
    window.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(reanchor, 140);
    }, { passive: true });
  }
  window.addEventListener('pageshow', reanchorAndSettle);
  window.addEventListener('orientationchange', reanchorAndSettle);
  window.visualViewport?.addEventListener('resize', reanchorAndSettle, { passive: true });
  document.addEventListener('focusout', reanchorAndSettle);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) reanchorAndSettle();
  });

  const layout = document.querySelector('.app-layout');
  if (layout && typeof ResizeObserver !== 'undefined') {
    let lastHeight = 0;
    new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height;
      if (height < lastHeight - 1) reanchorAndSettle();
      lastHeight = height;
    }).observe(layout);
  }
}
