import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildContactMail, CONTACT_EMAIL, MAX_MESSAGE_LENGTH } from '../core/contactForm.js';

test('das Kontaktformular baut eine vollständige E-Mail an die Adresse aus dem Impressum', () => {
  const mail = buildContactMail({ topic: 'Fehler melden', name: ' Anna\nMuster ', message: 'Größe & Höhe?\nZeile 2' });
  const url = new URL(mail.href);
  assert.equal(url.protocol, 'mailto:');
  assert.equal(url.pathname, CONTACT_EMAIL);
  assert.equal(url.searchParams.get('subject'), 'Best Weather: Fehler melden');
  assert.equal(url.searchParams.get('body'), 'Größe & Höhe?\r\nZeile 2\r\n\r\nAnna Muster');
  assert.ok(fs.readFileSync('privacy.html', 'utf8').includes(CONTACT_EMAIL));
});

test('Eingaben erzeugen keine zusätzlichen Empfänger, lange Texte werden gekürzt', () => {
  const mail = buildContactMail({ topic: 'x\r\nBcc: a@example.org', name: '', message: `&bcc=a@example.org ${'x'.repeat(5000)}` });
  assert.deepEqual([...new URL(mail.href).searchParams.keys()], ['subject', 'body']);
  assert.ok(!/[\r\n]/.test(mail.subject));
  assert.equal(mail.body.length, MAX_MESSAGE_LENGTH);
});
