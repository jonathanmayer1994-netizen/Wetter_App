---
description: Verbindliche Push- und Release-Sicherheitsregeln für Wetter_App (PWA) und BestWeather-iOS (App Store)
---

# Push- & Release-Regeln (Best Weather)

Diese Regeln gelten strikt für alle Git-Push- und Sync-Vorgänge in diesem Projekt:

- **`push pwa`:**
  - Pusht **ausschließlich** `Wetter_App` nach `origin main` (Test-PWA auf GitHub Pages).
  - Fasst `BestWeather-iOS` **niemals** an (kein Sync, kein Commit, kein Push).
  - Den entfernten/veralteten Remote `gitlab` niemals wieder anlegen oder bespielen.

- **`push ios`:**
  - Übernimmt den geprüften, sauber committeten Stand manuell über `./scripts/sync-from-core.sh` in das Geschwister-Repo `../BestWeather-iOS` und pusht nach `origin main`.
  - **Pflicht-Sicherheits-Rückfrage vor dem Push:** Zeige vorher immer:
    1. Den exakten Quell-Commit (`Wetter_App` Branch & Hash),
    2. Die Liste aller geänderten Dateien in `BestWeather-iOS`,
    3. Das vollständige Ergebnis von `verify-bundle.mjs`.
  - Führe `git push` in `BestWeather-iOS` **erst nach ausdrücklicher Bestätigung** des Nutzers aus.

- **Allgemeines Push-Verhalten:**
  - Wenn der Nutzer ungenau „push“ sagt, kurz nachfragen ob `push pwa` oder `push ios` gemeint ist — niemals automatisch beide Repos pushen.

## Workspace- & Multi-Device-Regeln

- **Kanonischer Workspace:** `~/Developer/BestWeather/BestWeather.code-workspace` (außerhalb von iCloud Drive, enthält `Wetter_App` & `BestWeather-iOS`). Die alten Ordner unter `~/Documents/GitHub/` werden erst nach ausdrücklicher Freigabe gelöscht.
- **Zielgeräte (v1.0):** iPhone (`402×874`), **iPhone Duo Außen** (`466×678`), **iPhone Duo Innen** (`890×626` / `626×890`, falzfrei via `ReservedRegion` + Tabletop-Posture via `DeviceHinge`), iPad (`1032×1376`, Stage Manager / Split View) und Mac („Designed for iPad“ auf Apple Silicon).
- **Vor `push ios`:** 5-Viewport-Visual-Matrix (`python3 tests/e2e/visual_matrix.py`) prüfen.

