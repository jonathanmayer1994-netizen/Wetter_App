/**
 * BEST WEATHER — Kontaktformular auf der Datenschutzseite
 *
 * Dahinter steht kein Server: Das Formular füllt eine E-Mail aus, die man mit dem eigenen Mailprogramm verschickt.
 * Der Knopf ist ein echter Link, weil die iOS-App nur angetippte Links an das System weitergibt.
 */

export const CONTACT_EMAIL = 'support@hardcore-coiner.com';

/** Mailprogramme kürzen sehr lange Links oder lehnen sie ab. */
export const MAX_MESSAGE_LENGTH = 1500;

const oneLine = (value) => String(value || '').replace(/\s+/g, ' ').trim();

/** @param {{topic?:string, name?:string, message?:string}} fields */
export function buildContactMail({ topic, name, message }) {
  const text = String(message || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_MESSAGE_LENGTH);
  const sender = oneLine(name).slice(0, 80);
  const subject = `Best Weather: ${oneLine(topic) || 'Anfrage'}`;
  const body = sender ? `${text}\n\n${sender}` : text;
  // RFC 6068: Zeilenumbrüche in mailto-Links sind CRLF
  const encode = (value) => encodeURIComponent(value.replace(/\n/g, '\r\n'));
  return { subject, body, href: `mailto:${CONTACT_EMAIL}?subject=${encode(subject)}&body=${encode(body)}` };
}

export function initContactForm(root = document) {
  const form = root.getElementById('contact-form');
  if (!form) return;
  const field = (id) => /** @type {HTMLInputElement} */ (root.getElementById(id));
  const topic = field('contact-topic');
  const name = field('contact-name');
  const message = field('contact-message');
  const send = /** @type {HTMLAnchorElement} */ (root.getElementById('contact-send'));
  const copy = root.getElementById('contact-copy');
  const status = root.getElementById('contact-status');
  const mail = () => buildContactMail({ topic: topic.value, name: name.value, message: message.value });

  const update = () => { send.href = mail().href; };
  const hasMessage = () => {
    const ok = message.value.trim().length > 0;
    message.setAttribute('aria-invalid', String(!ok));
    if (!ok) {
      status.textContent = 'Bitte geben Sie zuerst eine Nachricht ein.';
      message.focus();
    }
    return ok;
  };

  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('input', () => {
    update();
    if (message.value.trim()) message.removeAttribute('aria-invalid');
    status.textContent = '';
  });
  send.addEventListener('click', (e) => {
    update();
    if (!hasMessage()) {
      e.preventDefault();
      return;
    }
    status.textContent = `Ihr E-Mail-Programm öffnet sich. Bitte tippen Sie dort auf „Senden“. Falls nichts passiert, kopieren Sie den Text und schicken ihn an ${CONTACT_EMAIL}.`;
  });
  copy.addEventListener('click', async () => {
    if (!hasMessage()) return;
    const { subject, body } = mail();
    try {
      await navigator.clipboard.writeText(`An: ${CONTACT_EMAIL}\nBetreff: ${subject}\n\n${body}`);
      status.textContent = `Kopiert. Sie können den Text jetzt an ${CONTACT_EMAIL} schicken.`;
    } catch (_) {
      status.textContent = `Kopieren hat nicht geklappt. Bitte schreiben Sie direkt an ${CONTACT_EMAIL}.`;
    }
  });
  form.hidden = false;
  update();
}

if (typeof document !== 'undefined') initContactForm();
