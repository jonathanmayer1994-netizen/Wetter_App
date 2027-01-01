"""BEST WEATHER — Gitter der Modelle: Welche Zellen kommen für einen Ort in Frage?

Welche Zelle ein Ort bekommt, hängt von seiner genauen Höhe ab und entscheidet sich deshalb auf dem Gerät (core/ownForecast/cells.js). Hier
entsteht dafür je Kachel von 0,25 Grad ein Verzeichnis mit Nummer, Lage und Höhe aller Zellen, die darin in Frage kommen:

    grid/<Zeile>-<Spalte>.bin    Zeilen von Süd nach Nord, Spalten von West nach Ost

Kopf, nicht gepackt: Format, Zahl der Gitter, Zahl aller Zellen (uint16). Danach je Gitter die Zahl seiner Zellen (uint16). Es folgen gepackt
Nummer (uint32), Breite, Länge und Höhe (float32), je Spalte für alle Zellen, zuerst alle ersten Bytes, dann alle zweiten und so fort.
Meer hat die Höhe -999.
"""

import struct
import urllib.request
import zlib
from datetime import datetime, timedelta, timezone

import numpy as np

FORMAT = 1
#: Das Gebiet der Dateien: Deutschland, Österreich und die Schweiz samt Rand, in Kacheln zu 0,25 Grad. Nördlich von 54,9 Grad nimmt Open-Meteo
#: ein anderes Modell, deshalb endet es dort.
SOUTH, NORTH, WEST, EAST = 45.75, 55.0, 5.75, 17.25
BIN = 0.25
#: Kacheln, die Deutschland, Österreich, die Schweiz oder Liechtenstein berühren, von Süd nach Nord.
#: Nach den Umrissen von Natural Earth (1:10 Mio., gemeinfrei)
AREA = (
    "....#####...##................................",
    "###.##########...#............................",
    ".#################..............#####.........",
    ".##################.......################....",
    "..#########################################...",
    "...#########################################..",
    "....########################################..",
    "......########################################",
    ".......#######################################",
    ".......#######################################",
    ".......######################################.",
    "........#####################################.",
    "........#########################...########..",
    "...############################.....##........",
    "..############################................",
    "..##########################..................",
    ".###########################..................",
    ".##########################...................",
    ".#############################................",
    "#################################.............",
    "#####################################.........",
    "######################################........",
    ".#####################################........",
    "#####################################.........",
    "####################################..........",
    "...##################################.........",
    "...#################################..........",
    "...#################################..........",
    ".....##############################...........",
    ".....##############################...........",
    ".....##############################...........",
    "...################################...........",
    "......###..########################...........",
    "........#...######################............",
    "...........############..########.............",
    "..........########...#.......###..............",
    "..........#######.............................",
)
ROWS, COLS = len(AREA), len(AREA[0])
KM_PER_DEGREE = 111.195
SEA = -999
#: Breiter als jeder Rand einer Kachel, in Grad
MARGIN = 1

#: Gitter, deren Zellen in Zeilen und Spalten liegen: Ordner, Breite und Länge der ersten Zelle, Abstand
REGULAR = {
    "quarterdegree": ("ncep_gfs025", -90, -180, 0.25, 0.25),
    "gfs013": ("ncep_gfs013", -0.11714935 * 1535 / 2, -180, 0.11714935, 360 / 3072),
    "knmi": ("knmi_harmonie_arome_netherlands", 49, 0, 0.018, 0.029),
}
#: Dreiecksgitter: Ordner und Umkreis in km, in dem sicher die zehn nächsten Zellen liegen
NATIVE = {
    "d2": ("dwd_icon_d2_native", 9), "eu": ("dwd_icon_eu_native", 22), "global": ("dwd_icon_global_native", 42),
    "eueps": ("dwd_icon_eu_eps_native", 42), "globaleps": ("dwd_icon_global_eps_native", 84),
}
#: Reihenfolge in den Verzeichnissen. Gegenstück: GRIDS in core/ownForecast/files.js
GRIDS = ("d2", "eu", "global", "eueps", "globaleps", "ifs", "quarterdegree", "ifs025", "ifseps", "gfs013", "knmi")
#: Gleiches Gitter wie "quarterdegree", aber jedes Modell hat eigene Höhen
SAME_CELLS = {"ifs025": "ecmwf_ifs025", "ifseps": "ecmwf_ifs025_ensemble"}
IFS_MODEL = "ecmwf_ifs"
IFS_ROWS = 2560

EU_EPS_CELLS = 342428
EU_EPS_GRID = "https://openmeteo.s3.amazonaws.com/data/dwd_icon_eu_eps_native/static/grid.bin"
EU_EPS_OFFSET = 742576
DWD = "https://opendata.dwd.de/weather/nwp/v1/m/icon-eu-eps/p/{name}/r/{run}/e/01/s/PT000H00M.grib2"


def ifs_places():
    """O1280: Gaußsche Breiten, nach Norden und Süden je Zeile vier Zellen weniger."""
    sine, _ = np.polynomial.legendre.leggauss(IFS_ROWS)
    half = 4 * np.arange(1, IFS_ROWS // 2 + 1) + 16
    counts = np.concatenate([half, half[::-1]])
    lon = np.concatenate([np.arange(count) * 360 / count for count in counts])
    return np.repeat(np.degrees(np.arcsin(sine))[::-1], counts), (lon + 180) % 360 - 180


def regular_places(shape, south, west, step_lat, step_lon):
    rows, cols = shape
    return np.repeat(south + np.arange(rows) * step_lat, cols), np.tile(west + np.arange(cols) * step_lon, rows)


def download(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


def eu_eps_places():
    """Die Höhen dieses Gitters gibt es nur beim DWD, dort als GRIB2."""
    import eccodes

    points = np.frombuffer(download(EU_EPS_GRID), np.dtype([("xyz", "<f4", 3), ("id", "<i4")]), EU_EPS_CELLS, EU_EPS_OFFSET)
    xyz = points["xyz"].astype(np.float64)
    if np.abs((xyz ** 2).sum(1) - 1).max() > 1e-3 or len(np.unique(points["id"])) != EU_EPS_CELLS:
        raise RuntimeError("ICON-EU-EPS: unbekanntes Format des Gitters")
    lat, lon = np.empty(EU_EPS_CELLS), np.empty(EU_EPS_CELLS)
    lat[points["id"]], lon[points["id"]] = np.degrees(np.arcsin(xyz[:, 2])), np.degrees(np.arctan2(xyz[:, 1], xyz[:, 0]))

    def newest(name):
        now = datetime.now(timezone.utc)
        for hours in (6, 12, 18, 24):
            run = now - timedelta(hours=hours)
            url = DWD.format(name=name, run=run.strftime(f"%Y-%m-%dT{run.hour // 6 * 6:02d}%%3A00"))
            try:
                message = eccodes.codes_new_from_message(download(url))
            except OSError:
                continue
            values = eccodes.codes_get_values(message)
            eccodes.codes_release(message)
            return values
        raise RuntimeError(f"ICON-EU-EPS: {name} fehlt beim DWD")

    height, land = newest("HSURF"), newest("FR_LAND")
    return lat, lon, np.where(land < 0.5, SEA, height)


def near_box(lat, lon, south, west, margin_lat, margin_lon):
    return np.where((lat >= south - margin_lat) & (lat <= south + BIN + margin_lat) & (lon >= west - margin_lon) & (lon <= west + BIN + margin_lon))[0]


def candidates(name, lat, lon, south, west):
    """Alle Zellen, die ein Ort in der Kachel bekommen kann: im Umkreis, sonst zwei Zellen Rand."""
    if name in NATIVE:
        margin = NATIVE[name][1] / KM_PER_DEGREE
        return near_box(lat, lon, south, west, margin, margin / np.cos(np.radians(south + BIN)))
    if name == "ifs":
        return near_box(lat, lon, south, west, 0.15, 0.3)
    _, _, _, step_lat, step_lon = REGULAR["quarterdegree" if name in SAME_CELLS else name]
    return near_box(lat, lon, south, west, 1.6 * step_lat, 1.6 * step_lon)


def encode(parts):
    """`parts`: je Gitter Nummern, Breiten, Längen und Höhen."""
    counts = [len(part[0]) for part in parts]
    columns = [np.concatenate([part[0] for part in parts]).astype("<u4")]
    columns += [np.concatenate([part[column] for part in parts]).astype("<f4") for column in (1, 2, 3)]
    body = b"".join(column.view(np.uint8).reshape(-1, 4).T.tobytes() for column in columns)
    return struct.pack(f"<BBH{len(parts)}H", FORMAT, len(parts), sum(counts), *counts) + zlib.compress(body, 9)


def write(folder, places):
    """Schreibt die Verzeichnisse und liefert je Gitter alle Zellen, die vorkommen. `places`: Gitter → Breiten, Längen, Höhen aller Zellen."""
    folder.mkdir(parents=True)
    region = {}
    for name in GRIDS:
        lat, lon, height = places[name]
        ids = np.where((lat > SOUTH - MARGIN) & (lat < NORTH + MARGIN) & (lon > WEST - 2 * MARGIN) & (lon < EAST + 2 * MARGIN))[0]
        region[name] = ids, lat[ids], lon[ids], height[ids]
    used = {name: [] for name in GRIDS}
    for row in range(ROWS):
        for col in (col for col in range(COLS) if AREA[row][col] == "#"):
            south, west = SOUTH + row * BIN, WEST + col * BIN
            parts = []
            for name in GRIDS:
                ids, lat, lon, height = region[name]
                chosen = candidates(name, lat, lon, south, west)
                parts.append((ids[chosen], lat[chosen], lon[chosen], height[chosen]))
                used[name].append(ids[chosen])
            (folder / f"{row}-{col}.bin").write_bytes(encode(parts))
    return {name: np.unique(np.concatenate(ids)) for name, ids in used.items()}
