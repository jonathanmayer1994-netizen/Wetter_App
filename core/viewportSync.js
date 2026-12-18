/**
 * Adaptive Edge-to-Edge Viewport Sync (bypasses iOS Standalone black-translucent ~59px ICB cutoff)
 * Extracted from inline <script> in index.html to enable strict script-src CSP.
 */
(function () {
  let lastFullHeight = 0;

  function syncAppViewportMetrics() {
    const root = document.documentElement;
    if (!root) return;
    const ua = navigator.userAgent || '';
    const isAppleTouch = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    const isStandalone = (window.navigator && window.navigator.standalone === true) ||
      (window.matchMedia && (window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches));

    const innerW = window.innerWidth || root.clientWidth || 0;
    const innerH = window.innerHeight || root.clientHeight || 0;
    const vv = window.visualViewport;
    const vvH = vv ? Math.round(vv.height) : innerH;

    const activeTag = document.activeElement && document.activeElement.tagName;
    const isInputFocused = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || Boolean(document.activeElement && document.activeElement.isContentEditable);

    const isLandscape = innerW > innerH;
    const sw = window.screen ? (isLandscape ? Math.max(window.screen.width, window.screen.height) : Math.min(window.screen.width, window.screen.height)) : innerW;
    const sh = window.screen ? (isLandscape ? Math.min(window.screen.width, window.screen.height) : Math.max(window.screen.width, window.screen.height)) : innerH;

    let targetH = innerH;
    if (isAppleTouch && isStandalone && sh > 0 && Math.abs(innerW - sw) <= 6) {
      if (sh > innerH && (sh - innerH) <= 130) {
        targetH = sh;
      } else if (!isInputFocused) {
        targetH = Math.max(innerH, sh);
      } else if (lastFullHeight >= sh - 2) {
        targetH = lastFullHeight;
      }
    } else if (!isInputFocused) {
      targetH = Math.max(innerH, vvH);
    } else if (lastFullHeight > 0) {
      targetH = lastFullHeight;
    }

    if (!isInputFocused && targetH > 0) {
      lastFullHeight = targetH;
    }
    if (targetH > 0) {
      root.style.setProperty('--app-height', `${targetH}px`);
    }
  }

  window.__syncAppViewportMetrics = syncAppViewportMetrics;
  syncAppViewportMetrics();

  window.addEventListener('resize', syncAppViewportMetrics, { passive: true });
  window.addEventListener('orientationchange', () => {
    setTimeout(syncAppViewportMetrics, 60);
    setTimeout(syncAppViewportMetrics, 260);
  }, { passive: true });
  window.addEventListener('pageshow', syncAppViewportMetrics, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) setTimeout(syncAppViewportMetrics, 40);
  });
  document.addEventListener('focusout', () => {
    setTimeout(syncAppViewportMetrics, 80);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncAppViewportMetrics, { passive: true });
  }

  // Inline-handler replacements (CSP-safe)
  document.addEventListener('DOMContentLoaded', () => {
    const brandLogo = document.querySelector('.brand-logo');
    if (brandLogo) {
      brandLogo.addEventListener('error', () => {
        if (!brandLogo.dataset.fallbackApplied) {
          brandLogo.dataset.fallbackApplied = '1';
          brandLogo.src = './favicon.png';
        }
      });
    }
    document.addEventListener('click', (e) => {
      const backBtn = e.target.closest?.('.networks-back-btn');
      if (backBtn && typeof window.switchTab === 'function') {
        window.switchTab('tab-overview');
        return;
      }
      const officialLink = e.target.closest?.('#webcam-official-link');
      if (officialLink && officialLink.getAttribute('href') === '#') {
        e.preventDefault();
      }
    });
  });
})();
