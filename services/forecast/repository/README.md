# Vorhersage

Wettervorhersagen für Deutschland, Österreich und die Schweiz, in kleine Dateien für die App Best Weather zerlegt. Zehn Tage voraus, stündlich erneuert.

- **Datenbasis:** Deutscher Wetterdienst (ICON-D2-RUC, ICON-D2, ICON-EU, ICON und ihre Ensembles), ECMWF (IFS und sein Ensemble), KNMI (HARMONIE) und NOAA (GFS) über die offenen Dateien von [Open-Meteo](https://github.com/open-meteo/open-data), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.de). Die Werte sind ausgeschnitten und neu gepackt, aber nicht verändert. Die Anbieter haften nicht für die Nutzung.
- **Stand:** <https://jonathanmayer1994-netizen.github.io/vorhersage/latest.json>. `usable` sagt, ob die App die Dateien benutzen soll, `reason` warum nicht.
- **`verlauf.csv`:** täglicher Vergleich mit Open-Meteo: Zeitpunkt, gleiche Werte, alle Werte, Anteil, auffällige Größen
- **Zeitplan:** Jeder Lauf startet nach 15 Minuten den nächsten. Die Wartezeit steht unter Settings › Environments › `pause`.
- **Code und Dateiformat:** [Wetter_App/services/forecast](https://github.com/jonathanmayer1994-netizen/Wetter_App/tree/main/services/forecast)
