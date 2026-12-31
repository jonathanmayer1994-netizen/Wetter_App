"""BEST WEATHER — Zugriff auf die offenen Daten des Deutschen Wetterdienstes (CC BY 4.0)"""

import datetime as dt
import http.client
import re
import threading
import time
import urllib.error
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

import eccodes
import numpy as np
from scipy.spatial import cKDTree

from rainpack import GRID, RATE_MINUTES, STEP_MINUTES

BASE = "https://opendata.dwd.de/weather"
MODELS = f"{BASE}/nwp/v1/m"
#: Weiter weg liegt die nächste Modellzelle nur außerhalb des Modellgebiets.
MAX_CELL_KM = 3.0
KM_PER_DEGREE = 111.2
#: Gleichzeitige Abrufe; mehr wäre gegenüber einem kostenlosen Dienst unhöflich
PARALLEL = 6
TRIES = 3
UTC = dt.timezone.utc


#: Eine Datei kommt sonst in unter einer Sekunde; wer länger schweigt, wird neu gefragt.
TIMEOUT_S = 20
_open = threading.local()


def _fetch(url):
    """Ein Lauf besteht aus über tausend kleinen Dateien. Jeder Faden behält deshalb seine Verbindung, das ist doppelt so schnell."""
    parts = urllib.parse.urlsplit(url)
    if getattr(_open, "host", None) != parts.netloc:
        _open.host, _open.connection = parts.netloc, http.client.HTTPSConnection(parts.netloc, timeout=TIMEOUT_S)
    try:
        _open.connection.request("GET", parts.path)
        response = _open.connection.getresponse()
        data = response.read()
    except (OSError, http.client.HTTPException) as err:
        # Beim nächsten Versuch öffnet sich die Verbindung neu
        _open.connection.close()
        raise OSError(f"{url}: {err!r}") from err
    if response.status != 200:
        raise urllib.error.HTTPError(url, response.status, response.reason, response.headers, None)
    return data


def download(url):
    for left in range(TRIES - 1, -1, -1):
        try:
            return _fetch(url)
        except urllib.error.HTTPError as err:
            if err.code == 404 or not left:
                raise
        except OSError:
            if not left:
                raise
        time.sleep(2)


def names_in(url):
    return [urllib.parse.unquote(name) for name in re.findall(r'href="([^"./?][^"?]*)"', download(url).decode())]


def read_grib(data):
    """Werte aller Modellzellen; Fehlendes ist NaN."""
    message = eccodes.codes_new_from_message(data)
    try:
        values = eccodes.codes_get_values(message)
        missing = eccodes.codes_get(message, "missingValue")
        return np.where(values == missing, np.nan, values)
    finally:
        eccodes.codes_release(message)


def field_url(model, name, run, minutes):
    return f"{MODELS}/{model}/p/{name}/r/{run:%Y-%m-%dT%H}%3A00/s/PT{minutes // 60:03d}H{minutes % 60:02d}M.grib2"


def newest_runs(model):
    """Läufe eines Modells, die jüngsten zuerst."""
    names = [name.strip("/") for name in names_in(f"{MODELS}/{model}/p/TOT_PREC/r/")]
    return sorted((dt.datetime.strptime(name, "%Y-%m-%dT%H:%M").replace(tzinfo=UTC) for name in names), reverse=True)


def has_step(model, run, minutes, name="TOT_PREC"):
    url = field_url(model, name, run, minutes)
    return url.rsplit("/", 1)[1] in names_in(f"{url.rsplit('/', 1)[0]}/")


def cell_places(model):
    """Breite, Länge und Geländehöhe aller Modellzellen."""
    run = max(dt.datetime.strptime(name.strip("/"), "%Y-%m-%dT%H:%M") for name in names_in(f"{MODELS}/{model}/p/CLAT/r/"))
    return tuple(read_grib(download(field_url(model, name, run, 0))) for name in ("CLAT", "CLON", "HSURF"))


class Regridder:
    """Bringt die Dreieckszellen des Modells auf das Raster der App. Jede Rasterzelle übernimmt unverändert die nächste Modellzelle."""

    def __init__(self, model="icon-d2"):
        lat, lon, _ = cell_places(model)
        rows = GRID["lat0"] + GRID["latStep"] * np.arange(GRID["rows"])
        cols = GRID["lon0"] + GRID["lonStep"] * np.arange(GRID["cols"])
        grid_lon, grid_lat = np.meshgrid(cols, rows)
        distance, self.cell = cKDTree(self._sphere(lat, lon)).query(self._sphere(grid_lat.ravel(), grid_lon.ravel()))
        self.is_outside = distance * 180 / np.pi * KM_PER_DEGREE > MAX_CELL_KM
        self.cells = len(lat)

    @staticmethod
    def _sphere(lat, lon):
        lat, lon = np.radians(lat), np.radians(lon)
        return np.column_stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)])

    def __call__(self, values):
        if len(values) != self.cells:
            raise ValueError("anderes Modellgitter als erwartet")
        return np.where(self.is_outside, np.nan, values[self.cell]).reshape(GRID["rows"], GRID["cols"])


def rates_between(before, after, minutes=RATE_MINUTES):
    """mm/h aus zwei Mengen, die beide ab dem Start des Laufs zählen. Durch die Rundung der Datei können sie minimal fallen."""
    return np.maximum(after - before, 0) * (60 / minutes)


def load_rates(model, run, hours, regrid, encode):
    """Regenrate jedes Zeitschritts, schon als Bytes, damit ein ganzer Lauf wenig Speicher braucht."""
    def rates(step):
        start = step * STEP_MINUTES
        before, after = (regrid(read_grib(download(field_url(model, "TOT_PREC", run, minutes)))) for minutes in (start, start + RATE_MINUTES))
        return encode(rates_between(before, after))

    with ThreadPoolExecutor(PARALLEL) as pool:
        return np.stack(list(pool.map(rates, range(hours * 60 // STEP_MINUTES))))
