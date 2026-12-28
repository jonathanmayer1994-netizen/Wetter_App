/** Werte, die der Bau einsetzt (vite.config.js) */
declare const __APP_TARGET__: 'web' | 'ios';
declare const __ENABLE_WEB_SW__: boolean;

/** Kartenbibliothek (vendor/leaflet) */
declare const L: any;

/** Aufrufe zwischen den Bereichen (app.js), Brücke zur iOS-App und Erweiterungen einzelner Browser */
interface Window {
  [name: string]: any;
}

/** Einstellungen beim Laden von einem Dienst */
interface LoadOptions {
  signal?: AbortSignal;
  /** Gespeicherte Antwort übergehen; Vorhersage und Modelle erst, wenn sie älter als RELOAD_AFTER_MS sind */
  forceRefresh?: boolean;
  nowMs?: number;
  /** Aus einer früheren Vorhersage für diesen Ort, für Ersatzdienste ohne eigene Angabe */
  knownTimeZone?: string;
}

interface Navigator {
  /** Safari: App vom Home-Bildschirm gestartet */
  standalone?: boolean;
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}
