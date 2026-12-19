#!/usr/bin/env node
/**
 * Enforces version Single Source of Truth across package.json, version.json, sw.js, and index.html.
 * Run with `--fix` to automatically propagate package.json version.
 */
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const target = pkg.version;
const fixMode = process.argv.includes('--fix');
const errors = [];

// 1. version.json
const verPath = 'version.json';
const verObj = JSON.parse(fs.readFileSync(verPath, 'utf8'));
if (verObj.version !== target) {
  if (fixMode) {
    verObj.version = target;
    fs.writeFileSync(verPath, JSON.stringify(verObj, null, 2) + '\n', 'utf8');
  } else {
    errors.push(`version.json (${verObj.version}) != package.json (${target})`);
  }
}

// 2. sw.js CACHE_NAME & default DEPLOY_TOKEN
const swPath = 'sw.js';
let swSrc = fs.readFileSync(swPath, 'utf8');
const swTokenMatch = swSrc.match(/const DEPLOY_TOKEN = (?:self\.__BW_BUILD_HASH \|\| )?SW_URL\.searchParams\.get\('v'\) \|\| 'v([^']+)';/);
const swCacheMatch = swSrc.match(/const CACHE_NAME = `best-weather-v([^`-]+)-\$\{DEPLOY_TOKEN\}`;/);
if (!swTokenMatch || swTokenMatch[1] !== target || !swCacheMatch || swCacheMatch[1] !== target) {
  if (fixMode) {
    swSrc = swSrc
      .replace(/const DEPLOY_TOKEN = (?:self\.__BW_BUILD_HASH \|\| )?SW_URL\.searchParams\.get\('v'\) \|\| 'v[^']+';/, `const DEPLOY_TOKEN = self.__BW_BUILD_HASH || SW_URL.searchParams.get('v') || 'v${target}';`)
      .replace(/const CACHE_NAME = `best-weather-v[^`-]+-\$\{DEPLOY_TOKEN\}`;/, `const CACHE_NAME = \`best-weather-v${target}-\${DEPLOY_TOKEN}\`;`);
    fs.writeFileSync(swPath, swSrc, 'utf8');
  } else {
    errors.push(`sw.js version (${swTokenMatch?.[1]}/${swCacheMatch?.[1]}) != package.json (${target})`);
  }
}

// 3. index.html ?v=... asset query strings
const htmlPath = 'index.html';
let htmlSrc = fs.readFileSync(htmlPath, 'utf8');
const mismatches = [...htmlSrc.matchAll(/(?:apple-touch-icon\.png|favicon\.png|manifest\.json|style\.css)\?v=([0-9.]+)/g)]
  .filter(m => m[1] !== target);
if (mismatches.length > 0) {
  if (fixMode) {
    htmlSrc = htmlSrc.replace(/(apple-touch-icon\.png|favicon\.png|manifest\.json|style\.css)\?v=[0-9.]+/g, `$1?v=${target}`);
    fs.writeFileSync(htmlPath, htmlSrc, 'utf8');
  } else {
    errors.push(`index.html asset ?v= mismatch: ${mismatches.map(m => m[0]).join(', ')} (expected ${target})`);
  }
}

if (errors.length > 0) {
  console.error('❌ Versions-Drift erkannt:\n' + errors.map(e => `  - ${e}`).join('\n'));
  process.exit(1);
}
console.log(`✓ Versions-SSoT synchron: ${target} (package.json, version.json, sw.js, index.html)`);
