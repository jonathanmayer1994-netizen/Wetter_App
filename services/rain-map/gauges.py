"""BEST WEATHER — Regenmesser des DWD, zehnminütig und auf 0,01 mm genau (CC BY 4.0)

Ein Radar sieht Niesel weit weg von seinem Standort nicht, weil der Strahl dort zu hoch liegt. Als Lehrer taugen deshalb nur Messungen
am Boden. Der Dienst hält je Station eine kleine Datei mit dem laufenden Tag (UTC) bereit, zusammen rund 1 MB für 1300 Stationen.
"""

import datetime as dt
import io
import re
import urllib.error
import zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from dwd import PARALLEL, UTC, download, names_in
from radar import COLS, ROWS
from rainpack import GRID

NOW = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes/precipitation/now"
STATION_LIST = "zehn_now_rr_Beschreibung_Stationen.txt"
STATION = re.compile(r"^(\d{5}) +\d{8} +\d{8} +-?\d+ +([\d.]+) +([\d.]+) ", re.M)
TEN = dt.timedelta(minutes=10)
#: Mit weniger Stationen ist der Dienst gestört.
MIN_STATIONS = 500


def parse_values(text):
    """Zeitpunkt (Ende der zehn Minuten) → mm. Fehlende Werte stehen als -999 in der Datei und fallen weg."""
    values = {}
    for line in text.splitlines()[1:]:
        fields = line.split(";")
        if len(fields) > 4 and float(fields[4]) >= 0:
            values[dt.datetime.strptime(fields[1].strip(), "%Y%m%d%H%M").replace(tzinfo=UTC)] = float(fields[4])
    return values


def load_station(name):
    try:
        archive = zipfile.ZipFile(io.BytesIO(download(f"{NOW}/{name}")))
        return parse_values(archive.read(archive.namelist()[0]).decode("latin1"))
    except (urllib.error.HTTPError, zipfile.BadZipFile, ValueError):
        return {}


class Gauges:
    """Alle Stationen im Ausschnitt ROWS, COLS mit dem laufenden Tag."""

    def __init__(self):
        places = {number: (float(lat), float(lon)) for number, lat, lon in STATION.findall(download(f"{NOW}/{STATION_LIST}").decode("latin1"))}
        names = [name for name in names_in(f"{NOW}/") if name.endswith("_now.zip") and name.split("_")[2] in places]
        with ThreadPoolExecutor(PARALLEL) as pool:
            loaded = list(pool.map(load_station, names))
        lat, lon = np.array([places[name.split("_")[2]] for name in names]).reshape(-1, 2).T
        row = np.rint((lat - GRID["lat0"]) / GRID["latStep"]).astype(int) - ROWS.start
        col = np.rint((lon - GRID["lon0"]) / GRID["lonStep"]).astype(int) - COLS.start
        kept = [i for i, values in enumerate(loaded) if values and 0 <= row[i] < ROWS.stop - ROWS.start and 0 <= col[i] < COLS.stop - COLS.start]
        if len(kept) < MIN_STATIONS:
            raise RuntimeError(f"nur {len(kept)} Regenmesser haben geantwortet")
        self.row, self.col, self.values = row[kept], col[kept], [loaded[i] for i in kept]

    def rates(self, start):
        """mm/h je Station in der Viertelstunde ab `start`, wie ein Bild der Karte; NaN, wo ein Wert fehlt."""
        first, second = (np.array([values.get(start + step * TEN, np.nan) for values in self.values]) for step in (1, 2))
        return (first + second / 2) * 4
