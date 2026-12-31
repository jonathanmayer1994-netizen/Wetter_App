"""BEST WEATHER — bereitet Temperatur, Wind, Wolken und die übrigen Kartenwerte auf (Dateiformat: valuepack.py)

ICON-D2 rechnet 2 km fein für Deutschland und seine Nachbarn, ICON-EU 7 km fein für Europa und weiter voraus. Jeder Punkt der Karte
bekommt das Mittel der Modellzellen um ihn herum, mit dem Mittel ihrer Geländehöhe; der Wettercode ist der der nächsten Zelle. Ergänzt oder
geglättet wird nichts.
"""

import datetime as dt
import json
import shutil
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from dwd import PARALLEL, UTC, cell_places, download, field_url, has_step, newest_runs, read_grib
from valuepack import BLOCK_HOURS, FORMAT, LON_FACTOR, TILE, write_level

#: Name -> Modell, Stunden, Punktabstände, Ausschnitt (Süd, Nord, West, Ost). ICON-EU reicht nur in jedem zweiten Lauf so weit.
MODELS = {
    "d2": ("icon-d2", 48, (0.0625, 0.125, 0.25), None),
    "eu": ("icon-eu", 60, (0.125, 0.25, 0.5, 1, 2), (34.5, 70.4, -12, 35.25)),
}
#: Ab diesem Punktabstand gilt statt des Ausschnitts das ganze Modellgebiet: Weit herausgezoomt zeigt die Karte auch Nordafrika und den
#: Atlantik, und so wenige Punkte brauchen kaum Platz.
WHOLE_AREA_STEP = 0.5
#: So lange benutzt die App einen Lauf (MAX_AGE in features/map/valuePackSource.js).
MAX_AGE = {"d2": dt.timedelta(hours=12), "eu": dt.timedelta(hours=20)}
MAX_RUNS_BACK = 6
KEPT_RUNS = 2
KMH = 3.6
#: So viel Neuschnee in cm entsteht aus 1 mm Wasser, wie bei Open-Meteo.
SNOW_CM_PER_MM = 0.7
#: So weit darf die nächste Modellzelle von einem Punkt entfernt sein, in Punktabständen. Im Inneren sind es höchstens 0,43.
MAX_CELL_DISTANCE = 0.5
MEANS = {"temperature_2m": "T_2M", "relative_humidity_2m": "RELHUM_2M", "cloud_cover_low": "CLCL", "cloud_cover": "CLCT", "pressure_msl": "PMSL", "cape": "CAPE_ML"}
#: Mengen zählen ab dem Beginn des Laufs.
SUMS = {"precipitation": ("TOT_PREC",), "snowfall": ("SNOW_GSP", "SNOW_CON")}
LAYOUT = {"format": FORMAT, "tile": TILE, "blockHours": BLOCK_HOURS, "lonFactor": LON_FACTOR}


class Level:
    """Gitter eines Punktabstands: welche Modellzellen zu welchem Punkt gehören."""

    def __init__(self, step, lat, lon, box=None):
        self.step = step
        lon_step = step * LON_FACTOR
        row, col = np.rint(lat / step).astype(int), np.rint(lon / lon_step).astype(int)
        if box:
            south, north, west, east = box
            first, last = (np.ceil(south / step), np.ceil(west / lon_step)), (np.floor(north / step), np.floor(east / lon_step))
        else:
            first, last = (row.min(), col.min()), (row.max(), col.max())
        self.row0, self.col0 = (int(value) for value in first)
        self.rows, self.cols = (int(end - start) + 1 for start, end in zip(first, last))
        self.inside = np.flatnonzero((row >= self.row0) & (row < self.row0 + self.rows) & (col >= self.col0) & (col < self.col0 + self.cols))
        row, col = row[self.inside], col[self.inside]
        self.point = (row - self.row0) * self.cols + col - self.col0
        self.count = np.bincount(self.point, minlength=self.rows * self.cols)
        # In Punktabständen nach Norden; nach Osten liegen die Längenkreise enger
        distance = np.hypot(lat[self.inside] / step - row, (lon[self.inside] / lon_step - col) * LON_FACTOR * np.cos(np.radians(lat[self.inside])))
        # Die letzte Zuweisung zählt, also die der nächsten Zelle
        order = np.lexsort((-distance, self.point))
        self.closest = np.zeros(self.rows * self.cols, dtype=int)
        self.closest[self.point[order]] = self.inside[order]
        # Am Rand des Modells stünde ein Punkt sonst für ein paar Zellen weit neben ihm
        nearest = np.full(self.rows * self.cols, np.inf)
        nearest[self.point[order]] = distance[order]
        self.is_known = nearest <= MAX_CELL_DISTANCE

    @property
    def known(self):
        return self.is_known.reshape(self.rows, self.cols)

    def _shape(self, values):
        return np.where(self.is_known, values, np.nan).reshape(self.rows, self.cols).astype(np.float32)

    def mean(self, values):
        return self._shape(np.bincount(self.point, values[self.inside], self.rows * self.cols) / np.maximum(self.count, 1))

    def nearest(self, values):
        return self._shape(values[self.closest])


def level_values(level, read):
    """Werte eines Zeitpunkts an allen Punkten; Mengen noch als Summe seit Beginn des Laufs. `read` liefert ein Feld des Modells."""
    found = {name: level.mean(read(field)) for name, field in MEANS.items()}
    found.update({name: sum(level.mean(read(field)) for field in fields) for name, fields in SUMS.items()})
    east, north = read("U_10M"), read("V_10M")
    found["wind_speed_10m"] = level.mean(np.hypot(east, north)) * KMH
    # Richtungen lassen sich nicht mitteln, der Wind als Pfeil schon
    found["wind_direction_10m"] = np.degrees(np.arctan2(-level.mean(east), -level.mean(north))) % 360
    found["wind_gusts_10m"] = level.mean(read("VMAX_10M")) * KMH
    found["weather_code"] = level.nearest(read("WW"))
    found["temperature_2m"] -= 273.15
    found["pressure_msl"] /= 100
    return found


#: Gibt es zum Beginn des Laufs nicht, denn beide gelten für die Stunde davor.
NOT_AT_START = {"VMAX_10M", "WW"}


def load_fields(model, run, hours, levels):
    """Je Punktabstand alle Größen als (Stunden, Zeilen, Spalten)."""
    def load(hour):
        fields = {}

        def read(field):
            if field not in fields:
                fields[field] = np.full_like(fields["T_2M"], np.nan) if hour == 0 and field in NOT_AT_START \
                    else read_grib(download(field_url(model, field, run, hour * 60)))
            return fields[field]

        read("T_2M")
        return [level_values(level, read) for level in levels]

    with ThreadPoolExecutor(PARALLEL) as pool:
        times = list(pool.map(load, range(hours + 1)))
    joined = [{name: np.stack([found[i][name] for found in times]) for name in times[0][i]} for i in range(len(levels))]
    for fields in joined:
        for name in SUMS:
            # Durch die Rundung der Dateien kann eine Summe minimal fallen; zum Beginn gibt es noch keine Stunde davor
            fields[name] = np.concatenate([np.full_like(fields[name][:1], np.nan), np.maximum(np.diff(fields[name], axis=0), 0)])
        fields["snowfall"] *= SNOW_CM_PER_MM
    return joined


def find_run(model, hours):
    """Jüngster Lauf, von dem auch das zuletzt gelieferte Feld bis zum Ende da ist."""
    for run in newest_runs(model)[:MAX_RUNS_BACK]:
        if all(has_step(model, run, hours * 60, field) for field in ("TOT_PREC", "WW", "VMAX_10M", "T_2M")):
            return run
    raise RuntimeError(f"{model}: kein vollständiger Lauf")


def read_known(site):
    """Modelle im zuletzt geschriebenen Verzeichnis; passt es nicht zum Format, wird alles neu gerechnet."""
    try:
        known = json.loads((site / "latest.json").read_text())["values"]
        return known["models"] if all(known[key] == value for key, value in LAYOUT.items()) else {}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def folder_name(name, run):
    return f"values-{name}-{run:%Y%m%d%H}"


def build(root):
    """Bringt die Kartenwerte auf den neuesten Stand. Zurück kommt, ob sich etwas geändert hat, und der Stand je Modell."""
    site = root / "site"
    models, has_changed = read_known(site), False
    for name, (model, hours, steps, box) in MODELS.items():
        try:
            run = find_run(model, hours)
            run_text = f"{run:%Y-%m-%dT%H:%M}Z"
            if models.get(name, {}).get("run") == run_text:
                print(f"{model}: Kartenwerte vom Lauf {run_text} sind schon veröffentlicht")
                continue
            lat, lon, height = cell_places(model)
            levels = [Level(step, lat, lon, box if step < WHOLE_AREA_STEP else None) for step in steps]
            fields = load_fields(model, run, hours, levels)
        except (OSError, RuntimeError, ValueError) as err:
            print(f"::warning title=Kartenwerte::{model}: {err}")
            continue
        folder = site / folder_name(name, run)
        entries = [write_level(folder / f"{level.step:g}", level, values, level.mean(height)) for level, values in zip(levels, fields)]
        models[name] = {"run": run_text, "hours": hours, "levels": entries}
        has_changed = True
        files = list(folder.glob("*/*.bin"))
        print(f"{model}: Kartenwerte vom Lauf {run_text}, {len(files)} Dateien, {sum(file.stat().st_size for file in files) / 1e6:.1f} MB")
    if has_changed:
        # Das Verzeichnis gehört der Regenkarte (build.py) und nennt die Kartenwerte unter einem eigenen Eintrag
        manifest = json.loads((site / "latest.json").read_text()) if (site / "latest.json").exists() else {}
        (site / "latest.json").write_text(json.dumps({**manifest, "values": {**LAYOUT, "models": models}}))
        for name in MODELS:
            for old in sorted(site.glob(f"values-{name}-*"))[:-KEPT_RUNS]:
                shutil.rmtree(old)
    return has_changed, models


def is_usable(models, now):
    """Reicht der Stand der App? Ohne ICON-EU fragte sie für halb Europa wieder den Wetterdienst mit der knappen Grenze."""
    try:
        return all(now - dt.datetime.strptime(models[name]["run"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC) < age for name, age in MAX_AGE.items())
    except KeyError:
        return False
