# Best Weather: Regenkarte

Bereitet die Regenvorhersage des Deutschen Wetterdienstes für die Karte auf. Der DWD rechnet sie auf rund 2 km, veröffentlicht sie aber nur als GRIB2 auf einem Dreiecksgitter und ohne Freigabe für Browser. Ein stündlicher Ablauf auf GitHub rechnet sie um und legt sie auf GitHub Pages ab. Das kostet nichts, braucht keine Schlüssel und kein weiteres Konto.

Fällt der Ablauf aus, zeichnet die App von selbst aus den stündlichen Rastern weiter (`features/map/rainSources.js`).

## Aufbau

| Teil | Aufgabe |
| --- | --- |
| `build.py`, `dwd.py` | Jüngste vollständige Läufe laden, auf das Raster der App bringen, in mm/h umrechnen |
| `rainpack.py` | Dateiformat; Gegenstück in der App: `features/map/rainPack.js` |
| `check.py`, `radar.py`, `gauges.py` | Täglicher Vergleich mit Radar und Regenmessern |
| `learn.py` | Lernt daraus eine Korrektur der Regenstärke und entscheidet, ob sie gilt |
| `repository/` | Inhalt des eigenen Repositorys `regenkarte`: Ablauf und Beschreibung |

Der Ablauf liegt in einem eigenen Repository, damit ein stündliches Veröffentlichen die Web-App nie berührt. Den Code holt er sich bei jedem Lauf von hier, Änderungen auf `main` gelten also ab der nächsten Stunde. Vorher laufen die Tests; sind sie rot, bleibt der letzte Stand online.

Jede Rasterzelle übernimmt den Wert der nächsten Modellzelle, gerundet auf Stufen von 19 % (höchstens 9 % Abweichung). Nichts wird geglättet oder ergänzt. Einzige Ausnahme ist die Korrektur unten, sobald sie freigegeben ist.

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
- **GitHub Actions:** kostenlos, solange beide Repositorys öffentlich sind. Zeitpläne starten oft später oder fallen aus, deshalb steht der Ablauf viermal in der Stunde im Plan. Jeder Lauf reicht 27 oder 48 Stunden; ist ICON-D2-RUC älter als sechs Stunden, zeichnet die Karte aus ICON-D2.
- **Zeitplan:** GitHub schaltet Zeitpläne nach 60 Tagen ohne Änderung ab. Die täglichen Vergleiche verhindern das.
- **Ausfall:** Ist der DWD nicht erreichbar, bleibt der letzte Stand online. Eine E-Mail von GitHub kommt erst, wenn beide Modelle für die App zu alt sind.

## Örtlich ausprobieren

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest                      # ohne Internet
.venv/bin/python build.py out                     # beide Modelle, unter einer Minute
.venv/bin/python check.py out out
```

## Lernen aus Fehlern

Alle paar Stunden vergleicht `check.py` die aufgehobenen Läufe mit rund 1300 Regenmessern: Wie oft sagt das Modell eine Stärke voraus, wie oft wird sie gemessen? Daraus entsteht je Modell eine Tabelle, die eine vorhergesagte Stärke durch die ebenso häufig gemessene ersetzt.

1. **Sammeln:** 12 Regentage. Ein Regentag heißt, dass an mindestens 2 % der Messungen Regen fiel.
2. **Probe:** Weitere 12 Regentage läuft die Tabelle mit, ohne die Karte zu ändern. Bewertet wird sie nur an Tagen, aus denen sie nichts gelernt hat.
3. **Freigabe:** Sie gilt erst mit mindestens 2 % weniger Fehlern, deutlich mehr als Zufall und an zwei von drei Regentagen besser. Bringt sie nichts mehr, schaltet sie sich wieder ab. Beides geschieht von selbst.

- **Grenzen:** Trockenes bleibt trocken, keine Stärke ändert sich um mehr als das Doppelte, nur Niesel bis 0,2 mm/h darf wegfallen. Rund 150 km um die deutschen Radarstandorte gilt die Tabelle ganz, bis 250 km läuft sie aus. Wo ein Schauer fällt, kann sie nicht verbessern.
- **Gedächtnis:** Gelernt wird aus 60 Tagen, ein Tag zählt nach drei Wochen halb. So folgt die Tabelle der Jahreszeit. Das Archiv enthält immer die unveränderten Läufe, damit die Korrektur nie aus sich selbst lernt.
- **Warum Regenmesser und nicht das Radar:** Der Radarstrahl liegt weit weg vom Standort zu hoch. Am 28. und 29. Dezember 2026 sah er bis 40 km Abstand auf 16 % der Fläche Regen, ab 100 km auf 2,6 %; die Regenmesser zeigten überall 9 bis 12 %. Aus dem Radar gelernt, hätte die Karte echten Regen gelöscht.
- **Nachgespielt mit 2026:** Stundenwerte von ICON-D2 an 35 Stationen über 360 Tage. Die Häufigkeit der Stärken lag meist 15 % um die Messung, die Tabelle brachte nichts, und die Sperre gab sie an keinem Tag frei. Mit künstlich halbierten Mengen kam die Freigabe nach 24 Regentagen, mit 13 bis 19 % weniger Fehlern ab 0,3 und 1 mm/h; als der Fehler verschwand, war sie nach 17 Tagen wieder weg.

Den Stand nennt `korrektur.json` im Repository `regenkarte` in Worten. `lernen.jsonl` hält 400 Tage.

## Verlauf

`verlauf.csv` nennt je Tag, Modell und Vorlauf, wie viele Einzelheiten die Karte gegenüber dem Radar zeigt und wie gut sie trifft, bis 100 km um jeden Radarstandort. Unter 70 % Einzelheiten gibt es eine Warnung im Lauf. An trockenen Tagen bleiben die Felder leer.
