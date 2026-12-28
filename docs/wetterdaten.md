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

Alles läuft auf dem Gerät. Es gibt keinen eigenen Wetterserver.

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
| bis +48 Stunden | Alpenraum: GeoSphere Austria und ICON-D2 je zur Hälfte | 1 und 2 km |
| | Deutschland und Nachbarn: Ensemble ICON-D2 mit 20 Läufen | 2 km |
| | übriges Europa und ab etwa +42 Stunden: ICON-EU | 7 km |
| | außerhalb Europas: Punktgitter von Open-Meteo | grob, je nach Stufe |

- **Aus 20 Läufen wird ein Bild.** Das Mittel allein verwischt Schauer zu Flächen. `rainPattern.js` stellt mit der Regenwahrscheinlichkeit die nasse Fläche und die Spitzen wieder her, die Menge bleibt.
- **Zwischen zwei Stunden zieht der Regen weiter** (`rainMotion.js`), statt an zwei Stellen halb zu erscheinen.
- **Grenze:** Auch das feinste Raster ist eine Vorhersage. Wo genau ein einzelner Schauer in zehn Stunden fällt, weiß kein Modell.
- Geprüft wurde an Radarbildern vom 27. und 28. Dezember 2026, also an einer einzigen Wetterlage. Für Sommergewitter fehlt die Prüfung noch.

## Grenzen der kostenlosen Dienste

`core/apiBudget.js` zählt jeden Abruf vor dem Senden, in gleitenden Fenstern und so, wie der Anbieter zählt (bei Open-Meteo je Ort, je zehn Werte, je zwei Wochen).

| Dienst | Grenze des Anbieters | Eigene Grenze je Gerät | Gewerblich erlaubt |
| --- | --- | --- | --- |
| Open-Meteo | 600 je Minute, 5.000 je Stunde, 10.000 am Tag, 300.000 im Monat | 480 / 3.000 / 6.000 / 120.000 | **nein**, auch nicht mit Werbung oder Abo |
| GeoSphere Austria | 240 je Stunde | 180 | ja, CC BY 4.0 |
| Bright Sky (DWD) | keine Zahl | 120 je Minute, 3.000 am Tag | ja, CC BY 4.0 |
| Geodienst des DWD (Karte) | keine Zahl | 300 je Minute, 8.000 am Tag | ja, CC BY 4.0 |
| MET Norway | 20 je Sekunde und Anwendung | 20 je Minute, 400 am Tag | ja, CC BY 4.0; die Anwendung muss erkennbar sein (im Browser über die Herkunftsadresse) |
| Iowa Environmental Mesonet | 1 je Sekunde | 10 je Minute, 300 am Tag | ja, mit Nennung |

- Ab 70 % der eigenen Grenze entfallen verzichtbare Abrufe: Karte, Modellvergleich, Lernen. Die Vorhersage behält den Rest.
- Ist die Grenze erreicht, kommt der gespeicherte Stand (bis 3 Stunden), danach der Ersatzdienst.
- Die Anbieter zählen je IP-Adresse. Mehrere Geräte in einem Netz teilen sich deshalb eine Grenze, die kein Gerät allein kennt. Antwortet ein Dienst mit 429, fragt die App ihn für die verlangte Zeit nicht mehr.
- Den Stand zeigt die App unter „Datenquellen“ › „Abrufe dieses Geräts“.

Ein gemeinsamer Zwischenserver würde alle Nutzer auf **ein** Kontingent legen. Dienste mit geheimem Schlüssel (OpenWeatherMap, WeatherAPI.com, Visual Crossing, Pirate Weather) sind aus demselben Grund nicht eingebaut: Ihr Schlüssel wäre im Browser lesbar und das Kontingent für alle zusammen schnell verbraucht.

## Zwischenspeicher

| Daten | Frisch | Bei Ausfall höchstens |
| --- | --- | --- |
| Vorhersage | 60 Minuten | 3 Stunden, dann Ersatzdienst; ohne diesen bis 24 Stunden mit Altersangabe |
| Läufe der Modelle für Ort und Station | 55 Minuten, damit sie mit der Vorhersage neu laden | 6 Stunden |
| Messreihe und ältere Läufe | 6 Stunden | 24 Stunden |
| Jüngste Messung | 10 Minuten, Flughäfen 20 | 90 Minuten nach der Messung |

- **Neu laden von Hand** fragt Vorhersage, Modelle und Luftwerte erst wieder ab, wenn sie älter als zehn Minuten sind (`RELOAD_AFTER_MS` in `core/apiBudget.js`). Ein Ort kostet bei Open-Meteo 4,6 Abrufe für die Vorhersage und 2 für die Modelle, dazu alle sechs Stunden rund 2 für die älteren Läufe. Messwerte, Radar und Warnungen kommen immer neu. Nach einem Ausfall gilt die Pause nicht.
- **Ältere Läufe und Messreihe** bleiben bei sechs Stunden. Mit 24 Stunden wäre die Temperatur für den nächsten Tag um 0,02 °C ungenauer, das ist der größte Teil des Gewinns durch AIFS.
