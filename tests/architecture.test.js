import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('all Web Workers use Vite-safe URL constructor and module type', () => {
  const workerSites = [
    ['core/physicsBridge.js', /new Worker\(new URL\('\.\.\/physics\.worker\.js',\s*import\.meta\.url\),\s*\{\s*type:\s*'module'\s*\}\)/],
    ['core/backgroundCanvas.js', /new Worker\(new URL\('\.\.\/background\.worker\.js',\s*import\.meta\.url\),\s*\{\s*type:\s*'module'\s*\}\)/],
    ['features/sports.js', /new Worker\(new URL\('\.\.\/gpx\.worker\.js',\s*import\.meta\.url\),\s*\{\s*type:\s*'module'\s*\}\)/],
    ['features/map/mapCanvas.js', /new Worker\(new URL\('\.\/mapCanvas\.worker\.js',\s*import\.meta\.url\),\s*\{\s*type:\s*'module'\s*\}\)/]
  ];
  for (const [file, rx] of workerSites) {
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, rx, `${file} must construct Worker with new URL(..., import.meta.url) and type: 'module'`);
  }
});

test('parseOpenMeteoTimeMs has a single implementation in core/timeUtils.js', () => {
  const domUtilsSrc = fs.readFileSync('core/domUtils.js', 'utf8');
  assert.doesNotMatch(domUtilsSrc, /export function parseOpenMeteoTimeMs\(/, 'domUtils.js must only re-export parseOpenMeteoTimeMs');
  assert.match(domUtilsSrc, /export \{ parseOpenMeteoTimeMs \} from '\.\/timeUtils\.js';/);
  for (const consumer of ['features/map/mapHud.js', 'features/map/mapTimeline.js']) {
    const src = fs.readFileSync(consumer, 'utf8');
    assert.match(src, /from '\.\.\/\.\.\/core\/timeUtils\.js'/, `${consumer} should import from core/timeUtils.js`);
  }
});

test('GitHub Actions ci.yml enforces verify, e2e, and deploy-pages (no dead GitLab CI)', () => {
  assert.equal(fs.existsSync('.gitlab-ci.yml'), false, '.gitlab-ci.yml must be removed (Option A)');
  assert.equal(fs.existsSync('scripts/setup_gitlab.py'), false, 'scripts/setup_gitlab.py must be removed (Option A)');
  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /^ {2}verify:/m);
  assert.match(ci, /^ {2}e2e:/m);
  assert.match(ci, /^ {2}deploy-pages:/m);
  assert.match(ci, /needs:\s*\[verify,\s*e2e\]/);
  assert.match(ci, /actions\/deploy-pages@v4/);
});

test('manifest.json keeps root start_url, scope, and valid icon paths', () => {
  const m = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
  assert.equal(m.start_url, './index.html');
  assert.equal(m.scope, './');
  for (const icon of (m.icons || [])) {
    const clean = String(icon.src || '').replace(/^\.\//, '');
    assert.equal(fs.existsSync(clean), true, `Missing manifest icon: ${clean}`);
  }
});
