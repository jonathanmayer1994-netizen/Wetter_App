/**
 * BEST WEATHER — Startskript im Kopf jeder Seite
 *
 * Läuft vor dem ersten Bild und legt fest, was sonst sichtbar umspringen würde: helles oder dunkles Design,
 * Schriftgröße des Geräts und Höhe des Fensters. Deshalb ist es ein klassisches Skript und kein Modul.
 */
(function () {
  const root = document.documentElement;

  // --- Hell oder dunkel ------------------------------------------------------------------------------------------

  const deviceIsLight = window.matchMedia('(prefers-color-scheme: light)');

  /** Wahl unter Einstellungen › Darstellung: 'light', 'auto' oder sonst das dunkle Design */
  function applyTheme() {
    let choice = '';
    try {
      choice = localStorage.getItem('best_weather_theme') || '';
    } catch (_) {
      // Ohne Webspeicher bleibt es dunkel
    }
    const isLight = choice === 'light' || (choice === 'auto' && deviceIsLight.matches);
    root.dataset.theme = isLight ? 'light' : 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isLight ? '#cfe2f5' : '#081220');
    window.dispatchEvent(new CustomEvent('bw:theme', { detail: { isLight } }));
  }

  // --- Schriftgröße ------------------------------------------------------------------------------------------------

  const IOS_STANDARD_PX = 17;

  /**
   * Übernimmt die Textgröße aus den iOS-/macOS-Einstellungen ohne Nebeneffekte.
   * Die Messung läuft in einem eigenen Hilfselement statt direkt an `<html>`: So überschreibt
   * WebKit nach Sperren/Aufwecken nie die bestehende Schriftgröße und skaliert nichts doppelt.
   */
  function readOsBodySizePx() {
    if (!window.CSS?.supports?.('font', '-apple-system-body')) return NaN;
    const probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;top:-9999px;left:0;visibility:hidden;pointer-events:none;font:-apple-system-body;-webkit-text-size-adjust:100%;text-size-adjust:100%;';
    probe.textContent = 'M';
    const host = document.body || root;
    host.appendChild(probe);
    const size = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    return size;
  }

  function applyTextSize() {
    const size = readOsBodySizePx();
    if (!Number.isFinite(size) || size < 10 || size > 60) return;
    const maxScale = Math.max(1, Math.min(1.6, window.innerWidth / 300));
    const scale = Math.min(size / IOS_STANDARD_PX, maxScale);
    const next = scale > 1.02 ? `${Math.round(scale * 100)}%` : '';
    if (root.style.fontSize !== next) root.style.fontSize = next;
  }

  // --- Höhe des Fensters -----------------------------------------------------------------------------------------------

  let lastHeight = 0;

  /**
   * Als Web-App auf dem Startbildschirm meldet iOS ein zu niedriges Fenster, dann zählt die Höhe des Bildschirms.
   * Solange die Tastatur offen ist, bleibt der letzte Wert.
   */
  function applyHeight() {
    const { innerWidth, innerHeight, screen } = window;
    const isTyping = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
    if (isTyping && lastHeight) return;
    const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isInstalled = /** @type {any} */ (navigator).standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    const [short, long] = [Math.min(screen.width, screen.height), Math.max(screen.width, screen.height)];
    const isLandscape = innerWidth > innerHeight;
    const fillsScreen = Math.abs(innerWidth - (isLandscape ? long : short)) <= 6;
    lastHeight = isApple && isInstalled && fillsScreen
      ? Math.max(innerHeight, isLandscape ? short : long)
      : Math.max(innerHeight, Math.round(window.visualViewport?.height || 0));
    root.style.setProperty('--app-height', `${lastHeight}px`);
  }

  applyTheme();
  applyTextSize();
  applyHeight();

  /** @type {any} */ (window).bwApplyTheme = applyTheme;
  deviceIsLight.addEventListener('change', applyTheme);
  window.addEventListener('resize', () => {
    applyHeight();
    applyTextSize();
  }, { passive: true });
  window.addEventListener('pageshow', () => {
    applyTheme();
    applyHeight();
    requestAnimationFrame(applyTextSize);
  }, { passive: true });
  window.addEventListener('orientationchange', () => [60, 260].forEach((ms) => setTimeout(applyHeight, ms)), { passive: true });
  window.visualViewport?.addEventListener('resize', applyHeight, { passive: true });
  document.addEventListener('focusout', () => setTimeout(applyHeight, 80));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    // Erst nach dem ersten sichtbaren Bild messen, wenn WebKit das Display wieder aufgebaut hat
    requestAnimationFrame(() => {
      applyTextSize();
      setTimeout(applyHeight, 40);
    });
  });
})();
