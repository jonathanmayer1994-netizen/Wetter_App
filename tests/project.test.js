import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(file, 'utf8');
const PAGES = ['index.html', 'privacy.html', 'support.html'];

test('Skripte und Klick-Befehle stehen nur in Dateien, sonst blockiert sie die Sicherheitsregel der Seite', () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/i, `${page}: Skript ohne Datei`);
    assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=\s*["']/i, `${page}: Befehl im HTML`);
    assert.doesNotMatch(html, /href="javascript:/i, page);
    const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] || '';
    assert.match(policy, /default-src 'self'/, `${page}: Sicherheitsregel fehlt`);
    assert.match(policy, /script-src 'self'(;|$)/, page);
    assert.doesNotMatch(policy, /(connect|img)-src[^;]*\shttps:(\s|;|$)/, `${page}: erlaubt jeden Server`);
  }
});

test('jeder Server, den die App ansprechen darf, steht in der Datenschutzerklärung', () => {
  const policy = read('index.html').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const hosts = [...new Set([...policy.matchAll(/https:\/\/([^\s;]+)/g)].map((m) => m[1]))];
  assert.ok(hosts.length > 15);
  const privacy = read('privacy.html');
  assert.deepEqual(hosts.filter((host) => !privacy.includes(`<code>${host}</code>`)), []);
});

test('Hintergrund-Skripte werden so gestartet, dass der Build sie findet', () => {
  for (const [file, worker] of [['core/backgroundCanvas.js', '../background.worker.js'], ['features/tour/session.js', '../../gpx.worker.js'], ['features/map/rainReader.js', '../../rain.worker.js']]) {
    assert.ok(read(file).includes(`new Worker(new URL('${worker}', import.meta.url), { type: 'module' })`), file);
  }
});

test('veröffentlicht wird nur, was alle Prüfungen bestanden hat', () => {
  const ci = read('.github/workflows/ci.yml');
  for (const step of ['npm run lint', 'npm run typecheck', 'npm test', 'npm run build:web', 'npm run build:ios', 'tests/e2e/run_smoke.py']) assert.ok(ci.includes(step), step);
  assert.match(ci, /deploy-pages:[\s\S]*needs: \[verify, e2e\]/);
  assert.match(ci, /playwright install --with-deps chromium webkit/, 'iPhone, iPad und Mac zeigen die App mit der Technik von Safari');
  const [parts, total] = [ci.match(/part: \[([\d, ]+)\]/)[1].split(',').map(Number), Number(ci.match(/--shard \$\{\{ matrix\.part \}\}\/(\d+)/)[1])];
  assert.deepEqual(parts, Array.from({ length: total }, (_, i) => i + 1), 'kein Teil der Browser-Tests fehlt');
});

test('Web-App-Angaben: Start im eigenen Ordner, alle Symbole vorhanden', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.start_url, './index.html');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons) assert.ok(fs.existsSync(icon.src), icon.src);
});

test('die Seiten nennen keine Dienste, die die App nicht nutzt, und versprechen nichts Unhaltbares', () => {
  for (const page of [...PAGES, 'manifest.json', 'data/sources.js']) {
    assert.doesNotMatch(read(page), /Esri|arcgis|RainViewer|Blitzortung|LAWIS|ARPAV|10[- ]?m[- ]DEM|garantiert|Zero-Knowledge|Developer Account/i, page);
  }
});

test('das Projekt ist nicht unter einer freien Lizenz veröffentlicht', () => {
  assert.equal(JSON.parse(read('package.json')).license, 'UNLICENSED');
  assert.match(read('LICENSE'), /Alle Rechte vorbehalten/);
});
