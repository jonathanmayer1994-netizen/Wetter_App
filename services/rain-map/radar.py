"""BEST WEATHER — gemessener Regen aus dem Radarverbund des DWD auf dem Raster der App"""

import io
import tarfile

import h5py
import numpy as np

from dwd import BASE, download
from rainpack import GRID

#: Ausschnitt des Rasters, der das deutsche Radargebiet enthält
ROWS, COLS = slice(192, 624), slice(288, 720)
#: Näher an einer Station misst das Radar verlässlich.
STATION_KM = 145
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


class Radar:
    def __init__(self):
        lat = GRID["lat0"] + GRID["latStep"] * np.arange(ROWS.start, ROWS.stop)
        lon = GRID["lon0"] + GRID["lonStep"] * np.arange(COLS.start, COLS.stop)
        col, row = radar_place(*np.meshgrid(lat, lon, indexing="ij"))
        self.covered = np.zeros(col.shape, dtype=bool)
        for station in STATIONS:
            x, y = radar_place(*station)
            self.covered |= (col - x) ** 2 + (row - y) ** 2 < STATION_KM ** 2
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
