# Best Weather

Wetter-App für den Alltag und die Berge: Übersicht mit Regenradar, Zehn-Tage-Vorhersage, Bergansicht mit Höhenstufen und Lawinenbericht, Wetter entlang einer GPX-Strecke, Karte, Warnungen und Pollen. Sie läuft als Web-App und liefert den Inhalt der iOS-App im Repository `BestWeather-iOS`.

Gebaut aus einfachen ES-Modulen, HTML und CSS, ohne Framework. Vite bündelt die Auslieferung.

## Loslegen

Du brauchst Node.js 22 oder neuer. Für die Browser-Tests kommen Python 3.9 und Playwright dazu.

```bash
npm ci
npm run dev        # Entwicklung mit Vite
```

Der Quellstand läuft auch ohne Vite, zum Beispiel mit `python3 -m http.server 8080`. Offline-Betrieb und Updates gibt es nur im gebauten Stand.

## Befehle

| Befehl | Zweck |
| --- | --- |
| `npm run verify` | Alles, was vor einem Push grün sein muss: Stil, Version, Typen, Tests, beide Builds |
| `npm run lint` | ESLint und Stylelint |
| `npm run typecheck` | Typprüfung der JavaScript-Dateien über JSDoc |
| `npm test` | Tests der Rechen- und Datenmodule |
| `npm run build:web` | Web-App nach `dist-web/`, mit Dateiliste für den Service Worker |
| `npm run build:ios` | Web-Inhalt der iOS-App nach `dist-ios/` |
| `npm run sync:version` | Übernimmt die Version aus `package.json` in `version.json` und `index.html` |
| `npm run check:accuracy` | Vergleicht die App mit rund 60 echten Wetterstationen, dauert etwa eine Minute und braucht Internet |
| `npm run check:services` | Prüft mit sechs kleinen Abrufen, ob die Dienste noch so antworten, wie es die Browser-Tests annehmen |
| `npm run test:browser` | Browser-Tests in Safari und Chrome samt allen Zielgeräten |
| `python3 tests/e2e/visual_matrix.py` | Darstellung auf allen Zielgeräten, Pflicht vor jedem iOS-Stand |

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `core/` | Daten laden, prüfen und rechnen; dazu gemeinsame Bausteine wie Fenster und Symbole |
| `engines/` | Touren, GPX und Lawinenberichte |
| `features/` | Ansichten und ihre Bedienung. Karte und Sport laden erst beim ersten Öffnen |
| `styles/` | CSS in Ebenen; Farben und Größen stehen in `tokens.css` |
| `data/` | Beispieltouren, Webcams, Flughäfen mit Wettermeldungen und die Liste aller Quellen |
| `docs/` | [Woher die Wetterwerte kommen](docs/wetterdaten.md): Ablauf, Gewichtung, Abrufgrenzen |
| `vendor/` | Leaflet, Protomaps und ihre Lizenzen |
| `services/push-relay/` | Cloudflare Worker für Mitteilungen der Web-App |
| `services/rain-map/` | Bereitet die Vorhersagen des DWD für die Karte auf, Regen und alle übrigen Werte, dazu Luft und Pollen aus CAMS: Ablauf auf GitHub, Ablage auf GitHub Pages |
| `services/forecast/` | Zerlegt die offenen Modelldateien für Deutschland, Österreich und die Schweiz in kleine Dateien und vergleicht sie täglich mit Open-Meteo. Die App benutzt sie noch nicht (`USES_OWN_FORECAST`) |
| `tests/` | Tests; Browser-Tests in `tests/e2e/` |

`core/pageStart.js` läuft vor dem ersten Bild und setzt Design, Schriftgröße und Fensterhöhe. `sw.js` hält eine vollständige Version der App vor und wechselt erst nach Zustimmung auf die nächste.

## Regeln für die Werte

- Werte der Dienste bleiben unverändert, mit drei Ausnahmen, die an Messungen geprüft sind: Die Temperatur passt die App an die nächste Messstation an (`core/localTemperature.js`). Schneefall- und Nullgradgrenze berechnet die App aus den Druckflächen, weil der fertige Wert in Bodennähe oft danebenliegt. Und ab der Schneefallgrenze wird aus Regen Schnee, rund um sie Schneeregen, weil der Dienst auf hohen Bergen oft bei Frost Regen nennt (`core/physics/snowAtHeight.js`).
- Jeder Abruf wird gezählt und vor der Grenze des Anbieters zurückgehalten (`core/apiBudget.js`).
- Fehlt ein Wert, steht dort „–“. Ersatzwerte gibt es nicht.
- Messung und Vorhersage stehen getrennt und mit Quelle und Uhrzeit.
- Open-Meteo stempelt Mengen, Böen, Wahrscheinlichkeit und Wettercode mit dem Ende der Stunde. „14 Uhr“ meint in der App 14 bis 15 Uhr, diese Werte kommen deshalb aus dem folgenden Eintrag.

## iOS-Stand übernehmen

Der Web-Inhalt kommt nur von Hand und nur aus einem sauberen, committeten Stand in das iOS-Repository:

```bash
cd ../BestWeather-iOS
./scripts/sync-from-core.sh
```

Das Skript prüft den Stand, baut `dist-ios/`, ersetzt damit `www/` und prüft das Ergebnis mit `verify-bundle.mjs`.

## Datenschutz

Es gibt keine Konten, keine Werbung und keine Auswertung des Verhaltens. Koordinaten gehen gerundet an die Wetterdienste, und die App darf nur mit den Servern sprechen, die in der Content-Security-Policy in `index.html` stehen. Ein Test vergleicht diese Liste mit der Datenschutzerklärung.

## Lizenz

© 2026 Jonathan Mayer. Alle Rechte vorbehalten. Kopieren, Verändern und Weiterverwenden ist ohne schriftliche Erlaubnis nicht gestattet, Einzelheiten stehen in [LICENSE](LICENSE). Bestandteile Dritter behalten ihre eigenen Lizenzen, siehe [vendor/LICENSES.txt](vendor/LICENSES.txt).
