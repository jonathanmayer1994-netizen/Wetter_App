#!/usr/bin/env node
/**
 * Die Versionsnummer steht in package.json. Diese Prüfung vergleicht version.json und index.html damit;
 * mit `--fix` übernimmt sie die Nummer dort.
 */
import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const isFix = process.argv.includes('--fix');
const errors = [];

function check(file, found, fixed) {
  const wrong = [...new Set(found.filter((v) => v !== version))];
  if (!wrong.length && found.length) return;
  if (isFix && found.length) fs.writeFileSync(file, fixed);
  else errors.push(`${file}: ${wrong.join(', ') || 'keine Versionsnummer gefunden'} statt ${version}`);
}

const info = JSON.parse(fs.readFileSync('version.json', 'utf8'));
check('version.json', [info.version], `${JSON.stringify({ ...info, version }, null, 2)}\n`);

const html = fs.readFileSync('index.html', 'utf8');
check('index.html', [...html.matchAll(/\?v=([\d.]+)"/g)].map((m) => m[1]), html.replace(/\?v=[\d.]+"/g, `?v=${version}"`));

if (errors.length) {
  console.error(`❌ Versionsnummern passen nicht zusammen:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  process.exit(1);
}
console.log(`✓ Version ${version} steht überall gleich`);
