"""BEST WEATHER — gemessener Regen aus dem Radarverbund des DWD auf dem Raster der App"""

import io
import tarfile

import h5py
import numpy as np

from dwd import BASE, download
from rainpack import GRID

#: Ausschnitt des Rasters, der das deutsche Radargebiet enthält
ROWS, COLS = slice(192, 624), slice(288, 720)
#: Weiter weg liegt der Strahl zu hoch: Am 28. und 29.12.2026 sah das Radar ab 100 km nur ein Sechstel des Regens von nahebei.
STATION_KM = 100
#: So weit um die Radarstandorte gilt, was in Deutschland gelernt wurde; danach läuft es aus.
LEARNED_KM, FADE_KM = 150, 100
STATIONS = ((54.0044, 10.0469), (54.1757, 12.058), (53.564, 6.7483), (52.4601, 9.6945), (52.1601, 11.1761), (52.6487, 13.8582),
            (51.4056, 6.9669), (51.3112, 8.802), (51.1246, 13.7686), (50.5001, 11.135), (50.1097, 6.5485), (49.9847, 8.7129),
            (49.5407, 12.4028), (48.5853, 9.7827), (48.1747, 12.1018), (48.0421, 10.2192), (47.8736, 8.0036))
#: Polarstereografische Karte des Verbunds DE1200: 1200 Zeilen und 1100 Spalten zu 1 km auf dem Ellipsoid WGS 84
EARTH_KM, POLAR_KM, LON_0, LAT_TRUE = 6378.137, 6356.7523142451802, 10, 60
X_0, Y_0, RADAR_ROWS, RADAR_COLS = 543.196835217764, 3622.588861931, 1200, 1100
ECCENTRICITY = np.sqrt(1 - (POLAR_KM / EARTH_KM) ** 2)
#: Ein Zählerschritt sind 0,001 mm in fünf Minuten; so große Werte heißen „keine Messung“.
AMOUNT_STEP, NO_VALUE_FROM, PER_HOUR = 0.001, 4e9, 12


def _polar(lat):
    sine = ECCENTRICITY * np.sin(np.radians(lat))
    return np.tan(np.pi / 4 - np.radians(lat) / 2) / ((1 - sine) / (1 + sine)) ** (ECCENTRICITY / 2)


def radar_place(lat, lon):
    """Spalte und Zeile (von Nord nach Süd) im Radarbild."""
    sine = np.sin(np.radians(LAT_TRUE))
    scale = EARTH_KM * np.cos(np.radians(LAT_TRUE)) / np.sqrt(1 - (ECCENTRICITY * sine) ** 2) / _polar(LAT_TRUE)
    distance, angle = scale * _polar(lat), np.radians(lon - LON_0)
    return distance * np.sin(angle) + X_0, distance * np.cos(angle) - Y_0


def places(rows, cols):
    """Spalte und Zeile im Radarbild und Abstand zur nächsten Station in km für einen Ausschnitt des Rasters."""
    lat, lon = GRID["lat0"] + GRID["latStep"] * np.arange(GRID["rows"])[rows], GRID["lon0"] + GRID["lonStep"] * np.arange(GRID["cols"])[cols]
    col, row = radar_place(*np.meshgrid(lat, lon, indexing="ij"))
    return col, row, np.min([np.hypot(col - x, row - y) for x, y in (radar_place(*station) for station in STATIONS)], axis=0)


def learned_share():
    """1 in Deutschland und nahe der Grenze, weiter draußen fallend bis 0, für das ganze Raster."""
    return np.clip((LEARNED_KM + FADE_KM - places(slice(None), slice(None))[2]) / FADE_KM, 0, 1)


class Radar:
    def __init__(self):
        col, row, distance = places(ROWS, COLS)
        self.covered = distance < STATION_KM
        self.row = np.clip(np.rint(row).astype(int), 0, RADAR_ROWS - 1)
        self.col = np.clip(np.rint(col).astype(int), 0, RADAR_COLS - 1)

    def rates(self, at):
        """Gemessene mm/h in den fünf Minuten bis `at`, je Rasterzelle das Mittel aus vier Radarzellen."""
        packed = tarfile.open(fileobj=io.BytesIO(download(f"{BASE}/radar/composite/rv/composite_rv_{at:%Y%m%d_%H%M}.tar")))
        name = next(name for name in packed.getnames() if name.endswith("_000-hd5"))
        counts = h5py.File(io.BytesIO(packed.extractfile(name).read()))["dataset1/data1/data"][:].astype(float)
        rates = np.where(counts > NO_VALUE_FROM, 0, np.maximum(0, counts - 1) * AMOUNT_STEP * PER_HOUR)
        down = np.roll(rates, -1, axis=0)
        return ((rates + np.roll(rates, -1, axis=1) + down + np.roll(down, -1, axis=1)) / 4)[self.row, self.col]
