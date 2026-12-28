/**
 * BEST WEATHER — Steuerung des bewegten Hintergrunds
 * Gezeichnet wird möglichst in background.worker.js; kann das der Browser nicht, zeichnet die Seite selbst.
 */

import { BackgroundScene } from './backgroundScene.js';

const RESIZE_WAIT_MS = 90;

export class BackgroundCanvasEngine {
  constructor(canvasId) {
    this.canvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById(canvasId));
    this.worker = null;
    this.scene = null;
    this.isEco = false;
    this.size = { width: 0, height: 0, dpr: 0 };
    if (!this.canvas) return;

    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.start();
    this.resize();
    this.syncCalm();
    this.reducedMotion.addEventListener('change', () => this.syncCalm());

    let timer = 0;
    const scheduleResize = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => this.resize(), RESIZE_WAIT_MS);
    };
    window.addEventListener('resize', scheduleResize, { passive: true });
    window.visualViewport?.addEventListener('resize', scheduleResize, { passive: true });

    // Verdeckt die Karte im Vollbild den Hintergrund oder liegt die App im Hintergrund, ruht die Bewegung
    let isVisible = true;
    const syncPause = () => this.send({ isPaused: document.hidden || !isVisible });
    document.addEventListener('visibilitychange', syncPause);
    new IntersectionObserver(([entry]) => {
      isVisible = entry.isIntersecting;
      syncPause();
    }).observe(this.canvas);
  }

  start() {
    if (typeof this.canvas.transferControlToOffscreen === 'function') {
      try {
        const worker = new Worker(new URL('../background.worker.js', import.meta.url), { type: 'module' });
        const canvas = this.canvas.transferControlToOffscreen();
        worker.postMessage({ canvas }, [canvas]);
        worker.onerror = (err) => {
          console.warn('[Hintergrund] Worker beendet:', err.message);
          worker.terminate();
          this.worker = null;
        };
        this.worker = worker;
        return;
      } catch (err) {
        console.warn('[Hintergrund] Kein Zeichnen im Worker:', err);
      }
    }
    try {
      this.scene = new BackgroundScene(this.canvas);
    } catch (_) { /* Zeichenfläche schon abgegeben: dann bleibt der Hintergrund ohne Bewegung */ }
  }

  /** @param {{ size?: { width: number, height: number, dpr: number }, mode?: string, isCalm?: boolean, isPaused?: boolean, isLight?: boolean }} message */
  send(message) {
    if (this.worker) {
      this.worker.postMessage(message);
      return;
    }
    const { scene } = this;
    if (!scene?.ctx) return;
    if (message.size) scene.resize(message.size.width, message.size.height, message.size.dpr);
    if (message.mode) scene.setMode(message.mode);
    if (message.isCalm !== undefined) scene.setCalm(message.isCalm);
    if (message.isPaused !== undefined) scene.setPaused(message.isPaused);
    if (message.isLight !== undefined) scene.setLight(message.isLight);
  }

  resize() {
    const width = Math.max(window.innerWidth, this.canvas.clientWidth);
    const height = Math.max(window.innerHeight, this.canvas.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (width === this.size.width && height === this.size.height && dpr === this.size.dpr) return;
    this.size = { width, height, dpr };
    this.send({ size: this.size });
  }

  /** @param {'rain' | 'thunder' | 'snow' | 'clear-night' | 'calm'} mode */
  setMode(mode) {
    this.send({ mode });
  }

  setLight(isLight) {
    this.send({ isLight });
  }

  /** Ruhiger Hintergrund: kein fallender Regen und Schnee */
  setEcoMode(isEco) {
    this.isEco = Boolean(isEco);
    this.syncCalm();
  }

  syncCalm() {
    this.send({ isCalm: this.isEco || Boolean(this.reducedMotion?.matches) });
  }
}
