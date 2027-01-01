# Best Weather: Vorhersage

Zerlegt die offenen Modelldateien von Open-Meteo für Deutschland, Österreich, die Schweiz und Liechtenstein in kleine Dateien. Ein Ablauf auf GitHub erledigt das stündlich und legt sie auf GitHub Pages ab, in einem eigenen Repository `vorhersage`. Das kostet nichts, braucht keine Schlüssel und kein weiteres Konto. Die App rechnet daraus dieselbe Vorhersage, die Open-Meteo geben würde, ohne dort zu fragen.

**Noch ausgeschaltet:** `USES_OWN_FORECAST` in `core/forecast.js` steht auf `false`.

## Aufbau

| Teil | Aufgabe |
| --- | --- |
| `build.py` | Neue Läufe erkennen, lesen lassen, Dateien schreiben, abschalten, wenn etwas zu alt ist |
| `models.py` | Modelle, Größen und Genauigkeit |
| `grids.py` | Gebiet und Verzeichnis der Modellzellen; Gegenstück: `core/ownForecast/cells.js` |
| `cellpack.py` | Dateiformat der Werte; Gegenstück: `core/ownForecast/files.js` |
| `compare.mjs`, `places.mjs` | Täglicher Vergleich mit Open-Meteo, rechnet mit den Modulen der App |
| `../rain-map/om-reader/` | Liest die offenen Dateien. Eigenes Programm unter GPL 2.0 |
| `repository/` | Inhalt des eigenen Repositorys `vorhersage`: Ablauf und Beschreibung |

**Warum die App rechnet und nicht der Ablauf:** Welche Modellzelle gilt und wie warm es ist, hängt von der genauen Höhe des Ortes ab. Der Ablauf gibt deshalb die Zahlen der Modelle unverändert weiter.

| In der App, `core/ownForecast/` | Aufgabe |
| --- | --- |
| `load.js` | Dateien eines Ortes laden; gibt auf, wenn etwas fehlt oder zu alt ist |
| `models.js` | Reihenfolge der Modelle im Osten und im Westen |
| `modelFields.js`, `weatherCode.js`, `sun.js` | Aus Rohwerten eines Modells die Werte für den Ort |
| `interpolate.js` | Übergänge zwischen Modellen, Zwischenwerte |
| `quarterHours.js`, `response.js` | Aktuelle Werte und die fertige Antwort in der Form von Open-Meteo |

## Ausfall

Die App fragt in diesen Fällen wieder Open-Meteo, danach wie bisher die Ersatzdienste:

- `latest.json` ist älter als vier Stunden oder nicht erreichbar,
- ein Modell liegt länger hinter Open-Meteo zurück, als `max_lag` in `models.py` erlaubt,
- zwei Vergleiche nacheinander zeigen weniger als 99 % gleiche Werte oder bei einer Größe weniger als 95 %,
- eine Datei fehlt, ist kaputt oder lässt Lücken, der Ort liegt außerhalb des Gebiets oder seine Höhe ist unbekannt.

Neue Läufe erscheinen bei Open-Meteo Datei für Datei, beim IFS bis zu einer Stunde nach der Ankündigung. Das Leseprogramm wartet, bis alle da sind, und beginnt eine Datei von vorn, die währenddessen ersetzt wird.

## Einrichten, einmalig

1. Auf GitHub ein öffentliches Repository `vorhersage` anlegen, mit README.
2. Darin unter Settings › Pages als Source „GitHub Actions“ wählen.
3. Unter Settings › Environments eine Umgebung `pause` anlegen, „Wait timer“ anhaken, 15 Minuten eintragen und mit „Save protection rules“ sichern.
4. Den Inhalt von `repository/` nach `main` pushen. Der Ablauf startet damit von selbst.
5. Prüfen: `https://jonathanmayer1994-netizen.github.io/vorhersage/latest.json` nennt danach `"usable": true`.

## Beim Einschalten

Erst nach mindestens einer Woche guter Vergleiche in `verlauf.csv`. Im selben Schritt: `USES_OWN_FORECAST` auf `true`, ECMWF, KNMI und NOAA in `data/sources.js`, `privacy.html`, `docs/wetterdaten.md` und die Abrufgrenze in `core/apiBudget.js`. Das Widget lädt selbst und braucht einen eigenen Umbau.

## Örtlich ausprobieren

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -r ../rain-map/om-reader/requirements.txt
.venv/bin/python -m unittest                               # ohne Internet
.venv/bin/python build.py out                              # alles; --only ruc für ein Modell
node compare.mjs out out/verlauf.csv --details             # braucht alle Modelle
.venv/bin/python test_forecast.py ../../tests/fixtures/forecast   # Beispieldateien nach einer Änderung des Formats
```
