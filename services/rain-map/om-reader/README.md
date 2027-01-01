# Leseprogramm für Luft und Pollen

`extract.py` liest die offenen Dateien von Open-Meteo (Copernicus CAMS Europa) und schreibt sie als einfache NumPy-Felder heraus. Dafür braucht es die Bibliothek `omfiles`, und die steht unter der **GPL 2.0**. Deshalb gilt für diesen Ordner ebenfalls die GPL 2.0 (`LICENSE`), anders als für das übrige Projekt.

- Das Programm läuft nur im Ablauf auf GitHub, als eigener Prozess. `air.py` liest danach die Felder und kennt `omfiles` nicht.
- Nichts aus diesem Ordner darf in die App, in `vendor/` oder in anderen Code übernommen werden.

Die Daten selbst stehen unter CC BY 4.0.
