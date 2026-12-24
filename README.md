# Best Weather

**Best Weather** ist eine präzise Wetter-App für **iPhone, iPad und Mac** im Apple-Systemdesign mit **10-Meter Mikro-Topografie Engine**, Multi-Modell-Vergleich, Lawinen-/Schneephysik, GPX-Routenwetter, Offline-Modus und Live-Radar.

Die App läuft bewusst als schlanke **Vanilla ES-Module PWA** (kein Framework-Overhead, kein Pflicht-Build-Step für lokale Entwicklung) und versorgt parallel das kontrollierte App-Store-Target im separaten Repository `BestWeather-iOS`.

---

## Entwicklung & Qualitäts-Checks

### Voraussetzungen
- **Node.js 20+** (für Syntax-Checks, Unit-Tests und Push-Dispatcher)
- **Python 3.9+** (optional für Playwright E2E-Suites)

### Lokale Vorschau
```bash
python3 -m http.server 8080
```
Öffne [http://localhost:8080/index.html](http://localhost:8080/index.html).

### Befehle
```bash
npm run check          # Syntax-Check aller JS/MJS-Module (scripts/check-syntax.mjs)
npm test               # Unit-Tests via nativen Node Test Runner (node --test)
npm run check:version  # Prüft Versions-SSoT (package.json, version.json, sw.js, index.html)
npm run sync:version   # Übernimmt package.json-Version in alle Ziel-Dateien
```

---

## Architektur

- **`core/`** — Zustand (`state.js`), Events (`dispatcher.js`), Cache-Quotas (`cacheConfig.js`), Zeitzonen/DST (`timeUtils.js`), Modals (`modalManager.js`), Physik, Nowcast, Pollen, Offline-Pack-Manager, Native-Bridge-Adapter (`nativeBridge.js`), Update-Engine (`appUpdater.js`), Viewport-Sync (`viewportSync.js`).
- **`features/`** — Domänenmodule für Übersicht, Berg/Stadt, Sport/GPX, Radar/Karte (`features/map/`), Suche, Favoriten, Netze, Verifikation, Pull-to-Refresh und Benachrichtigungen.
- **Worker** — `physics.worker.js`, `gpx.worker.js`, `background.worker.js`, `features/map/mapCanvas.worker.js`.
- **Service Worker (`sw.js`)** — Differenziertes Caching für App-Shell, statische Kacheln (`480` Limit synchron zu `core/cacheConfig.js`), Terrarium-DEM, Radar und API-Antworten inkl. Header-Bereinigung (`content-encoding`/`content-length`).
- **Push-Dispatcher (`scripts/weather-push-dispatcher.mjs`)** — Multi-Device Web-Push-Engine mit `deferStateCommit` (Cooldowns erst nach erfolgreichem Versand), strengen Exit-Codes und `ALLOW_MOCK_PUSH=1`-Gate für lokale Dry-Runs.
- **CI/CD (`.github/workflows/ci.yml`)** — `verify` (Syntax, Version-SSoT, Unit-Tests) → `e2e` (Playwright Smoke Suites in `tests/e2e/`) → `deploy-pages` (automatisches Deployment der Test-PWA nach GitHub Pages auf `main`).
- **E2E-Suites (`tests/e2e/`)** — Alle 16 Browser-Testsuiten zentral gebündelt (`run_smoke.py`, `visual_baseline.py`, `requirements.txt`).

---

## Dual-Repo App-Store-Workflow (`BestWeather-iOS`)

Geprüfte Produktions-Assets werden **niemals automatisch**, sondern explizit manuell ins iOS-Repository übernommen:

```bash
cd ../BestWeather-iOS
./scripts/sync-from-core.sh
```

Das Skript prüft den sauberen Git-Stand in `Wetter_App`, führt Syntax-Checks + Unit-Tests aus, synchronisiert Produktions-Assets über `rsync --delete` nach `www/`, entfernt iCloud-Konfliktkopien (`* [0-9].*`) und validiert das Bundle mit `verify-bundle.mjs`.

---

## Sicherheit & Datenschutz

- Strikte **Content-Security-Policy** (`script-src 'self' blob:`, ohne `'unsafe-inline'` / `'unsafe-eval'`) in `index.html`.
- Native **Apple System Fonts** (`-apple-system` / `SF Pro` / `SF Mono`) — keine externen Font-CDNs.
- OAuth-Host-Pinning, URL-Sanitization, HTML-Escaping und GPX-Dateigrößen-/Parser-Limits.

---

## Lizenz

© 2026 Jonathan Mayer. Alle Rechte vorbehalten. Kopieren, Verändern und Weiterverwenden ist ohne schriftliche Erlaubnis nicht gestattet, Einzelheiten stehen in [LICENSE](LICENSE). Bestandteile Dritter behalten ihre eigenen Lizenzen.
