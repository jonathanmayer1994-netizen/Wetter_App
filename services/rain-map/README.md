# Best Weather: Regenkarte

Bereitet die Regenvorhersage des Deutschen Wetterdienstes für die Karte auf. Der DWD rechnet sie auf rund 2 km, veröffentlicht sie aber nur als GRIB2 auf einem Dreiecksgitter und ohne Freigabe für Browser. Ein stündlicher Ablauf auf GitHub rechnet sie um und legt sie auf GitHub Pages ab. Das kostet nichts, braucht keine Schlüssel und kein weiteres Konto.

Fällt der Ablauf aus, zeichnet die App von selbst aus den stündlichen Rastern weiter (`features/map/rainSources.js`).

## Aufbau

| Teil | Aufgabe |
| --- | --- |
| `build.py`, `dwd.py` | Jüngste vollständige Läufe laden, auf das Raster der App bringen, in mm/h umrechnen |
| `rainpack.py` | Dateiformat; Gegenstück in der App: `features/map/rainPack.js` |
| `check.py`, `radar.py` | Täglicher Vergleich mit dem gemessenen Regen |
| `repository/` | Inhalt des eigenen Repositorys `regenkarte`: Ablauf und Beschreibung |

Der Ablauf liegt in einem eigenen Repository, damit ein stündliches Veröffentlichen die Web-App nie berührt. Den Code holt er sich bei jedem Lauf von hier, Änderungen auf `main` gelten also ab der nächsten Stunde. Vorher laufen die Tests; sind sie rot, bleibt der letzte Stand online.

Jede Rasterzelle übernimmt den Wert der nächsten Modellzelle, gerundet auf Stufen von 19 % (höchstens 9 % Abweichung). Nichts wird geglättet oder ergänzt.

## Einrichten, einmalig

1. Auf GitHub ein öffentliches Repository `regenkarte` anlegen, mit README.
2. Darin unter Settings › Pages als Source „GitHub Actions“ wählen.
3. Den Inhalt von `repository/` nach `main` pushen. Der Ablauf startet damit von selbst.
4. Prüfen: `https://jonathanmayer1994-netizen.github.io/regenkarte/latest.json` nennt nach etwa drei Minuten beide Modelle.

Danach ist nichts mehr zu tun. Abschalten: unter Actions den Ablauf deaktivieren.

## Datenmenge

| | beim Öffnen | ganze Leiste |
| --- | --- | --- |
| Handy, halbes Deutschland | 0,05 MB | 0,85 MB |
| Mac, Mitteleuropa | 0,4 MB | nur die gezeigten Stunden |

Gemessen am 29.12.2026 bei verbreitetem Regen. Die stündlichen Raster brauchten für denselben Handyausschnitt 7,2 MB.

Wer die Karte nur kurz öffnet, lädt die nächsten Stunden. Erst wer vorausblickt, bekommt den Rest. Trockene Gebiete kosten nichts.

## Grenzen

- **GitHub Pages:** 100 GB im Monat (weiche Grenze), 1 GB Größe. Belegt sind rund 20 MB; 100 GB reichen für gut 100.000 Kartenaufrufe im Monat, auch wenn alle die ganze Leiste ansehen. Pages ist nicht für Handel und kostenpflichtige Dienste gedacht. Wird aus der App ein Geschäft, muss die Ablage umziehen; dafür genügt `RAIN_MAP_URL` in `features/map/rainPackSource.js` samt Sicherheitsregel, Datenschutz und `core/apiBudget.js`.
- **GitHub Actions:** kostenlos, solange beide Repositorys öffentlich sind. Zeitpläne starten manchmal später oder fallen aus; jeder Lauf reicht aber 27 oder 48 Stunden.
- **Zeitplan:** GitHub schaltet Zeitpläne nach 60 Tagen ohne Änderung ab. Die täglichen Zeilen in `verlauf.csv` verhindern das.
- **Ausfall:** Ist der DWD nicht erreichbar, bleibt der letzte Stand online. Eine E-Mail von GitHub kommt erst, wenn beide Modelle für die App zu alt sind.

## Örtlich ausprobieren

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest                      # ohne Internet
.venv/bin/python build.py out                     # beide Modelle, unter einer Minute
.venv/bin/python check.py out out/verlauf.csv     # nur mit Läufen von 0 oder 12 Uhr UTC
```

## Verlauf

`verlauf.csv` nennt je Tag, Modell und Vorlauf, wie viele Einzelheiten und wie viel nasse Fläche die Karte gegenüber dem Radar zeigt und wie gut sie trifft. Unter 70 % Einzelheiten gibt es eine Warnung im Lauf. An trockenen Tagen bleiben die Felder leer.
