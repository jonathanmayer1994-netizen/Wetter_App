/**
 * BEST WEATHER — Einstellungen: Darstellung
 *
 * Hell oder dunkel setzt core/pageStart.js schon vor dem ersten Bild. Hier stehen die Auswahl und was sich danach richtet:
 * Farbe der Statusleiste und der bewegte Hintergrund.
 */

import { state } from '../../core/state.js';
import { AlpineStorage } from '../../storage.js';

const THEME_KEY = 'best_weather_theme';
const BACKGROUND_KEY = 'best_weather_bg_theme';
const ECO_KEY = 'best_weather_glass_eco';

const root = document.documentElement;

/** Geräte mit wenig Rechenleistung starten mit ruhigem Hintergrund. */
const isSlowDevice = () => (navigator.hardwareConcurrency || 8) <= 4 || (/** @type {any} */ (navigator).deviceMemory || 8) <= 4;

/**
 * Knopfgruppe, in der genau einer gewählt ist.
 * @param {string} selector @param {string} activeClass @param {string} chosen
 * @param {(button: HTMLElement) => string} valueOf @param {(value: string) => void} onChoose
 */
function setupChoice(selector, activeClass, chosen, valueOf, onChoose) {
  /** @type {HTMLElement[]} */
  const buttons = Array.from(document.querySelectorAll(selector));
  const show = (value) => buttons.forEach((button) => {
    const isOn = valueOf(button) === value;
    button.classList.toggle(activeClass, isOn);
    button.setAttribute('aria-pressed', String(isOn));
  });
  buttons.forEach((button) => button.addEventListener('click', () => {
    show(valueOf(button));
    onChoose(valueOf(button));
  }));
  show(chosen);
}

/** Statusleiste und bewegter Hintergrund folgen dem Design und der Hintergrundfarbe. */
function syncSurroundings() {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--page-top').trim());
  state.canvasEngine?.setLight(root.dataset.theme === 'light');
}

function setupTheme() {
  const saved = AlpineStorage.safeGetItem(THEME_KEY);
  const chosen = ['light', 'auto'].includes(saved) ? saved : 'dark';
  setupChoice('.sus-btn[data-theme-choice]', 'active', chosen, (button) => button.dataset.themeChoice, (choice) => {
    AlpineStorage.safeSetItem(THEME_KEY, choice);
    /** @type {any} */ (window).bwApplyTheme();
  });
  window.addEventListener('bw:theme', syncSurroundings);
}

function setupBackground() {
  const names = Array.from(document.querySelectorAll('.bg-theme-chip'), (/** @type {HTMLElement} */ chip) => chip.dataset.bgTheme);
  const saved = AlpineStorage.safeGetItem(BACKGROUND_KEY);
  const chosen = names.includes(saved) ? saved : 'auto';
  root.dataset.bgTheme = chosen;
  setupChoice('.bg-theme-chip', 'is-active', chosen, (chip) => chip.dataset.bgTheme, (name) => {
    AlpineStorage.safeSetItem(BACKGROUND_KEY, name);
    root.dataset.bgTheme = name;
    syncSurroundings();
  });
}

function setupCalmBackground() {
  const isCalm = AlpineStorage.safeGetItem(ECO_KEY) ?? isSlowDevice();
  state.canvasEngine?.setEcoMode(isCalm);
  const toggle = /** @type {HTMLInputElement | null} */ (document.getElementById('calm-background-toggle'));
  if (!toggle) return;
  toggle.checked = isCalm;
  toggle.addEventListener('change', () => {
    AlpineStorage.safeSetItem(ECO_KEY, toggle.checked);
    state.canvasEngine?.setEcoMode(toggle.checked);
  });
}

export function setupAppearance() {
  setupTheme();
  setupBackground();
  setupCalmBackground();
  syncSurroundings();
}
