# Regenkarte

Vorhersagen des Deutschen Wetterdienstes, in kleine Dateien für die Karte von Best Weather umgerechnet, bis 48 Stunden voraus:

- **Regen** für Deutschland und seine Nachbarn: 2 km, je halbe Stunde ein Bild, stündlich neu
- **Temperatur, Wind, Wolken, Luftdruck, Gewitterneigung und Schnee** für ganz Europa: stündliche Werte, alle drei bis sechs Stunden neu

- **Datenbasis:** Deutscher Wetterdienst, ICON-D2, ICON-D2-RUC und ICON-EU, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.de). Die Werte wurden auf ein anderes Raster gebracht und gerundet.
- **Verzeichnis:** <https://jonathanmayer1994-netizen.github.io/regenkarte/latest.json>
- **`korrektur.json`:** Stand des Lernens in Worten: sammelt, Probe, gilt oder gilt nicht
- **`verlauf.csv`:** täglicher Vergleich mit dem Radar
- **`lernen.jsonl`:** wie oft Modell und Regenmesser an jedem Tag welche Regenstärke zeigten, Grundlage der Korrektur
- **Zeitplan:** Jeder Lauf startet nach 25 Minuten den nächsten. Die Wartezeit steht unter Settings › Environments › `pause`.
- **`temperatur/`:** Temperaturvorhersagen und Messungen an rund 600 Stationen, Grundlage für ein späteres gemeinsames Lernen
- **Code und Dateiformat:** [Wetter_App/services/rain-map](https://github.com/jonathanmayer1994-netizen/Wetter_App/tree/main/services/rain-map)
