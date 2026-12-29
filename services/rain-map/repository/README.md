# Regenkarte

Regenvorhersage des Deutschen Wetterdienstes für Deutschland und seine Nachbarn, stündlich in kleine Dateien für die Karte von Best Weather umgerechnet: 2 km, je halbe Stunde ein Bild, bis 48 Stunden voraus.

- **Datenbasis:** Deutscher Wetterdienst, ICON-D2 und ICON-D2-RUC, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.de). Die Werte wurden auf ein anderes Raster gebracht und gerundet.
- **Verzeichnis:** <https://jonathanmayer1994-netizen.github.io/regenkarte/latest.json>
- **`korrektur.json`:** Stand des Lernens in Worten: sammelt, Probe, gilt oder gilt nicht
- **`verlauf.csv`:** täglicher Vergleich mit dem Radar
- **`lernen.jsonl`:** wie oft Modell und Regenmesser an jedem Tag welche Regenstärke zeigten, Grundlage der Korrektur
- **Code und Dateiformat:** [Wetter_App/services/rain-map](https://github.com/jonathanmayer1994-netizen/Wetter_App/tree/main/services/rain-map)
