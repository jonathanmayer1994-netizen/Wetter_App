/**
 * BEST WEATHER — iOS Motion-Aware Scroll Optimizer
 * Decouples heavy 30px Gaussian blurs & complex multi-shadows during 120Hz ProMotion touch scrolling.
 * Bypasses GPU overdraw while the finger moves, restoring full liquid glass when motion rests.
 */

let scrollTimeout = null;
let isScrollingActive = false;

export function initScrollOptimizer() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const onScrollStart = () => {
    if (!isScrollingActive) {
      isScrollingActive = true;
      document.body.classList.add('is-scrolling');
    }
    if (scrollTimeout) {
      clearTimeout(scrollTimeout);
    }
    scrollTimeout = setTimeout(() => {
      isScrollingActive = false;
      document.body.classList.remove('is-scrolling');
    }, 110);
  };

  const onScrollEnd = () => {
    if (scrollTimeout) clearTimeout(scrollTimeout);
    isScrollingActive = false;
    document.body.classList.remove('is-scrolling');
  };

  const appLayout = document.querySelector('.app-layout');
  window.addEventListener('scroll', onScrollStart, { passive: true });

  if ('onscrollend' in window) {
    window.addEventListener('scrollend', onScrollEnd, { passive: true });
    if (appLayout) appLayout.addEventListener('scrollend', onScrollEnd, { passive: true });
  }

  // Nur tatsächliches Container-/Fenster-Scrollen entkoppeln (kein Fehltrigger beim Karten-Panning oder Slider-Drag)
  if (appLayout) {
    appLayout.addEventListener('scroll', onScrollStart, { passive: true });
    appLayout.addEventListener('touchmove', onScrollStart, { passive: true });
  }

  // App-natives Touch-Verhalten auf iOS/macOS: keine Textmarkierung beim Halten/Scrubben (außer Inputs & Kopierfelder)
  document.addEventListener('selectstart', (e) => {
    const t = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
    if (t && t.closest('input, textarea, select, [contenteditable="true"], .allow-text-select, .nrr-code')) {
      return;
    }
    e.preventDefault();
  });

  // Unterdrückt langes Halten -> Kontextmenü auf interaktiven Diagrammen beim Detail-Scrubbing
  document.addEventListener('contextmenu', (e) => {
    const t = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
    if (t && t.closest('.day-chart-svg-wrap, #ensemble-meteogram-svg, #ensemble-meteogram-canvas, #altitude-chart-container, #sports-elevation-chart')) {
      e.preventDefault();
    }
  });

  // Apple-natives Scroll-to-Top: Tippen auf oberen Bildschirmrand, Status-Bar-Guard oder App-Titel scrollt sanft nach oben
  const scrollAppToTop = () => {
    const activeLayout = document.querySelector('.app-layout');
    if (activeLayout && activeLayout.scrollTop > 2) {
      activeLayout.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 2) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const statusGuard = document.querySelector('.ios-status-bar-guard');
  if (statusGuard) {
    statusGuard.addEventListener('click', (e) => {
      e.preventDefault();
      scrollAppToTop();
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const t = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
    if (!t) return;
    if (document.body.classList.contains('mobile-map-fullscreen-active') ||
        document.body.classList.contains('sports-map-fullscreen-active')) {
      return;
    }

    const guardH = statusGuard ? statusGuard.getBoundingClientRect().height : 0;
    const topEdgeThreshold = Math.max(guardH + 6, 16);
    const inHeaderControl = Boolean(t.closest('.desktop-header-dock button, .desktop-header-dock input, .global-navbar button, .global-navbar input, .search-dropdown, .modal-card, .bento-modal-card'));
    const isTopEdgeTap = typeof e.clientY === 'number' && e.clientY >= 0 && e.clientY <= topEdgeThreshold && !inHeaderControl;
    const isInteractive = Boolean(t.closest('button, a, input, select, textarea, label, [role="button"], .search-dropdown, .modal-card, .bento-modal-card'));
    const isBrandTap = Boolean(t.closest('.nav-brand')) && !isInteractive;

    if (isTopEdgeTap) {
      e.preventDefault();
      e.stopPropagation();
      scrollAppToTop();
    } else if (isBrandTap) {
      scrollAppToTop();
    }
  }, true);
}

