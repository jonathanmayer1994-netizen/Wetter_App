/**
 * BEST WEATHER — Zum Aktualisieren herunterziehen
 *
 * Gilt am Anfang von Übersicht und Details. Maus und Trackpad lösen nichts aus, damit Schwung beim
 * Scrollen keinen Abruf startet; dort lädt der Browser oder ⌘R die Werte neu.
 */

import { applyAppUpdate, checkForAppUpdate } from '../core/appUpdater.js';
import { state } from '../core/state.js';

const TABS = ['tab-overview', 'tab-mountain'];
/** So weit muss die Anzeige herunterkommen, damit das Loslassen lädt. */
const THRESHOLD = 48;
const MAX_PULL = 80;
const TIMEOUT_MS = 12000;
/** Hier bedeutet Ziehen etwas anderes. */
const OWN_GESTURE = '.search-dropdown, .leaflet-container, [role="slider"], input, textarea, select';

const wait = (ms, value) => new Promise((resolve) => { setTimeout(() => resolve(value), ms); });

/** Nur frisch geladene Werte heißen „Aktuell“. */
function describeResult(result) {
  if (navigator.onLine === false || result?.offline) return { label: 'Offline, gespeicherte Werte' };
  if (result?.isRateLimit) return { label: 'Wetterdienst macht Pause' };
  if (result?.timedOut) return { label: 'Dauert länger, lädt weiter …' };
  if (result?.stale || (result?.ok === false && !result.aborted)) return { label: 'Dienst nicht erreichbar' };
  return { label: `Aktuell · ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`, isFresh: true };
}

/** @param {{ onRefresh: () => Promise<any> }} options */
export function initPullToRefresh({ onRefresh }) {
  const indicator = document.getElementById('pull-to-refresh');
  const text = document.getElementById('ptr-text');
  if (!indicator || !text) return;

  /** Berührung am Seitenanfang, aus der ein Ziehen werden kann */
  let start = null;
  let distance = 0;
  let isPulling = false;
  let isLoading = false;

  const show = (phase, label) => {
    indicator.dataset.phase = phase;
    if (label) text.textContent = label;
  };
  const setPull = (px) => {
    distance = px;
    indicator.style.setProperty('--pull', (px / MAX_PULL).toFixed(3));
  };
  const hide = () => {
    setPull(0);
    show('idle', '');
  };

  function canPull(target) {
    if (isLoading || !TABS.includes(state.activeTab) || window.scrollY > 3) return false;
    if (document.body.classList.contains('modal-open') || target.closest(OWN_GESTURE)) return false;
    for (let el = target; el && el !== document.body; el = el.parentElement) if (el.scrollTop > 3) return false;
    return true;
  }

  async function refresh() {
    isLoading = true;
    setPull(MAX_PULL);
    show('loading', 'Wird geladen …');
    try {
      const update = checkForAppUpdate();
      const weather = Promise.race([onRefresh().catch(() => ({ ok: false })), wait(TIMEOUT_MS, { ok: false, timedOut: true })]);
      if (await Promise.race([update, wait(1200, false)])) {
        show('loading', 'Neue Version wird geladen …');
        applyAppUpdate();
        return;
      }
      const { label, isFresh } = describeResult(await weather);
      show(isFresh ? 'done' : 'failed', label);
    } catch (err) {
      console.warn('Aktualisieren fehlgeschlagen:', err?.message || err);
      show('failed', 'Dienst nicht erreichbar');
    }
    await wait(indicator.dataset.phase === 'done' ? 900 : 1800, null);
    hide();
    isLoading = false;
  }

  function endPull(isReleased) {
    start = null;
    if (!isPulling) return;
    isPulling = false;
    if (isReleased && distance >= THRESHOLD) refresh();
    else hide();
  }

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) {
      endPull(false);
      return;
    }
    const [touch] = e.touches;
    start = canPull(/** @type {Element} */ (e.target)) ? { x: touch.clientX, y: touch.clientY } : null;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!start) return;
    const [dx, dy] = [Math.abs(e.touches[0].clientX - start.x), e.touches[0].clientY - start.y];
    if (!isPulling) {
      // Nach oben oder zur Seite: Die Seite oder eine waagrechte Liste scrollt
      if (dy <= -6 || dx > Math.max(9, dy)) start = null;
      if (!start || dy < 6) return;
      isPulling = true;
    }
    if (e.cancelable) e.preventDefault();
    setPull(Math.min(Math.max(dy, 0) ** 0.78 * 1.38, MAX_PULL));
    if (distance >= THRESHOLD) show('ready', 'Loslassen zum Aktualisieren');
    else show('pull', 'Ziehen zum Aktualisieren');
  }, { passive: false });

  document.addEventListener('touchend', () => endPull(true), { passive: true });
  document.addEventListener('touchcancel', () => endPull(false), { passive: true });
}
