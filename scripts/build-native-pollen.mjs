/** Bündelt den Pollen-Alarm als klassisches Skript für JavaScriptCore in der iOS-App (dist-ios/native/). */
import { build } from 'vite';

await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: 'dist-ios/native',
    emptyOutDir: true,
    target: 'safari15',
    sourcemap: false,
    lib: { entry: 'core/pollenAlarmPlan.js', formats: ['iife'], name: 'BWPollenAlarm', fileName: () => 'pollenAlarm.js' }
  }
});
console.log('✓ Pollen-Alarm für iOS gebündelt -> dist-ios/native/pollenAlarm.js');
