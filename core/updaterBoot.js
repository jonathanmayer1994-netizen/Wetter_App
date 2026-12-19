/**
 * Autonomous iOS-PWA & Service-Worker Update-Engine Bootstrapper
 * Dead-code eliminated in `build:ios` via ENABLE_WEB_SW build-time flag.
 */
import { ENABLE_WEB_SW } from './platformFeatures.js';

if (ENABLE_WEB_SW) {
  import('./appUpdater.js').then(({ initAppUpdater }) => {
    initAppUpdater();
  });
}
