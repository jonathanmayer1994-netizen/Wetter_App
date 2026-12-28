/**
 * BEST WEATHER — Fenster über der Seite
 *
 * Hält den Tastaturfokus im obersten Fenster, schließt es mit Escape und gibt den Fokus danach zurück. Solange ein
 * Fenster offen ist, scrollt die Seite darunter nicht (`modal-open`), auch wenn mehrere übereinanderliegen.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

const _stack = [];
let _keyListenerBound = false;

/** Safari setzt beim Antippen keinen Fokus auf einen Knopf. Damit der Fokus trotzdem dorthin zurückfindet, zählt der letzte Klick. */
const CLICK_COUNTS_MS = 1000;
/** @type {{ element: HTMLElement | null, at: number }} */
let lastClick = { element: null, at: 0 };
if (typeof document !== 'undefined') {
  document.addEventListener('click', ({ target }) => {
    lastClick = { element: target instanceof Element ? /** @type {HTMLElement | null} */ (target.closest(FOCUSABLE_SELECTOR)) : null, at: performance.now() };
  }, true);
}

function openerOfModal() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) return active;
  return performance.now() - lastClick.at < CLICK_COUNTS_MS ? lastClick.element : null;
}

function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
    return true;
  });
}

function closeModalEntry(element) {
  if (!element || typeof document === 'undefined') return;
  const idx = _stack.findIndex((entry) => entry.element === element);
  if (idx === -1) return;
  const [removed] = _stack.splice(idx, 1);
  if (_stack.length === 0) {
    document.body.classList.remove('modal-open');
  }
  if (removed?.previousFocus && typeof removed.previousFocus.focus === 'function' && removed.previousFocus.isConnected) {
    try {
      removed.previousFocus.focus({ preventScroll: true });
    } catch (_) {
      removed.previousFocus.focus();
    }
  }
}

function handleGlobalKeydown(e) {
  if (_stack.length === 0) return;
  const top = _stack[_stack.length - 1];
  if (!top) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    if (typeof top.onClose === 'function') {
      top.onClose();
    } else {
      closeModalEntry(top.element);
    }
    return;
  }

  if (e.key === 'Tab') {
    const focusables = getFocusableElements(top.element);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

function ensureKeyListener() {
  if (_keyListenerBound || typeof document === 'undefined') return;
  _keyListenerBound = true;
  document.addEventListener('keydown', handleGlobalKeydown);
}

export const ModalManager = {
  /**
   * Meldet ein geöffnetes Fenster an: Fokus hinein, Seite darunter fest.
   * @param {HTMLElement} element
   * @param {{ onClose?: () => void, initialFocus?: HTMLElement | null }} [options]
   */
  open(element, options = {}) {
    if (!element || typeof document === 'undefined') return;
    ensureKeyListener();

    const existingIdx = _stack.findIndex((entry) => entry.element === element);
    if (existingIdx >= 0) {
      _stack.splice(existingIdx, 1);
    }

    // Jedes Fenster beginnt oben, auch wenn es beim letzten Mal gescrollt war
    const card = element.querySelector('.modal-card');
    if (card) card.scrollTop = 0;

    const previousFocus = openerOfModal();
    element.setAttribute('aria-modal', 'true');
    if (!element.hasAttribute('role')) {
      element.setAttribute('role', 'dialog');
    }

    _stack.push({
      element,
      previousFocus,
      onClose: typeof options.onClose === 'function' ? options.onClose : null
    });

    document.body.classList.add('modal-open');

    const focusTarget = options.initialFocus || getFocusableElements(element)[0] || element;
    if (focusTarget && typeof focusTarget.focus === 'function') {
      try {
        focusTarget.focus({ preventScroll: true });
      } catch (_) {
        focusTarget.focus();
      }
    }
  },

  /**
   * Meldet ein Fenster ab und gibt den Fokus zurück; war es das letzte, scrollt die Seite wieder.
   * @param {HTMLElement} element
   */
  close(element) {
    closeModalEntry(element);
  },

  get depth() {
    return _stack.length;
  },

  reset() {
    _stack.length = 0;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('modal-open');
    }
  }
};
