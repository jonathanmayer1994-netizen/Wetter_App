/**
 * Bündelt den Teil der App, der auf dem iPhone ohne WebView läuft, als klassische Skripte für JavaScriptCore
 * (dist-ios/native/): Pollen-Alarm, CarPlay sowie Widgets, Sperrbildschirm und Siri.
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { build } from 'vite';

const SCRIPTS = [
  { file: 'pollenAlarm.js', entry: 'core/pollenAlarmPlan.js', name: 'BWPollenAlarm', check: 'pollenAlarmUrls({ lat: 47, lon: 10 })' },
  { file: 'widget.js', entry: 'core/widgetForecast.js', name: 'BWWidget', check: 'widgetUrls({ lat: 47, lon: 10 }, 0)' },
  { file: 'carplay.js', entry: 'core/driveWeather.js', name: 'BWDrive', check: 'drive({ nowMs: 0, place: { name: "Ort", lat: 47, lon: 10 } })' },
  { file: 'liveActivity.js', entry: 'core/liveActivity.js', name: 'BWLiveActivity', check: 'buildRainActivity({ place: { name: "Ort", lat: 47, lon: 10 }, weather: null, nowMs: 0 })' }
];

for (const { file, entry, name, check } of SCRIPTS) {
  await build({
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: 'dist-ios/native',
      emptyOutDir: false,
      target: 'safari16',
      sourcemap: false,
      lib: { entry, formats: ['iife'], name, fileName: () => file },
      // Abruf und Speicher der App gehören nicht hinein, Swift lädt selbst
      rollupOptions: { treeshake: { moduleSideEffects: false } }
    }
  });
  // JavaScriptCore kennt weder Seite noch Netz. Eine leere Umgebung zeigt sofort, wenn das Skript mehr braucht
  vm.runInNewContext(`${fs.readFileSync(`dist-ios/native/${file}`, 'utf8')}; ${name}.${check};`);
  console.log(`✓ ${file} für iOS gebündelt`);
}
