/**
 * BEST WEATHER — Start der Aktualisierung (nur Web-App)
 *
 * Eigene Datei neben app.js: Startet eine fehlerhafte Version nicht, findet das Gerät trotzdem die nächste.
 */
import { ENABLE_WEB_SW } from './platformFeatures.js';

if (ENABLE_WEB_SW) import('./appUpdater.js').then(({ initAppUpdater }) => initAppUpdater());
