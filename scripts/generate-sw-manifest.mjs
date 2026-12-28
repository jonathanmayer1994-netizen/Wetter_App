#!/usr/bin/env node
/**
 * Schreibt die Liste aller App-Dateien und ihre gemeinsame Kennung an den Anfang des gebauten Service Workers.
 * Gleicher Inhalt ergibt dieselbe Kennung, dann bietet die App auch keine neue Version an.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2] || 'dist-web');
const swPath = path.join(distDir, 'sw.js');
/** version.json enthält die Uhrzeit des Baus, das große Symbol lädt nur das Betriebssystem beim Installieren. */
const LEFT_OUT = new Set(['sw.js', 'version.json', 'icon-512.png']);
const APP_FILE = /\.(html|js|css|json|png|jpg|svg|woff2)$/;

if (!fs.existsSync(swPath)) {
  console.error(`❌ ${swPath} fehlt. Bitte zuerst „npm run build:web“ ausführen.`);
  process.exit(1);
}

const files = fs.readdirSync(distDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && APP_FILE.test(entry.name) && !LEFT_OUT.has(entry.name))
  .map((entry) => path.relative(distDir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .sort();

const hash = crypto.createHash('sha256');
for (const file of files) hash.update(file).update(fs.readFileSync(path.join(distDir, file)));
const version = hash.digest('hex').slice(0, 10);

const source = fs.readFileSync(swPath, 'utf8').replace(/^self\.__BW_BUILD_HASH[^\n]*\nself\.__BW_PRECACHE_MANIFEST[^\n]*\n/, '');
fs.writeFileSync(swPath, `self.__BW_BUILD_HASH = ${JSON.stringify(version)};\nself.__BW_PRECACHE_MANIFEST = ${JSON.stringify(files.map((file) => `./${file}`))};\n${source}`);
console.log(`✓ Service Worker kennt ${files.length} App-Dateien (Kennung ${version})`);
