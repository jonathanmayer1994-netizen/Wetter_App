/**
 * BEST WEATHER — Kurze Hinweise am unteren Rand
 */

const SHOWN_MS = 7000;
let hideTimer = 0;

/**
 * @param {string} text
 * @param {{ actionText?: string, onAction?: () => void, stays?: boolean, isError?: boolean }} [options]
 *   `stays`: bleibt stehen, bis jemand den Hinweis schließt
 */
export function showNotice(text, { actionText = '', onAction, stays = false, isError = false } = {}) {
  let box = document.getElementById('app-notice');
  if (!box) {
    box = document.createElement('div');
    box.id = 'app-notice';
    box.className = 'app-notice';
    document.body.appendChild(box);
  }
  const hide = () => { box.hidden = true; };
  const message = document.createElement('p');
  message.textContent = text;
  const button = (label, className, onClick) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.textContent = label;
    el.addEventListener('click', () => { hide(); onClick?.(); });
    return el;
  };
  const close = button('✕', 'app-notice-close', null);
  close.setAttribute('aria-label', 'Hinweis schließen');
  box.replaceChildren(message, ...(actionText ? [button(actionText, 'app-notice-action', onAction)] : []), close);
  box.setAttribute('role', isError ? 'alert' : 'status');
  box.hidden = false;
  clearTimeout(hideTimer);
  if (!stays) hideTimer = setTimeout(hide, SHOWN_MS);
}
