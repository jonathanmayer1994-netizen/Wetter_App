/**
 * BEST WEATHER — Rückfrage vor dem Löschen
 *
 * Steht direkt unter dem Knopf. Das Fenster des Browsers (`confirm`) gibt es in der iOS-App nicht.
 */

let count = 0;

/**
 * @param {HTMLButtonElement} trigger  Knopf, der die Rückfrage auslöst
 * @param {{ question: string, confirmText: string }} texts
 * @returns {Promise<boolean>}
 */
export function confirmInPage(trigger, { question, confirmText }) {
  const box = document.createElement('div');
  box.className = 'confirm-box';
  box.setAttribute('role', 'alertdialog');
  const text = document.createElement('p');
  text.id = `confirm-text-${++count}`;
  text.textContent = question;
  box.setAttribute('aria-labelledby', text.id);
  const button = (label, className) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `action-btn ${className}`;
    el.textContent = label;
    return el;
  };
  const yes = button(confirmText, 'action-btn-danger');
  const no = button('Abbrechen', 'action-btn-secondary');
  box.append(text, yes, no);
  (trigger.closest('.settings-row') || trigger).after(box);
  trigger.disabled = true;
  no.focus({ preventScroll: true });
  box.scrollIntoView({ block: 'nearest' });

  return new Promise((resolve) => {
    const close = (isConfirmed) => {
      box.remove();
      trigger.disabled = false;
      trigger.focus({ preventScroll: true });
      resolve(isConfirmed);
    };
    yes.addEventListener('click', () => close(true));
    no.addEventListener('click', () => close(false));
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(false); });
  });
}
