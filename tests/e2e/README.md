# Browser-Tests

Sie öffnen die echte App in einem Browser und bedienen sie wie ein Mensch. Alle Dienste antworten mit festen Werten aus `services.py`
(Dienstag, 24. November 2026, 13:20 Uhr), deshalb braucht kein Test das Internet.

```bash
python3 -m pip install -r tests/e2e/requirements.txt && python3 -m playwright install chromium
npm run build:web                           # nur für test_offline.py nötig
npm run build:ios                           # nur für test_ios.py nötig

python3 tests/e2e/run_smoke.py              # alle Suiten
python3 tests/e2e/run_smoke.py map sport    # einzelne
python3 tests/e2e/visual_matrix.py          # alle Zielgeräte mit Bildern, Pflicht vor „push ios“
```

| Datei | Prüft |
| --- | --- |
| `test_overview.py` | Übersicht: aktuelle Werte, Stunden, zehn Tage, Kacheln, Warnungen, Ausfall von Diensten |
| `test_places.py` | Suche, Standort, Favoriten, Ort beim Öffnen |
| `test_details.py` | Wetter Details im Tal und am Berg, Lawinen, Notruf |
| `test_map.py` | Karte: Ebenen, Zeitleiste, angetippter Punkt, Vollbild |
| `test_sport.py` | Touren: Beispiele, eigene Dateien, Zeitplan, Ampel, Skitour |
| `test_settings.py` | Einstellungen, Design, Pollenprofil, Speicher, Datenschutz und Hilfe |
| `test_notifications.py` | Mitteilungen im Web und in der iOS-App |
| `test_offline.py` | fertiger Bau mit Service Worker: Start ohne Netz, neue Versionen, Push |
| `test_ios.py` | iOS-Fassung: Leiste von Swift, Widgets, Regen auf dem Sperrbildschirm, Sicherung |
| `visual_matrix.py` | Darstellung auf 19 Geräten und Lagen, dunkel und hell, normale und größte Schrift |

`BW_ROOT=dist-web` prüft den fertigen Bau statt der Quelldateien, `BW_ENGINE=webkit` die Technik von Safari, `BW_FONT=Verdana` eine breitere Schrift wie in der CI, `BW_SHOTS=<Ordner>` speichert Bilder.
