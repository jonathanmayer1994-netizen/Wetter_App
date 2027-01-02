# Wie die App an ihre Wetterwerte kommt

Für alle, die am Code arbeiten. Regeln für Änderungen stehen in [CODING_GUIDELINES.md](../CODING_GUIDELINES.md), die Datenschutzangaben in [privacy.html](../privacy.html).

## Ablauf

```text
Ort ─┬─ Vorhersage ........ core/forecast.js          Open-Meteo → DWD (MOSMIX) → MET Norway
     ├─ Messung ........... core/measurements.js      DE Bright Sky · AT TAWES · CH MeteoSchweiz · Alpen LWD · sonst Flughäfen
     │      └─ Lernen ..... core/localTemperature.js  Läufe von 8 Modellen + Messreihe von 14 Tagen → core/modelBlend.js
     ├─ Radar, Warnungen, Lawinen, Luft (unverändert vom jeweiligen Dienst)
     └─ Anzeige ........... features/placeLoader.js   wartet höchstens 1,5 s auf das Lernen, sonst rückt der Wert nach

Jeder Abruf: httpClient.js → Arbeitsspeicher → Gerätespeicher → core/apiBudget.js (zählen, notfalls zurückhalten) → Netz
```

Alles läuft auf dem Gerät. Es gibt keinen eigenen Wetterserver, mit einer Ausnahme: Die Karte liest Dateien, die ein Ablauf auf GitHub aus den offenen Daten des DWD umrechnet (`services/rain-map/`), und auf demselben Weg kommen Luft und Pollen für Europa.

**In Vorbereitung:** Für Deutschland, Österreich und die Schweiz kann die App die Vorhersage aus eigenen Dateien rechnen (`core/ownForecast/`, `services/forecast/`), mit denselben Werten und ohne Abruf bei Open-Meteo. Das ist noch ausgeschaltet; erst muss der tägliche Vergleich eine Woche lang stimmen.

## Welche Modelle zählen

- **Alle Werte außer der Temperatur** kommen von Open-Meteo (`best_match`). Der Dienst wählt dafür je Gebiet das passende Modell, etwa ICON in Mitteleuropa, HRRR/GFS in den USA und MET Nordic in Skandinavien.
- **Die Temperatur** mischt die App aus acht Modellen (in der Schweiz neun): Auswahl von Open-Meteo, ICON, AIFS, GFS, ARPEGE/AROME, UKMO, GEM, MET Nordic und dort ICON-CH. Das Gewicht legt keine Liste nach Ländern fest, sondern die Messung: `1 / (Streuung des Fehlers + 0,2)⁴` der letzten 14 Tage an der nächsten Station. So gewinnt in jeder Region, was dort gerade stimmt.
- **Ohne Station wird nicht gemischt.** Im Rücktest war ein Mittel ohne Messung ungenauer als `best_match` allein (1,43 statt 1,24 °C).
- **AIFS statt IFS.** AIFS ist das KI-Modell des ECMWF (rund 28 km, viermal am Tag, 15 Tage). Es ersetzt seit Dezember 2026 das IFS mit 25 km und kostet deshalb keinen Abruf mehr. Es gilt nur für die Temperatur: Einen Wert gibt es nur alle sechs Stunden, Böen gar nicht. Fehlen seine Werte, rechnen die übrigen Modelle weiter; lehnt Open-Meteo den Abruf ab, gilt die Temperatur des Dienstes.

| Mittlere Abweichung, Dezember 2026, an Flughäfen weltweit | Dienst | mit IFS | mit AIFS |
| --- | --- | --- | --- |
| Tag 1 (81 Orte) | 1,33 °C | 0,94 °C | 0,91 °C |
| Tag 3 (20 Orte) | 1,60 °C | 1,29 °C | 1,19 °C |
| Tag 5 (20 Orte) | 1,96 °C | 1,61 °C | 1,51 °C |
| Tag 7 (20 Orte) | 2,50 °C | 2,33 °C | 2,09 °C |

Geprüft und nicht eingebaut: JMA und CMA (kein Gewinn, auch nicht in Asien), NBM (neben AIFS kaum Gewinn), KMA, BOM und GraphCast (keine Werte im Archiv).

## Wie die Temperatur lernt

1. Je Modell der mittlere Fehler zur Uhrzeit. Ein Tag, der vier Tage zurückliegt, zählt halb; Uhrzeiten zählen bis etwa vier Stunden Abstand. Die Korrektur ist auf ±6 °C begrenzt und bei wenigen Daten gedämpft.
2. Korrigierte Modelle nach Gewicht mitteln.
3. Der Unterschied zur jüngsten Messung kommt dazu und klingt ab (nach 6 Stunden noch 37 %).
4. Für den Ort gilt nur ein Teil: an der Station alles, ab 1,5 km oder 75 m Höhenunterschied 30 % von Schritt 2 und 50 % von Schritt 3.
5. Bis Tag 7 voll, danach bis Tag 10 auf null.

Gefühlte Temperatur, Taupunkt, Höchst- und Tiefstwert folgen. Regen, Schnee, Schneefallgrenze, Wind, Wettercode und Warnungen bleiben unverändert.

### Gemessene Wirkung

Mittlere Abweichung in °C. Gelernt wurde immer nur aus der Zeit davor, eingestellt wurde an 20 deutschen Stationen.

| Prüfung (November und Dezember 2026) | Dienst | App |
| --- | --- | --- |
| 42 Stationen in DE, AT, CH, nächster Tag | 1,30 | 1,06 |
| dieselben, nächste 6 Stunden mit jüngster Messung | 1,02 | 0,59 |
| 15 dieser Stationen, Tag 5 / Tag 7 | 2,54 / 3,50 | 2,16 / 3,24 |
| 29 Flughäfen auf fünf Kontinenten, nächster Tag | 1,34 | 0,98 |
| 60 Orte 1 bis 15 km **neben** einer Station, nächste 6 Stunden | 1,23 | 1,13 |

Die letzte Zeile ist der Normalfall für einen Wohnort: Dort hilft die Anpassung nur wenig, und an 12 der 60 Orte war sie über 0,03 °C schlechter (höchstens 0,15 °C). `npm run check:accuracy` wiederholt die Prüfung an rund 60 Stationen mit den Daten von heute.

### Noch nicht angepasst

Widget und Siri der iOS-App laden selbst, deshalb ist das Lernen im iOS-Bau aus (`LEARNS_LOCAL_TEMPERATURE`). Die Werte entlang einer Tour, das Kartenbild und Mitteilungen des Push-Dienstes nennen die Temperatur des Wetterdienstes.

## Regen auf der Karte

| Zeit | Quelle | Raster |
| --- | --- | --- |
| Rückblick bis +2 Stunden | Radar des DWD, danach dessen Vorhersage | 1 km |
| +2 bis gut +4½ Stunden | letztes Radarbild auf seiner Zugbahn, geht in die Raster darunter über (`radarCarry.js`) | 1 km |
| bis etwa +25 Stunden | Deutschland und Nachbarn: ICON-D2-RUC, stündlich neu, je halbe Stunde ein Bild | 2 km |
| bis etwa +45 Stunden | dort danach ICON-D2, alle drei Stunden neu, je halbe Stunde ein Bild; hier endet die Leiste | 2 km |
| bis +48 Stunden | übriges Europa: ICON-EU, in Ungarn und der Slowakei auch GeoSphere Austria | 7 und 1 km |
| | außerhalb Europas: Punktgitter von Open-Meteo | grob, je nach Stufe |

- **Ein einzelner Lauf statt eines Mittels.** Er sieht aus wie ein Radarbild, weil Schauer Schauer bleiben. Wo genau einer fällt, weiß er nicht. Deshalb nennt die Karte am gewählten Punkt, in wie vielen der 20 Läufe des Ensembles es regnet.
- **Übergänge bleiben scharf** (`rainBlend.js`). Vom Radar zu ICON-D2-RUC und von dort zu ICON-D2 wird nicht überblendet: Die Mischung behält die nasse Fläche und die Stärke beider Quellen und wird nirgends stärker als die stärkere.
- **Eine Menge gilt für die Mitte ihres Zeitraums.** Die Summe von 14 bis 15 Uhr zeigt den Regen von 14:30 Uhr.
- **Zeitraum:** Die Leiste zeigt 3 (voreingestellt), 12 oder 48 Stunden (`features/map/mapRange.js`). Nur dieser Zeitraum wird geladen, und solange man auf jetzt schaut, sogar nur die Stunden darum. Gemessen am 1.1.2027 um Kempten beim Abspielen: 8, 18 und 46 Dateien. Die Radarbilder kommen immer zusammen mit allen Uhrzeiten, und Open-Meteo antwortet außerhalb Europas immer für 48 Stunden, weil dort die Zahl der Punkte zählt und nicht die der Stunden.
- **Radar nur für die Gegend:** Die Karte lädt einen Ausschnitt von mindestens 400 × 400 km um ihren sichtbaren Teil (`features/map/radarBox.js`) und erst dann einen neuen, wenn man sie hinausschiebt oder weit herauszoomt. Außerhalb steht bis dahin das Wettermodell. Wo kein Radar misst, lädt sie keins. Gemessen am 1.1.2027 bei verbreitetem Regen: gut 3 statt 11 MB je Abruf.
- **Sparsam:** Ein Bild je halbe Stunde und Mengen in Stufen von 19 % brauchen ein Fünfzehntel der ursprünglichen Daten. Das weggelassene Bild dazwischen trifft die Zugbahn im Umkreis von 10 km zu 98 %, geprüft an 17 Zeitpunkten.
- **Ersatz:** Fehlt der Ablauf oder ist sein Lauf zu alt, gelten stündliche Raster: im Alpenraum GeoSphere Austria und das Ensemble ICON-D2 je zur Hälfte, sonst das Ensemble allein, ab etwa +42 Stunden ICON-EU.
- **Aus 20 Läufen wird ein Bild,** wenn das Ensemble zeichnet. Das Mittel allein verwischt Schauer zu Flächen. `rainPattern.js` stellt mit der Regenwahrscheinlichkeit die nasse Fläche und die Spitzen wieder her, die Menge bleibt.
- **Zwischen zwei Zeitschritten zieht der Regen weiter** (`rainMotion.js`), statt an zwei Stellen halb zu erscheinen.
- **Die Regenstärke lernt mit** (`services/rain-map/learn.py`), greift aber erst ein, wenn das an fremden Tagen nachweislich hilft. Verglichen wird täglich mit rund 1300 Regenmessern. Die Regeln stehen in `services/rain-map/README.md`, den Stand nennt `korrektur.json` im Repository `regenkarte`.
- **Grenze:** Auch das feinste Raster ist eine Vorhersage. Wo genau ein einzelner Schauer in zehn Stunden fällt, weiß kein Modell.
- Geprüft wurde an Radarbildern vom 27. bis 29. Dezember 2026, also an einer einzigen Wetterlage und bis +23 Stunden. Für Sommergewitter und die Stunden danach fehlt die Prüfung noch; der tägliche Vergleich in `services/rain-map/check.py` liefert sie nach.

Trefferquote (Fractions Skill Score im Umkreis von rund 24 km, 1 wäre perfekt) aus 38 Vergleichen:

| Vorlauf | Regen ab | stündliche Raster | ICON-D2 | ICON-D2-RUC |
| --- | --- | --- | --- | --- |
| 3 bis 8 Stunden | 0,3 mm/h | 0,29 | 0,32 | 0,34 |
| | 1 mm/h | 0,07 | 0,20 | 0,24 |
| 9 bis 16 Stunden | 0,3 mm/h | 0,08 | 0,12 | 0,17 |
| | 1 mm/h | 0,01 | 0,02 | 0,05 |
| 17 bis 23 Stunden | 0,3 mm/h | 0,11 | 0,13 | 0,16 |
| | 1 mm/h | 0,00 | 0,14 | 0,21 |

## Übrige Kartenwerte

Temperatur, Wind, Wolken, Luftdruck, Gewitterneigung und Schnee zeichnet die Karte aus Punkten.

| Gebiet | Quelle | Punktabstand |
| --- | --- | --- |
| Deutschland und Nachbarn | ICON-D2, eigene Dateien, alle drei Stunden neu | 7 bis 28 km, je nach Zoomstufe |
| übriges Europa, weit herausgezoomt auch Nordafrika und der Osten des Atlantiks | ICON-EU, eigene Dateien, alle sechs Stunden neu | 14 bis 220 km |
| außerhalb Europas, bei einem Ausfall | Punktgitter von Open-Meteo | 14 km und gröber; ab 1.000 geladenen Punkten am Tag nur noch 45 je Ausschnitt |

- **Kein Abruf bei Open-Meteo**, solange der Ausschnitt in Europa liegt. Vorher kostete die Karte dort rund die Hälfte aller Abrufe der App.
- **Geprüft gegen ICON-D2 bei Open-Meteo:** An 249 Punkten und Stunden wich die Temperatur im Mittel um 0,44 °C ab, der Luftdruck um 0,16 hPa. Der Unterschied entsteht, weil die eigenen Dateien das Mittel um einen Punkt nennen und Open-Meteo die nächste Modellzelle.
- **Alles auf einem Gitter:** Die Punkte liegen in den Dateien dort, wo auch das Punktgitter fragt. Fehlt am Rand ein Punkt, ergänzt ihn Open-Meteo ohne Naht (`valuePackSource.js`, `pointGrid.js`).
- **Pollen** kommen aus eigenen Dateien, siehe „Luft und Pollen“.

## Luft und Pollen

Die Werte rechnet der Copernicus-Atmosphärendienst (CAMS) einmal am Tag aus mehreren europäischen Modellen, rund 10 km fein. Open-Meteo legt sie als offene Dateien ab (CC BY 4.0). Der Ablauf in `services/rain-map/` schneidet daraus kleine Dateien, die App liest sie mit `core/airFiles.js`.

- **Dieselben Werte wie vorher:** Am 1. Januar 2027 stimmten an 50 Orten alle 36.000 Werte mit der Schnittstelle von Open-Meteo überein, auf ganze Zahlen gerundet. Liegt ein Ort genau zwischen zwei Zellen, nimmt die App manchmal die andere der beiden. Echte Pollentage vom April und Juni 2026 waren in den offenen Dateien identisch.
- **Ein Ort** braucht rund 20 kB am Tag und in Europa keinen Abruf bei Open-Meteo mehr.
- **Die Pollenkarte** zeigt nah die Zellen des Modells, weiter weg Mittel aus 2 x 2, 4 x 4 und 8 x 8 Zellen.
- **Open-Meteo** wird gefragt: außerhalb Europas, bei einem Ausfall, wenn der Lauf älter als 48 Stunden ist, beim Pollen-Alarm der iOS-App und vom Push-Dienst.

## Grenzen der kostenlosen Dienste

`core/apiBudget.js` zählt jeden Abruf vor dem Senden, in gleitenden Fenstern und so, wie der Anbieter zählt (bei Open-Meteo je Ort, je zehn Werte, je zwei Wochen).

| Dienst | Grenze des Anbieters | Eigene Grenze je Gerät | Gewerblich erlaubt |
| --- | --- | --- | --- |
| Open-Meteo | 600 je Minute, 5.000 je Stunde, 10.000 am Tag, 300.000 im Monat, **für alle Geräte zusammen** | 480 / 1.200 / 2.500 / 30.000 | **nein**, auch nicht mit Werbung oder Abo |
| GeoSphere Austria | 240 je Stunde | 180 | ja, CC BY 4.0 |
| Bright Sky (DWD) | keine Zahl | 120 je Minute, 3.000 am Tag | ja, CC BY 4.0 |
| Geodienst des DWD (Karte) | keine Zahl | 300 je Minute, 8.000 am Tag | ja, CC BY 4.0 |
| Eigene Kartendaten (GitHub Pages) | 100 GB im Monat für alle Geräte zusammen | 1.500 je Minute, 6.000 je Stunde, 20.000 am Tag | ja, Daten des DWD und von Copernicus unter CC BY 4.0 |
| MET Norway | 20 je Sekunde und Anwendung | 20 je Minute, 400 am Tag | ja, CC BY 4.0; die Anwendung muss erkennbar sein (im Browser über die Herkunftsadresse) |
| Iowa Environmental Mesonet | 1 je Sekunde | 10 je Minute, 300 am Tag | ja, mit Nennung |

- Ab 70 % der eigenen Grenze entfallen verzichtbare Abrufe: Karte, Modellvergleich, Lernen. Die Vorhersage behält den Rest.
- Ist die Grenze erreicht, kommt der gespeicherte Stand (bis 3 Stunden), danach der Ersatzdienst.
- **Open-Meteo zählt die App als Ganzes**, nicht je Nutzer oder Anschluss (Auskunft vom Dezember 2026). Kein Gerät kennt den Verbrauch der anderen, die eigene Grenze verhindert nur Ausreißer. Entscheidend ist, wie viel ein Gerät im Schnitt braucht: geschätzt 140 Abrufe am Tag, also reicht der kostenlose Zugang für etwa 70 tägliche Nutzer. Mit den Kartenwerten von dort waren es rund 280 und 35.
- **Widget und Siri der iOS-App** laden zusätzlich, auch ohne geöffnete App, das Widget etwa stündlich. Sie fragen deshalb nur ab, was sie zeigen (`isWidget` in `core/forecast.js`): 2,1 statt 4,6 Abrufe. Die Antwort gilt drei Stunden für alle Widgets und Siri gemeinsam (`KeptForecasts` im iOS-Projekt), nur das Radar kommt jedes Mal neu. Das sind rund 17 statt 110 Abrufe am Tag und Ort. „Stand“ nennt den Abruf der Vorhersage. Verglichen wurden die Felder an 63 Orten vom Meer bis 2.290 m mit 7.182 Ansichten: kein Unterschied in Temperatur, Symbol, Text und Regen. Die Luftschichten bleiben dabei, denn ohne sie stimmte Regen oder Schnee in knapp 3 % der Stunden nicht mehr überein.
- **CarPlay** (fertig, aber noch abgeschaltet) fragt Open-Meteo nie (`core/driveWeather.js`). Die Vorhersage kommt von MOSMIX-Stationen, der Regen aus dem Radar, beides über Bright Sky. „Voraus“ folgt der Richtung der letzten 10 km, ein Ziel kennt die App nicht. Weil der Ort in einer Stunde unsicher ist, zählt beim Radar ein Umkreis von 15 % der Entfernung (höchstens 10 km) und darin die Menge, die ein Viertel der Fläche erreicht. Eine Fahrt braucht alle fünf Minuten etwa neun kleine Abrufe, höchstens vier gleichzeitig, denn Bright Sky lehnt mehr als zehn ab. In der Schweiz kommt alle 30 Minuten die Warnliste von MeteoAlarm mit rund 2 MB dazu. Verglichen mit der Abfrage eines einzelnen Punkts stimmten 280 von 280 Radarwerten überein, davon 101 mit Regen.
- Antwortet ein Dienst mit 429, fragt die App ihn für die verlangte Zeit nicht mehr.
- Den Stand zeigt die App unter „Datenquellen“ › „Abrufe dieses Geräts“.

Weniger Abrufe je Nutzer bringen nur Daten, die einmal für alle geladen werden, so wie die Kartendateien. Dienste mit geheimem Schlüssel (OpenWeatherMap, WeatherAPI.com, Visual Crossing, Pirate Weather) sind nicht eingebaut: Ihr Schlüssel wäre im Browser lesbar und das Kontingent für alle zusammen schnell verbraucht.

## Zwischenspeicher

| Daten | Frisch | Bei Ausfall höchstens |
| --- | --- | --- |
| Vorhersage | 60 Minuten | 3 Stunden, dann Ersatzdienst; ohne diesen bis 24 Stunden mit Altersangabe |
| Läufe der Modelle für Ort und Station | 55 Minuten, damit sie mit der Vorhersage neu laden | 6 Stunden |
| Messreihe und ältere Läufe | 6 Stunden | 24 Stunden |
| Jüngste Messung | 10 Minuten, Flughäfen 20 | 90 Minuten nach der Messung |

- **Neu laden von Hand** fragt Vorhersage, Modelle und Luftwerte erst wieder ab, wenn sie älter als zehn Minuten sind (`RELOAD_AFTER_MS` in `core/apiBudget.js`). Ein Ort kostet bei Open-Meteo 4,6 Abrufe für die Vorhersage und 2 für die Modelle, dazu alle sechs Stunden rund 2 für die älteren Läufe. Messwerte, Radar und Warnungen kommen immer neu. Nach einem Ausfall gilt die Pause nicht.
- **Ältere Läufe und Messreihe** bleiben bei sechs Stunden. Mit 24 Stunden wäre die Temperatur für den nächsten Tag um 0,02 °C ungenauer, das ist der größte Teil des Gewinns durch AIFS.
