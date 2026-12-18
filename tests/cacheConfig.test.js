import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CACHE_CONFIG } from '../core/cacheConfig.js';

test('CACHE_CONFIG tile limit matches sw.js MAX_STATIC_TILES', () => {
  const swSrc = fs.readFileSync('sw.js', 'utf8');
  const m = swSrc.match(/const MAX_STATIC_TILES = (\d+);/);
  assert.ok(m, 'sw.js must declare MAX_STATIC_TILES');
  assert.equal(Number(m[1]), CACHE_CONFIG.maxStaticTiles);
});

test('CACHE_CONFIG HTTP L2 index key matches storage.js and httpClient.js', () => {
  assert.equal(CACHE_CONFIG.httpL2IndexKey, 'bw_http_l2_index_v1');
  const storageSrc = fs.readFileSync('storage.js', 'utf8');
  const httpSrc = fs.readFileSync('httpClient.js', 'utf8');
  assert.ok(storageSrc.includes('CACHE_CONFIG.httpL2IndexKey'), 'storage.js must use CACHE_CONFIG.httpL2IndexKey');
  assert.ok(httpSrc.includes('CACHE_CONFIG.httpL2IndexKey'), 'httpClient.js must use CACHE_CONFIG.httpL2IndexKey');
});

test('Version SSoT is consistent across package.json, version.json, sw.js, and index.html', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const ver = JSON.parse(fs.readFileSync('version.json', 'utf8'));
  const swSrc = fs.readFileSync('sw.js', 'utf8');
  const html = fs.readFileSync('index.html', 'utf8');

  assert.equal(ver.version, pkg.version);
  assert.ok(swSrc.includes(`best-weather-v${pkg.version}-`), 'sw.js CACHE_NAME must match package.json version');
  assert.ok(html.includes(`style.css?v=${pkg.version}`), 'index.html style.css version must match package.json');
  assert.ok(html.includes(`manifest.json?v=${pkg.version}`), 'index.html manifest.json version must match package.json');
});

test('index.html enforces strict script-src CSP without inline scripts or handlers', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/i);
  assert.match(html, /script-src 'self' blob:/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'index.html must not contain inline <script> blocks');
  assert.doesNotMatch(html, /\son(error|click|change|input|submit)=/i, 'index.html must not contain inline event handlers');
});
