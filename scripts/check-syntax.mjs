#!/usr/bin/env node
/**
 * Runs `node --check` on every production JS/MJS module in the repo (cross-platform, zero shell glob bugs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT_FILES = [
  'app.js',
  'microEngine.js',
  'sw.js',
  'storage.js',
  'httpClient.js',
  'gpx.worker.js',
  'background.worker.js',
  'physics.worker.js'
];
const DIRS = ['data', 'core', 'core/geo', 'core/gpx', 'core/layout', 'core/physics', 'core/push', 'engines', 'features', 'features/map', 'scripts', 'services/push-relay/src'];

const files = [...ROOT_FILES];
for (const dir of DIRS) {
  if (!fs.existsSync(dir)) continue;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && /\.(m?js)$/.test(entry.name)) {
      files.push(path.join(dir, entry.name));
    }
  }
}

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  } catch {
    failed++;
  }
}

if (failed > 0) {
  console.error(`Syntax-Check fehlgeschlagen: ${failed} Datei(en) fehlerhaft.`);
  process.exit(1);
}
console.log(`✓ Syntax-Check erfolgreich: ${files.length} JS/MJS-Dateien geprüft.`);
