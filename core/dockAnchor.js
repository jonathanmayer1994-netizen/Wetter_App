/**
 * BEST WEATHER — Navigationsleiste am unteren Rand halten
 *
 * iOS/WebKit verschiebt `position: fixed`-Leisten bei schnellem Scrollen, Höhenwechseln,
 * geschlossener Tastatur, Modalen oder Tab-Wechseln manchmal unabhängig vom Bildausschnitt
 * (WebKit 297779). Dieses Modul kombiniert:
 * 1. Geometrische Drift-Prüfung gegen `visualViewport` (fängt echten Versatz sofort ab).
 * 2. Eine echte Reflow-/Compositor-Aktualisierung (`--dock-nudge: 1px` + `offsetHeight`),
 *    damit auch stale-painted GPU-Ebenen zuverlässig neu gezeichnet werden.
 * 3. Lückenlose Ereignisbindung (inkl. `scroll`, `touchend`, `<details>`-`toggle`, Tab-Wechsel
 *    und Modal-Schließen), ohne sich allein auf `scrollend` zu verlassen.
 * 4. Hinter der Bildschirmtastatur bleibt die Leiste verborgen. Der sichtbare Ausschnitt endet dann mitten in der App, und
 *    dort hat sie nichts zu suchen.
 */

const NUDGE = '1px';
const DRIFT_THRESHOLD_PX = 1.5;
const SCROLL_SETTLE_MS = 140;
const TRANSITION_SETTLE_MS = 320;
const MAX_OFFSET_PX = 900;
/** So viel verdeckt nur eine Tastatur. Die Leisten von Safari sind niedriger. */
const KEYBOARD_MIN_PX = 150;
/** Spätestens nach dieser Zeit ist die Tastatur aufgefahren oder es gibt keine, etwa mit angeschlossener Tastatur. */
const KEYBOARD_OPENS_MS = 700;
/** Länger fährt sie nicht zu. Meldet iOS das Ende nicht, kommt die Leiste trotzdem wieder. */
const KEYBOARD_CLOSES_MS = 1000;
const TEXT_FIELD = 'textarea, input:not([type="range"], [type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="file"], [type="color"])';

function isEditing() {
  const el = document.activeElement;
  return Boolean(el && (el.matches('input, textarea, select') || /** @type {HTMLElement} */ (el).isContentEditable));
}

function isTypingText() {
  const el = document.activeElement;
  return Boolean(el && (el.matches(TEXT_FIELD) || /** @type {HTMLElement} */ (el).isContentEditable));
}

const layoutHeight = () => Math.max(window.innerHeight, document.documentElement.clientHeight);

/** Verdeckt etwas so viel vom Fenster, wie es nur eine Tastatur tut? */
function isViewportCovered() {
  const vv = window.visualViewport;
  return Boolean(vv) && layoutHeight() - vv.height * vv.scale > KEYBOARD_MIN_PX;
}

/**
 * Ist die Bildschirmtastatur offen, fährt sie gerade auf oder zu?
 * @param {{ isCovered: boolean, isTyping: boolean, msSinceFocusChange: number, isTouch: boolean }} input
 */
export function isKeyboardOpen({ isCovered, isTyping, msSinceFocusChange, isTouch }) {
  if (isTyping) return isCovered || (isTouch && msSinceFocusChange < KEYBOARD_OPENS_MS);
  return isCovered && msSinceFocusChange < KEYBOARD_CLOSES_MS;
}

/** Unterer Rand des freien Bereichs in CSS-px: über der Tastatur, sonst über der Leiste. */
export function freeBottom() {
  const vv = window.visualViewport;
  if (vv && isViewportCovered()) return vv.offsetTop + vv.height;
  const dock = document.getElementById('mobile-bottom-nav');
  return dock && getComputedStyle(dock).display !== 'none' ? dock.getBoundingClientRect().top : layoutHeight();
}

/**
 * Berechnet den vertikalen Versatz (in CSS-px), um den die Leiste gegenüber dem sichtbaren
 * unteren Rand verrutscht ist. Positiver Wert = Leiste hängt zu hoch und muss nach unten.
 * @param {{ dockBottom: number, viewportBottom: number, expectedGap: number, currentOffsetY?: number, scale?: number, isEditing?: boolean }} input
 */
export function computeDockDrift({
  dockBottom,
  viewportBottom,
  expectedGap,
  currentOffsetY = 0,
  scale = 1,
  isEditing: editing = false
}) {
  if (editing) return 0;
  if (!Number.isFinite(scale) || Math.abs(scale - 1) > 0.01) return 0;
  if (!Number.isFinite(dockBottom) || !Number.isFinite(viewportBottom) || !Number.isFinite(expectedGap)) return 0;
  const naturalBottom = dockBottom - (Number.isFinite(currentOffsetY) ? currentOffsetY : 0);
  const expectedBottom = viewportBottom - Math.max(0, expectedGap);
  const drift = expectedBottom - naturalBottom;
  if (Math.abs(drift) <= DRIFT_THRESHOLD_PX) return 0;
  return Math.max(-MAX_OFFSET_PX, Math.min(MAX_OFFSET_PX, Math.round(drift)));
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
  let lateTimer;
  let scrollTimer;
  let keyboardTimer;
  let currentOffsetY = 0;
  let focusChangedMs = -Infinity;

  const isDockActive = () => {
    if (document.body.classList.contains('modal-open')) return false;
    if (document.body.classList.contains('mobile-map-fullscreen-active')) return false;
    if (document.body.classList.contains('sports-map-fullscreen-active')) return false;
    return getComputedStyle(dock).display !== 'none';
  };

  const applyOffset = (px) => {
    if (px === currentOffsetY) return;
    currentOffsetY = px;
    if (px === 0) dock.style.removeProperty('--dock-offset-y');
    else dock.style.setProperty('--dock-offset-y', `${px}px`);
  };

  const syncKeyboard = () => {
    const isOpen = isKeyboardOpen({
      isCovered: isViewportCovered(),
      isTyping: isTypingText(),
      msSinceFocusChange: performance.now() - focusChangedMs,
      isTouch: window.matchMedia('(pointer: coarse)').matches
    });
    dock.classList.toggle('is-behind-keyboard', isOpen);
  };

  const syncGeometry = () => {
    syncKeyboard();
    if (!isDockActive() || isEditing() || isViewportCovered()) {
      applyOffset(0);
      return;
    }
    const vv = window.visualViewport;
    const scale = vv?.scale ?? 1;
    const viewportBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const style = getComputedStyle(dock);
    const expectedGap = parseFloat(style.bottom) - (dock.style.getPropertyValue('--dock-nudge') ? 1 : 0);
    const rect = dock.getBoundingClientRect();
    const drift = computeDockDrift({
      dockBottom: rect.bottom,
      viewportBottom,
      expectedGap: Number.isFinite(expectedGap) ? expectedGap : 10,
      currentOffsetY,
      scale,
      isEditing: false
    });
    applyOffset(drift);
  };

  const reanchor = ({ forceRepaint = false } = {}) => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      if (!isDockActive()) {
        rafId = 0;
        applyOffset(0);
        return;
      }
      releaseViewportOffset();
      if (forceRepaint) {
        dock.style.setProperty('--dock-nudge', NUDGE);
        // Erzwingt auf WebKit einen synchronen Commit der fixierten GPU-Ebene
        void dock.offsetHeight;
      }
      syncGeometry();
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (forceRepaint) dock.style.removeProperty('--dock-nudge');
        syncGeometry();
      });
    });
  };

  const reanchorSoft = () => reanchor({ forceRepaint: false });
  const reanchorHard = () => reanchor({ forceRepaint: true });

  const reanchorAndSettle = () => {
    reanchorHard();
    clearTimeout(settleTimer);
    clearTimeout(lateTimer);
    settleTimer = setTimeout(reanchorHard, SCROLL_SETTLE_MS);
    lateTimer = setTimeout(reanchorHard, TRANSITION_SETTLE_MS);
  };

  const onScroll = () => {
    reanchorSoft();
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(reanchorHard, SCROLL_SETTLE_MS);
  };

  // Immer `scroll` beobachten, auch wenn `scrollend` existiert (auf iOS nicht immer zuverlässig)
  window.addEventListener('scroll', onScroll, { passive: true });
  if (window.onscrollend !== undefined) {
    window.addEventListener('scrollend', reanchorHard, { passive: true });
  }
  window.addEventListener('touchend', reanchorAndSettle, { passive: true });
  window.addEventListener('touchcancel', reanchorAndSettle, { passive: true });
  window.addEventListener('pageshow', reanchorAndSettle);
  window.addEventListener('resize', reanchorAndSettle, { passive: true });
  window.addEventListener('orientationchange', reanchorAndSettle, { passive: true });
  window.visualViewport?.addEventListener('resize', reanchorAndSettle, { passive: true });
  window.visualViewport?.addEventListener('scroll', reanchorSoft, { passive: true });
  const onFocusChange = (waitMs) => {
    focusChangedMs = performance.now();
    syncKeyboard();
    reanchorAndSettle();
    clearTimeout(keyboardTimer);
    keyboardTimer = setTimeout(reanchorHard, waitMs + 50);
  };
  document.addEventListener('focusin', () => { if (isTypingText()) onFocusChange(KEYBOARD_OPENS_MS); });
  document.addEventListener('focusout', () => onFocusChange(KEYBOARD_CLOSES_MS));
  document.addEventListener('toggle', reanchorAndSettle, true);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) reanchorAndSettle();
  });

  if (typeof MutationObserver !== 'undefined') {
    let wasModalOpen = document.body.classList.contains('modal-open');
    new MutationObserver(() => {
      const isModalOpen = document.body.classList.contains('modal-open');
      if (wasModalOpen && !isModalOpen) reanchorAndSettle();
      wasModalOpen = isModalOpen;
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

    const tabObserver = new MutationObserver(reanchorAndSettle);
    document.querySelectorAll('.tab-pane').forEach((pane) => {
      tabObserver.observe(pane, { attributes: true, attributeFilter: ['class'] });
    });
  }

  const layout = document.querySelector('.app-layout');
  if (layout && typeof ResizeObserver !== 'undefined') {
    let lastHeight = 0;
    new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height;
      if (Math.abs(height - lastHeight) > 1) reanchorAndSettle();
      lastHeight = height;
    }).observe(layout);
  }
}
