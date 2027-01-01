# Best Weather: Regenkarte

Bereitet die Vorhersagen des Deutschen Wetterdienstes für die Karte auf: den Regen und alle übrigen Kartenwerte. Der DWD rechnet sie auf rund 2 km, veröffentlicht sie aber nur als GRIB2 auf einem Dreiecksgitter und ohne Freigabe für Browser. Ein Ablauf auf GitHub rechnet sie um und legt sie auf GitHub Pages ab. Das kostet nichts, braucht keine Schlüssel und kein weiteres Konto.

Fällt der Ablauf aus, zeichnet die App von selbst weiter: den Regen aus den stündlichen Rastern (`features/map/rainSources.js`), alles Übrige aus dem Punktgitter von Open-Meteo (`features/map/pointGrid.js`).

## Aufbau

| Teil | Aufgabe |
| --- | --- |
| `build.py`, `dwd.py` | Jüngste vollständige Läufe laden, auf das Raster der App bringen, in mm/h umrechnen |
| `rainpack.py` | Dateiformat des Regens; Gegenstück in der App: `features/map/rainPack.js` |
| `values.py` | Temperatur, Wind, Wolken, Luftdruck, Gewitterneigung und Schnee aus ICON-D2 (48 Stunden) und ICON-EU (60 Stunden, ganz Europa) |
| `valuepack.py` | Dateiformat dieser Werte; Gegenstück in der App: `features/map/valuePack.js` |
| `air.py` | Luftwerte und Pollen aus CAMS für ganz Europa, einmal am Tag; Gegenstück in der App: `core/airFiles.js` |
| `om-reader/` | Liest dafür die offenen Dateien von Open-Meteo. Eigenes Programm unter GPL 2.0 |
| `check.py`, `radar.py`, `gauges.py` | Täglicher Vergleich mit Radar und Regenmessern |
| `learn.py` | Lernt daraus eine Korrektur der Regenstärke und entscheidet, ob sie gilt |
| `temperature.py`, `stations.csv` | Sammelt jeden Tag Temperaturvorhersagen und Messungen an 598 Stationen in Europa |
| `repository/` | Inhalt des eigenen Repositorys `regenkarte`: Ablauf und Beschreibung |

Der Ablauf liegt in einem eigenen Repository, damit ein stündliches Veröffentlichen die Web-App nie berührt. Den Code holt er sich bei jedem Lauf von hier, Änderungen auf `main` gelten also nach spätestens einer halben Stunde. Vorher laufen die Tests; sind sie rot, bleibt der letzte Stand online.

**Regen:** Jede Rasterzelle übernimmt den Wert der nächsten Modellzelle, gerundet auf Stufen von 19 % (höchstens 9 % Abweichung). **Übrige Werte:** Jeder Kartenpunkt bekommt das Mittel der Modellzellen um ihn herum samt deren mittlerer Höhe, der Wettercode kommt von der nächsten Zelle. Ergänzt wird nichts. Einzige Ausnahme ist die Korrektur unten, sobald sie freigegeben ist.

## Einrichten, einmalig

1. Auf GitHub ein öffentliches Repository `regenkarte` anlegen, mit README.
2. Darin unter Settings › Pages als Source „GitHub Actions“ wählen.
3. Unter Settings › Environments eine Umgebung `pause` anlegen, „Wait timer“ anhaken, 25 Minuten eintragen und mit „Save protection rules“ sichern.
4. Den Inhalt von `repository/` nach `main` pushen. Der Ablauf startet damit von selbst.
5. Prüfen: `https://jonathanmayer1994-netizen.github.io/regenkarte/latest.json` nennt nach etwa fünf Minuten unter `models` die Läufe des Regens und unter `values` die der übrigen Werte.

Danach ist nichts mehr zu tun. Abschalten: unter Actions den Ablauf deaktivieren.

## Zeitplan

GitHub lässt geplante Starts oft aus; am 30. Dezember 2026 kam tagsüber nur einer. Deshalb startet jeder Lauf den nächsten selbst: Der Auftrag `next` wartet in der Umgebung `pause` 25 Minuten, ohne dass dabei ein Rechner läuft, und stößt den Ablauf dann neu an. Der Zeitplan setzt die Kette nur wieder in Gang, falls sie einmal reißt. Fehlt die Wartezeit, wartet der Auftrag selbst zehn Minuten und schreibt eine Warnung in den Lauf.

Ohne neuen Modelllauf ist ein Durchgang nach einer Minute fertig und veröffentlicht nichts.

## Datenmenge

| | beim Öffnen | ganze Leiste |
| --- | --- | --- |
| Handy, halbes Deutschland | 0,05 MB | 0,85 MB |
| Mac, Mitteleuropa | 0,4 MB | nur die gezeigten Stunden |

Das ist der Regen, gemessen am 29.12.2026 bei verbreitetem Regen. Die stündlichen Raster brauchten für denselben Handyausschnitt 7,2 MB.

Wer die Karte nur kurz öffnet, lädt die nächsten Stunden. Erst wer vorausblickt, bekommt den Rest. Trockene Gebiete kosten nichts.

Die übrigen Kartenwerte brauchen am Handy 0,05 bis 0,1 MB für die ersten zwölf Stunden einer Ebene. Ein Lauf von ICON-D2 belegt 15 MB, einer von ICON-EU 27 MB.

## Grenzen

- **GitHub Pages:** 100 GB im Monat (weiche Grenze), 1 GB Größe. Belegt sind bis zu 200 MB, weil von jedem Modell zwei Läufe liegen bleiben und Luft und Pollen 55 MB brauchen, zur Birkenblüte gut 80; 100 GB reichen für rund 70.000 Kartenaufrufe im Monat, auch wenn alle die ganze Leiste ansehen. Pages ist nicht für Handel und kostenpflichtige Dienste gedacht. Wird aus der App ein Geschäft, muss die Ablage umziehen; dafür genügt `OWN_FILES_URL` in `core/airFiles.js` samt Sicherheitsregel, Datenschutz und `core/apiBudget.js`.
- **GitHub Actions:** kostenlos, solange beide Repositorys öffentlich sind. Ist ICON-D2-RUC älter als sechs Stunden, zeichnet die Karte den Regen aus ICON-D2. Die übrigen Werte gelten bei ICON-D2 zwölf und bei ICON-EU zwanzig Stunden.
- **Zeitplan:** GitHub schaltet Zeitpläne nach 60 Tagen ohne Änderung ab. Die täglichen Vergleiche verhindern das.
- **Ausfall:** Ist der DWD nicht erreichbar, bleibt der letzte Stand online. Sind der Regen oder die übrigen Werte für die App zu alt, endet der Lauf mit einem Fehler. Eine E-Mail schickt GitHub dazu nur bei Läufen aus dem Zeitplan, sie kann also ein paar Stunden später kommen.

## Örtlich ausprobieren

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest                      # ohne Internet
.venv/bin/python build.py out                     # alles, etwa zwei Minuten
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

## Temperaturen sammeln

Heute lernt jedes Gerät die Temperatur selbst und braucht dafür Abrufe bei Open-Meteo. Das soll einmal für alle geschehen, aus Daten des DWD: ICON-D2, ICON-EU und dem KI-Modell AICON. Für AICON gibt es keine älteren Läufe zum Nachrechnen, und der DWD hebt nur einen Tag auf. Deshalb sammelt `temperature.py` schon jetzt mit.

- **Vorhersage:** jeden Tag der Lauf von 0 Uhr UTC, bis 120 Stunden voraus, rund 120 kB. Geladen werden dafür rund 270 MB. Dauert das länger als sechs Minuten, geht es beim nächsten Ablauf dort weiter, damit die Regenkarte nicht wartet.
- **Messung:** alle Stunden eines Tages aus den Meldungen des DWD, rund 20 kB. Etwa zwei Drittel der Stationen melden stündlich, die übrigen alle drei oder sechs Stunden.
- **Ablage:** `temperatur/` im Repository `regenkarte`, 75 Tage lang. Die App liest nichts davon.
- **Wie abgelesen wird:** an den Punkten des Kartengitters und auf die Höhe der Station umgerechnet, also so, wie es auch die App könnte.

`stations.csv` stammt aus dem MOSMIX-Stationskatalog und der Stationsliste des DWD (CC BY 4.0). Der Katalog nennt Grad und Minuten, hier stehen Dezimalgrad.

## Luft und Pollen

Open-Meteo legt die Vorhersage von Copernicus CAMS als offene Dateien ab, ohne Schlüssel (CC BY 4.0). `om-reader/extract.py` liest daraus gegen Mittag den neuen Lauf, `air.py` rechnet den Luftqualitätsindex dazu und schreibt je Feld von 10 x 10 Zellen eine Datei mit allen Stunden.

- **Ohne Verzeichnis:** Die Dateinamen bleiben gleich, den Lauf nennt der Kopf jeder Datei. Ist er älter als 48 Stunden, fragt die App Open-Meteo, und der Ablauf endet mit einem Fehler.
- **Index:** höchster Teilindex der fünf Schadstoffe aus Stundenwerten, mit den Stufen der Europäischen Umweltagentur. Er stimmt mit dem von Open-Meteo überein, auch über 100.
- **Ausfall:** Scheitert dieser Teil, läuft die Regenkarte weiter.

```bash
.venv/bin/pip install -r om-reader/requirements.txt
.venv/bin/python om-reader/extract.py felder && .venv/bin/python air.py felder out/site
```

## Verlauf

`verlauf.csv` nennt je Tag, Modell und Vorlauf, wie viele Einzelheiten die Karte gegenüber dem Radar zeigt und wie gut sie trifft, bis 100 km um jeden Radarstandort. Unter 70 % Einzelheiten gibt es eine Warnung im Lauf. An trockenen Tagen bleiben die Felder leer.
