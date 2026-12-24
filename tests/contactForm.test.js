import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildContactMail, CONTACT_EMAIL, MAX_MESSAGE_LENGTH } from '../core/contactForm.js';

test('contact form builds a complete email to the address of the imprint', () => {
  const mail = buildContactMail({ topic: 'Fehler melden', name: ' Anna\nMuster ', message: 'Größe & Höhe?\nZeile 2' });
  const url = new URL(mail.href);
  assert.equal(url.protocol, 'mailto:');
  assert.equal(url.pathname, CONTACT_EMAIL);
  assert.equal(url.searchParams.get('subject'), 'Best Weather: Fehler melden');
  assert.equal(url.searchParams.get('body'), 'Größe & Höhe?\r\nZeile 2\r\n\r\nAnna Muster');
  assert.ok(fs.readFileSync('privacy.html', 'utf8').includes(CONTACT_EMAIL));
});

test('contact form: no extra mail headers through the fields, long texts are cut', () => {
  const mail = buildContactMail({ topic: 'x\r\nBcc: a@example.org', name: '', message: `&bcc=a@example.org ${'x'.repeat(5000)}` });
  assert.deepEqual([...new URL(mail.href).searchParams.keys()], ['subject', 'body']);
  assert.ok(!/[\r\n]/.test(mail.subject));
  assert.equal(mail.body.length, MAX_MESSAGE_LENGTH);
});

test('the project is not offered under an open source licence', () => {
  assert.equal(JSON.parse(fs.readFileSync('package.json', 'utf8')).license, 'UNLICENSED');
  assert.match(fs.readFileSync('LICENSE', 'utf8'), /Alle Rechte vorbehalten/);
});
